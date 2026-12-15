// Loaded by the runtime before the application's Main when DOTNET_STARTUP_HOOKS names this assembly.
// It watches the diagnostic events ASP.NET Core and EF Core already publish, so the application's
// source and its dependencies stay untouched.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Data.Common;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using Veyr.Recorder;

// The runtime looks for exactly this: a type named StartupHook, in no namespace, with Initialize().
internal static class StartupHook
{
    public static void Initialize()
    {
        if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("VEYR_COLLECTOR"))) return;
        try
        {
            // The variable reaches every .NET process below `veyr record`, the SDK's own included
            // (`dotnet run`, `dotnet test`, the build). Those are tools, not the application.
            string entry = Assembly.GetEntryAssembly()?.GetName().Name ?? "";
            if (entry == "dotnet" || entry == "MSBuild" || entry == "VBCSCompiler" || entry == "vstest.console") return;

            // An app that was woven has Veyr.Recorder in its deps.json. One that was not (only requests
            // and SQL wanted) finds the copy that sits beside this hook.
            string beside = Path.Combine(Path.GetDirectoryName(typeof(StartupHook).Assembly.Location) ?? ".", "Veyr.Recorder.dll");
            AssemblyLoadContext.Default.Resolving += (context, name) =>
                name.Name == "Veyr.Recorder" && File.Exists(beside) ? context.LoadFromAssemblyPath(beside) : null;
            Veyr.Hook.Observers.Install();
        }
        catch (Exception error)
        {
            if (Environment.GetEnvironmentVariable("VEYR_DEBUG") == "1") Console.Error.WriteLine("[veyr] startup hook failed: " + error);
        }
    }
}

namespace Veyr.Hook
{
    internal static class Observers
    {
        // Subscriptions live as long as the process.
        private static readonly List<IDisposable> s_subscriptions = new List<IDisposable>();

        [MethodImpl(MethodImplOptions.NoInlining)]
        internal static void Install()
        {
            // In a test host the recorder connects when the woven test assembly loads, which tells it the
            // process's name (the test project's). Until then the observers below touch nothing: each event
            // they see starts the recorder itself, and costs nothing when there is no collector.
            if (!TestRun.IsTestHost(Assembly.GetEntryAssembly()?.GetName().Name))
            {
                Rt.Boot();
                if (!Rt.Active) return;
            }
            s_subscriptions.Add(DiagnosticListener.AllListeners.Subscribe(new ListenerObserver()));
        }

        private sealed class ListenerObserver : IObserver<DiagnosticListener>
        {
            public void OnNext(DiagnosticListener listener)
            {
                IDisposable subscription = null;
                switch (listener.Name)
                {
                    case "Microsoft.AspNetCore":
                        subscription = listener.Subscribe(new RequestObserver(), name => name.StartsWith(RequestObserver.Activity, StringComparison.Ordinal));
                        break;
                    case "Microsoft.EntityFrameworkCore":
                        subscription = listener.Subscribe(new SqlObserver(), name => name == SqlObserver.EfExecuting);
                        break;
                    case "SqlClientDiagnosticListener":
                        subscription = listener.Subscribe(new SqlObserver(), name => name == SqlObserver.MicrosoftSqlClientBefore || name == SqlObserver.SystemSqlClientBefore);
                        break;
                }
                if (subscription != null) lock (s_subscriptions) s_subscriptions.Add(subscription);
            }

            public void OnCompleted() { }
            public void OnError(Exception error) { }
        }
    }

    /// <summary>`request.in` and `response`, from the hosting layer's request activity.</summary>
    internal sealed class RequestObserver : IObserver<KeyValuePair<string, object>>
    {
        internal const string Activity = "Microsoft.AspNetCore.Hosting.HttpRequestIn";
        private const string Start = Activity + ".Start";
        private const string Stop = Activity + ".Stop";

        // What the Node provider reads too: the sender's `request.out` carries the same value as `link`.
        private const string LinkHeader = "x-veyr-link";

        // HttpContext → the frame its request.in created. Weak, so an abandoned request costs nothing.
        private static readonly ConditionalWeakTable<object, Frame> s_requests = new ConditionalWeakTable<object, Frame>();

        public void OnNext(KeyValuePair<string, object> item)
        {
            try
            {
                object context = item.Value;
                if (context == null) return;
                if (item.Key == Start)
                {
                    object request = Reflect.Get(context, "Request");
                    string method = (string)Reflect.Get(request, "Method");
                    string url = Reflect.Get(request, "PathBase").ToString() + Reflect.Get(request, "Path") + Reflect.Get(request, "QueryString");
                    // This callback runs synchronously inside the server's request loop, before the
                    // application is invoked, so the AsyncLocal that RequestStart sets flows into the
                    // middleware pipeline and the handler: the same way Activity.Current gets there.
                    Frame frame = Rt.RequestStart(method, url, Reflect.Header(request, LinkHeader));
                    if (frame != null) s_requests.Add(context, frame);
                }
                else if (item.Key == Stop)
                {
                    if (!s_requests.TryGetValue(context, out Frame frame)) return;
                    s_requests.Remove(context);
                    Rt.RequestEnd(frame, (int)Reflect.Get(Reflect.Get(context, "Response"), "StatusCode"));
                }
            }
            catch (Exception error)
            {
                Reflect.Report(error);
            }
        }

        public void OnCompleted() { }
        public void OnError(Exception error) { }
    }

    /// <summary>`effect` kind "sql", from EF Core's command events and from SqlClient's own.</summary>
    internal sealed class SqlObserver : IObserver<KeyValuePair<string, object>>
    {
        internal const string EfExecuting = "Microsoft.EntityFrameworkCore.Database.Command.CommandExecuting";
        internal const string MicrosoftSqlClientBefore = "Microsoft.Data.SqlClient.WriteCommandBefore";
        internal const string SystemSqlClientBefore = "System.Data.SqlClient.WriteCommandBefore";

        // EF Core over SqlClient publishes the same command twice, once from each layer.
        [ThreadStatic]
        private static WeakReference<DbCommand> t_lastCommand;

        public void OnNext(KeyValuePair<string, object> item)
        {
            try
            {
                if (item.Value == null) return;
                if (!(Reflect.Get(item.Value, "Command") is DbCommand command)) return;
                if (t_lastCommand != null && t_lastCommand.TryGetTarget(out DbCommand last) && ReferenceEquals(last, command) && item.Key != EfExecuting) return;
                t_lastCommand = new WeakReference<DbCommand>(command);
                Rt.Effect("sql", command.CommandText);
            }
            catch (Exception error)
            {
                Reflect.Report(error);
            }
        }

        public void OnCompleted() { }
        public void OnError(Exception error) { }
    }

    /// <summary>
    /// Property reads by name. Reflection rather than a reference to ASP.NET Core or EF Core, so one hook
    /// assembly serves every version of both, and console apps that have neither.
    /// </summary>
    internal static class Reflect
    {
        private static readonly ConcurrentDictionary<(Type, string), PropertyInfo> s_properties = new ConcurrentDictionary<(Type, string), PropertyInfo>();

        internal static object Get(object target, string property)
        {
            PropertyInfo info = s_properties.GetOrAdd((target.GetType(), property), key => key.Item1.GetProperty(key.Item2, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic));
            return info?.GetValue(target);
        }

        private static readonly ConcurrentDictionary<Type, MethodInfo> s_headerGetters = new ConcurrentDictionary<Type, MethodInfo>();

        /// <summary>One request header, or null. Servers implement the header indexer explicitly, so it is found on the interface.</summary>
        internal static string Header(object request, string name)
        {
            object headers = Get(request, "Headers");
            if (headers == null) return null;
            MethodInfo getter = s_headerGetters.GetOrAdd(headers.GetType(), type => type.GetInterface("Microsoft.AspNetCore.Http.IHeaderDictionary")?.GetProperty("Item")?.GetGetMethod());
            string value = getter?.Invoke(headers, new object[] { name })?.ToString();
            return string.IsNullOrEmpty(value) ? null : value;
        }

        internal static void Report(Exception error)
        {
            if (Environment.GetEnvironmentVariable("VEYR_DEBUG") == "1") Console.Error.WriteLine("[veyr] observer failed: " + error.Message);
        }
    }
}
