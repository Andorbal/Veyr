// A project's own tests as the source of steps: one scenario per test fixture, one step per test.
//
// The weaver puts a small attribute into a test assembly (an NUnit ITestAction, for now) whose BeforeTest and
// AfterTest call NUnitBefore and NUnitAfter below, on the thread that runs the test, before and after it. That
// is what makes this a step source: a step ends only once every provider has handed over what the test did,
// and the next test does not start until then. (NUnit's own event listeners are told about a test after the
// fact, on another thread, and could not hold the next one back.)
//
// The test framework is reached by reflection only, so this assembly references no version of it, and the
// attribute the weaver writes is the only code compiled against the project's own copy.
using System;
using System.Globalization;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace Veyr.Recorder
{
    public static class TestRun
    {
        // No static constructor here, and nothing that reaches Rt before Boot does: Rt's own constructor reads
        // Booted and AssemblyName to name the process.
        private static volatile bool s_booted;
        private static string s_assembly;

        private static readonly object s_gate = new object();
        private static StepSource s_source;
        private static bool s_gaveUp;
        private static string s_scenario;
        private static bool s_scenarioFailed;
        private static bool s_stepOpen;
        private static bool s_exitHooked;

        /// <summary>True in a process whose tests were woven.</summary>
        internal static bool Booted => s_booted;

        /// <summary>
        /// The woven test assembly this process runs (the first, if it runs several): the name the process is
        /// given on the page, so that a run over many test projects says which project each step came from.
        /// </summary>
        internal static string AssemblyName => s_assembly;

        /// <summary>A process that test runners start to run tests in, by the name of its entry assembly.</summary>
        public static bool IsTestHost(string entry)
        {
            if (string.IsNullOrEmpty(entry)) return false;
            return entry.StartsWith("testhost", StringComparison.OrdinalIgnoreCase)
                || entry.StartsWith("nunit-agent", StringComparison.OrdinalIgnoreCase)
                || entry.StartsWith("nunit3-console", StringComparison.OrdinalIgnoreCase)
                || entry.StartsWith("nunitlite", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>From the module initializer of a woven test assembly, in place of <see cref="Rt.Boot"/>.</summary>
        public static void Boot(string assembly)
        {
            if (s_assembly == null) s_assembly = assembly;
            s_booted = true;
            Rt.Boot();
        }

        /// <summary>NUnit is about to run a test (or a suite): ITestAction.BeforeTest.</summary>
        public static void NUnitBefore(object test)
        {
            if (!Rt.Active) return;
            try
            {
                NUnitTest info = NUnitTest.Read(test);
                if (info.IsSuite) return;
                Before(info);
            }
            catch (Exception error)
            {
                Log.Debug("the step source failed before a test: " + error);
            }
        }

        /// <summary>NUnit has run a test (or a suite), its tear-down included: ITestAction.AfterTest.</summary>
        public static void NUnitAfter(object test)
        {
            if (!Rt.Active) return;
            try
            {
                NUnitTest info = NUnitTest.Read(test);
                if (info.IsSuite) EndScenario();
                else After(info);
            }
            catch (Exception error)
            {
                Log.Debug("the step source failed after a test: " + error);
            }
        }

        private static StepSource Source()
        {
            if (s_source != null || s_gaveUp) return s_source;
            s_source = StepSource.TryOpen("nunit", s_assembly ?? "tests");
            if (s_source == null)
            {
                s_gaveUp = true;
                return null;
            }
            if (!s_exitHooked)
            {
                s_exitHooked = true;
                // A runner that ends without telling the last suite it is over still gets its scenario closed.
                AppDomain.CurrentDomain.ProcessExit += (sender, args) => Finish();
                AppDomain.CurrentDomain.DomainUnload += (sender, args) => Finish();
            }
            return s_source;
        }

        private static void Before(NUnitTest test)
        {
            lock (s_gate)
            {
                StepSource source = Source();
                if (source == null) return;
                if (s_stepOpen)
                {
                    // AfterTest never came for the last test (a runner that aborted it): close it as it stands.
                    source.Boundary(StepEnd("failed", "the test did not finish before the next one began"));
                    s_stepOpen = false;
                    s_scenarioFailed = true;
                }
                MethodEntry method = test.Method;
                if (test.Fixture != s_scenario)
                {
                    EndScenarioLocked();
                    var start = new StringBuilder("{\"type\":\"scenario.start\",\"title\":");
                    Json.String(start, test.FixtureName);
                    if (method?.File.Path != null)
                    {
                        start.Append(",\"source\":{\"file\":");
                        Json.String(start, method.File.Path);
                        start.Append('}');
                    }
                    Time(start);
                    // Another test process may have a scenario open: the answer then comes when it ends.
                    if (!source.Boundary(start.ToString(), waitForOthers: true)) return;
                    s_scenario = test.Fixture;
                    s_scenarioFailed = false;
                }
                var step = new StringBuilder("{\"type\":\"step.start\",\"title\":");
                Json.String(step, test.Name);
                if (method?.File.Path != null)
                {
                    step.Append(",\"source\":{\"file\":");
                    Json.String(step, method.File.Path);
                    step.Append(",\"line\":").Append(method.Line.ToString(CultureInfo.InvariantCulture)).Append('}');
                }
                Time(step);
                source.Send(step.ToString());
                s_stepOpen = true;
            }
        }

        private static void After(NUnitTest test)
        {
            lock (s_gate)
            {
                if (!s_stepOpen || s_source == null) return;
                string status;
                string message;
                NUnitTest.Outcome(test.Raw, out status, out message);
                bool failed = status == "Failed";
                if (failed) s_scenarioFailed = true;
                s_stepOpen = false;
                s_source.Boundary(StepEnd(failed ? "failed" : null, failed ? message : null));
            }
        }

        private static void EndScenario()
        {
            lock (s_gate) EndScenarioLocked();
        }

        private static void EndScenarioLocked()
        {
            if (s_scenario == null || s_source == null) return;
            var end = new StringBuilder("{\"type\":\"scenario.end\",\"status\":");
            Json.String(end, s_scenarioFailed ? "failed" : "passed");
            Time(end);
            s_scenario = null;
            s_source.Boundary(end.ToString());
        }

        /// <summary>The process or AppDomain is going away: close what is open, without waiting for answers.</summary>
        private static void Finish()
        {
            StepSource source = s_source;
            if (source == null) return;
            try
            {
                if (s_stepOpen) source.Send(StepEnd(null, null));
                if (s_scenario != null)
                {
                    var end = new StringBuilder("{\"type\":\"scenario.end\",\"status\":");
                    Json.String(end, s_scenarioFailed ? "failed" : "passed");
                    Time(end);
                    source.Send(end.ToString());
                }
            }
            catch
            {
                // Exiting anyway.
            }
            s_stepOpen = false;
            s_scenario = null;
            source.Close();
        }

        private static string StepEnd(string status, string error)
        {
            var end = new StringBuilder("{\"type\":\"step.end\"");
            if (status != null)
            {
                end.Append(",\"status\":");
                Json.String(end, status);
            }
            if (!string.IsNullOrEmpty(error))
            {
                end.Append(",\"error\":");
                Json.String(end, error.Length > 2000 ? error.Substring(0, 2000) + "…" : error);
            }
            Time(end);
            return end.ToString();
        }

        private static void Time(StringBuilder json)
        {
            json.Append(",\"t\":").Append(Clock.Now().ToString("0.###", CultureInfo.InvariantCulture)).Append("}\n");
        }
    }

    /// <summary>What the step source needs from an NUnit ITest, read by reflection (NUnit 3, 4 and 5 agree).</summary>
    internal sealed class NUnitTest
    {
        internal object Raw;
        internal bool IsSuite;
        internal string Name;
        /// <summary>The fixture's full name: tests with the same one share a scenario.</summary>
        internal string Fixture;
        internal string FixtureName;
        internal MethodEntry Method;

        internal static NUnitTest Read(object test)
        {
            Type type = test.GetType();
            Type itest = type.GetInterface("NUnit.Framework.Interfaces.ITest") ?? type;
            var info = new NUnitTest { Raw = test };
            info.IsSuite = Get(itest, test, "IsSuite") as bool? ?? false;
            info.Name = Get(itest, test, "Name") as string ?? "a test";
            if (info.IsSuite) return info;

            // The nearest fixture above the test. A parameterized test sits one level further down, under a
            // suite named after its method.
            object fixture = Get(itest, test, "Parent");
            for (int hops = 0; fixture != null && hops < 10; hops++)
            {
                string kind = Get(itest, fixture, "TestType") as string;
                if (kind == "TestFixture" || kind == "GenericFixture") break;
                fixture = Get(itest, fixture, "Parent");
            }
            string className = Get(itest, test, "ClassName") as string ?? "Tests";
            info.Fixture = fixture != null ? Get(itest, fixture, "FullName") as string ?? className : className;
            info.FixtureName = fixture != null ? Get(itest, fixture, "Name") as string ?? className : ShortName(className);

            // The woven test method, for the step's source: ITest.Method is an IMethodInfo wrapping a MethodInfo.
            object wrapper = Get(itest, test, "Method");
            if (wrapper != null)
            {
                Type wrapperType = wrapper.GetType();
                Type imethod = wrapperType.GetInterface("NUnit.Framework.Interfaces.IMethodInfo") ?? wrapperType;
                if (Get(imethod, wrapper, "MethodInfo") is MethodInfo method)
                {
                    info.Method = Rt.Registry.Find(method);
                }
            }
            return info;
        }

        /// <summary>
        /// How the test that just ran ended, from TestContext.CurrentContext.Result: Status is "Passed",
        /// "Failed", "Skipped", "Inconclusive" or "Warning".
        /// </summary>
        internal static void Outcome(object test, out string status, out string message)
        {
            status = null;
            message = null;
            Type context = test.GetType().Assembly.GetType("NUnit.Framework.TestContext");
            object current = context?.GetProperty("CurrentContext", BindingFlags.Public | BindingFlags.Static)?.GetValue(null, null);
            object result = current == null ? null : Get(current.GetType(), current, "Result");
            if (result == null) return;
            object outcome = Get(result.GetType(), result, "Outcome");
            object state = outcome == null ? null : Get(outcome.GetType(), outcome, "Status");
            status = state?.ToString();
            message = (Get(result.GetType(), result, "Message") as string)?.Trim();
        }

        private static object Get(Type type, object target, string property)
        {
            PropertyInfo info = type.GetProperty(property, BindingFlags.Public | BindingFlags.Instance);
            return info?.GetValue(target, null);
        }

        private static string ShortName(string className)
        {
            int dot = className.LastIndexOf('.');
            return dot < 0 ? className : className.Substring(dot + 1);
        }
    }

    /// <summary>
    /// The step source's own connection: it says where scenarios and steps begin and end, answers marks (it
    /// has nothing of its own to hand over), and waits for the collector's `done` after each boundary.
    /// </summary>
    internal sealed class StepSource
    {
        // A boundary waits for every provider to answer its mark, which the collector gives up on after five
        // seconds each. Past this, the collector is taken to be gone. A scenario start can wait much longer,
        // for another test process's scenario to end, and so waits for as long as the connection is open.
        private const int AnswerTimeoutMs = 60_000;

        private static readonly Regex s_step = new Regex("\"step\"\\s*:\\s*(\\d+)");

        private readonly Wire _wire;
        private readonly object _writeGate = new object();
        private readonly SemaphoreSlim _done = new SemaphoreSlim(0);
        private volatile bool _closed;

        private StepSource(Wire wire)
        {
            _wire = wire;
        }

        internal static StepSource TryOpen(string provider, string process)
        {
            Wire wire = Wire.Open(provider, process, "runner");
            if (wire == null) return null;
            var source = new StepSource(wire);
            new Thread(source.ReadLoop) { IsBackground = true, Name = "veyr-steps" }.Start();
            return source;
        }

        private void ReadLoop()
        {
            try
            {
                string line;
                while ((line = _wire.Reader.ReadLine()) != null)
                {
                    string type = Wire.TypeOf(line);
                    if (type == "done")
                    {
                        _done.Release();
                    }
                    else if (type == "mark")
                    {
                        Match step = s_step.Match(line);
                        if (step.Success) Send("{\"type\":\"marked\",\"step\":" + step.Groups[1].Value + "}\n");
                    }
                }
            }
            catch (Exception error)
            {
                Log.Debug("the step source stopped reading: " + error.Message);
            }
            _closed = true;
            _done.Release();
        }

        internal void Send(string json)
        {
            if (_closed) return;
            try
            {
                lock (_writeGate) _wire.Write(json);
            }
            catch (Exception error)
            {
                Log.Debug("the step source could not write: " + error.Message);
                Close();
            }
        }

        /// <summary>Send an event the collector answers with `done`, and wait for that answer.</summary>
        internal bool Boundary(string json, bool waitForOthers = false)
        {
            Send(json);
            if (_closed) return false;
            if (_done.Wait(waitForOthers ? Timeout.Infinite : AnswerTimeoutMs) && !_closed) return true;
            Log.Debug("the collector did not answer a step boundary; no more steps are reported");
            Close();
            return false;
        }

        internal void Close()
        {
            _closed = true;
            _wire.Close();
        }
    }
}
