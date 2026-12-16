// The runtime the woven code calls. Everything public here is part of the contract with Veyr.Weaver
// (it emits calls to Boot, Register, Enter and Leave by name) and with Veyr.StartupHook.
//
// Rules this file keeps:
//   - when VEYR_COLLECTOR is unset, or the collector cannot be reached, every entry point is a cheap no-op;
//   - nothing here may throw into the application;
//   - the hot path (Enter/Leave) does no I/O and no string work: it appends a small struct to a buffer.
using System;
using System.Collections.Generic;
using System.Threading;

namespace Veyr.Recorder
{
    /// <summary>One node of the call tree: a recorded call, or a request this process received.</summary>
    public sealed class Frame
    {
        internal readonly long Id;
        internal readonly bool IsRequest;

        internal Frame(long id, bool isRequest)
        {
            Id = id;
            IsRequest = isRequest;
        }
    }

    public static class Rt
    {
        // The call (or request) the current logical flow is inside. AsyncLocal, not ThreadStatic: the value
        // travels with the ExecutionContext, so it survives `await` and never leaks between requests.
        private static readonly AsyncLocal<Frame> s_current = new AsyncLocal<Frame>();

        private static bool s_active;
        private static long s_nextId;
        private static int s_openRequests;
        private static Connection s_connection;

        internal static readonly Registry Registry = new Registry();
        internal static readonly EventBuffer Buffer = new EventBuffer();
        internal static readonly CallTable Calls = new CallTable();

        internal static long NextId() => Interlocked.Increment(ref s_nextId);

        static Rt()
        {
            try
            {
                s_connection = Connection.TryOpen();
                s_active = s_connection != null;
                if (s_active) s_connection.Start();
            }
            catch (Exception error)
            {
                s_active = false;
                Log.Debug("boot failed: " + error);
            }
        }

        /// <summary>True while events are being sent to a collector.</summary>
        public static bool Active => s_active;

        /// <summary>
        /// Called from the woven assembly's module initializer and from the startup hook. Running the static
        /// constructor is the whole job: it connects (or decides not to).
        /// </summary>
        public static void Boot()
        {
        }

        internal static void Deactivate(string why)
        {
            if (!s_active) return;
            s_active = false;
            Buffer.Clear();
            // Closed, so the collector sees this provider leave and stops waiting for its `marked`.
            s_connection?.Close();
            Log.Debug("recording stopped: " + why);
        }

        /// <summary>
        /// Called once per woven assembly, from the static constructor of its injected map class.
        /// Returns the id of the assembly's first method; the weaver adds a method's index to it.
        /// </summary>
        public static int Register(byte[][] hits, string map)
        {
            if (!s_active) return 0;
            try
            {
                return Registry.Add(hits, map, s_connection.Root);
            }
            catch (Exception error)
            {
                Deactivate("could not read a woven assembly's map: " + error.Message);
                return 0;
            }
        }

        /// <summary>
        /// A woven method was entered. Returns the frame that was current before, which the method hands
        /// back to <see cref="Leave"/> in its finally block.
        /// </summary>
        public static Frame Enter(int method)
        {
            if (!s_active) return null;
            return EnterRecording(method);
        }

        private static Frame EnterRecording(int method)
        {
            Frame previous = s_current.Value;
            if (!Registry.IsRecorded(method)) return previous;
            // The same function called again from the same call in this step is folded into the first one:
            // one record with a count, and what each of them called beneath it. A loop costs one record,
            // not one per turn.
            long id = Calls.Enter(previous == null ? 0 : previous.Id, method, previous == null || previous.IsRequest);
            s_current.Value = new Frame(id, false);
            return previous;
        }

        public static void Leave(Frame previous)
        {
            if (!s_active) return;
            s_current.Value = previous;
        }

        /// <summary>
        /// This process received a request. The returned frame becomes the parent of what runs next.
        /// <paramref name="link"/> is what the sender put in the x-veyr-link header, or null.
        /// </summary>
        public static Frame RequestStart(string method, string url, string link)
        {
            if (!s_active) return null;
            long id = Interlocked.Increment(ref s_nextId);
            var frame = new Frame(id, true);
            s_current.Value = frame;
            Interlocked.Increment(ref s_openRequests);
            Buffer.Add(new Record { Kind = RecordKind.RequestIn, Id = id, Text = method, Text2 = url, Text3 = link, T = Clock.Now() });
            return frame;
        }

        public static void RequestEnd(Frame request, int status)
        {
            if (!s_active || request == null) return;
            Interlocked.Decrement(ref s_openRequests);
            Buffer.Add(new Record { Kind = RecordKind.Response, Id = request.Id, Status = status, T = Clock.Now() });
            if (ReferenceEquals(s_current.Value, request)) s_current.Value = null;
        }

        /// <summary>Requests that have a `request.in` but no `response` yet.</summary>
        internal static int OpenRequests => Volatile.Read(ref s_openRequests);

        /// <summary>Something the code did to the outside world, such as a SQL statement.</summary>
        public static void Effect(string kind, string text)
        {
            if (!s_active) return;
            Frame current = s_current.Value;
            Buffer.Add(new Record
            {
                Kind = RecordKind.Effect,
                Parent = current == null ? 0 : current.Id,
                Text = kind,
                Text2 = text,
                T = Clock.Now(),
            });
        }
    }

    internal static class Clock
    {
        private static readonly double s_originMs =
            (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        private static readonly long s_originTicks = System.Diagnostics.Stopwatch.GetTimestamp();
        private static readonly double s_msPerTick = 1000.0 / System.Diagnostics.Stopwatch.Frequency;

        /// <summary>Milliseconds since the Unix epoch, with fractions, from a monotonic clock.</summary>
        internal static double Now() =>
            s_originMs + (System.Diagnostics.Stopwatch.GetTimestamp() - s_originTicks) * s_msPerTick;
    }

    internal static class Log
    {
        private static readonly bool s_enabled = Environment.GetEnvironmentVariable("VEYR_DEBUG") == "1";

        internal static void Debug(string message)
        {
            if (!s_enabled) return;
            try
            {
                Console.Error.WriteLine("[veyr] " + message);
            }
            catch
            {
                // A recorder never brings the app down, not even over a closed stderr.
            }
        }
    }

    internal enum RecordKind : byte
    {
        Call,
        RequestIn,
        Response,
        Effect,
    }

    /// <summary>One buffered event, before it becomes JSON on the writer thread.</summary>
    internal struct Record
    {
        internal RecordKind Kind;
        internal bool Indirect;
        internal int Method;
        internal int Status;
        internal long Id;
        internal long Parent;
        /// <summary>For a call: how many calls this record stands for.</summary>
        internal int Count;
        internal double T;
        internal string Text;
        internal string Text2;
        internal string Text3;
    }

    /// <summary>
    /// The calls of the current step, one record per function and caller, each with how many times it ran.
    /// Sent when the step ends (when the collector asks), since only then is every count known.
    /// </summary>
    internal sealed class CallTable
    {
        private const int Limit = 2_000_000;

        private readonly struct Key : IEquatable<Key>
        {
            private readonly long _parent;
            private readonly int _method;

            internal Key(long parent, int method)
            {
                _parent = parent;
                _method = method;
            }

            public bool Equals(Key other) => _parent == other._parent && _method == other._method;
            public override bool Equals(object obj) => obj is Key other && Equals(other);
            public override int GetHashCode() => unchecked((int)_parent * 397 ^ (int)(_parent >> 32) ^ _method * 31);
        }

        private readonly object _gate = new object();
        private Dictionary<Key, int> _index = new Dictionary<Key, int>();
        private Record[] _items = new Record[4096];
        private int _count;
        private long _dropped;

        /// <summary>The id the call is recorded under: a new one, or the first call's of the same function from the same caller.</summary>
        internal long Enter(long parent, int method, bool indirect)
        {
            var key = new Key(parent, method);
            lock (_gate)
            {
                if (_index.TryGetValue(key, out int at))
                {
                    _items[at].Count++;
                    return _items[at].Id;
                }
                long id = Rt.NextId();
                if (_count == _items.Length)
                {
                    if (_count >= Limit)
                    {
                        _dropped++;
                        return id;
                    }
                    Array.Resize(ref _items, _count * 2);
                }
                _items[_count] = new Record
                {
                    Kind = RecordKind.Call,
                    Id = id,
                    Parent = parent,
                    Indirect = indirect,
                    Method = method,
                    Count = 1,
                    T = Clock.Now(),
                };
                _index.Add(key, _count++);
                return id;
            }
        }

        /// <summary>Everything recorded since the last call, and a fresh table for the next step.</summary>
        internal Record[] Take(out int count, out long dropped)
        {
            lock (_gate)
            {
                Record[] taken = _items;
                count = _count;
                dropped = _dropped;
                _items = new Record[4096];
                _index = new Dictionary<Key, int>();
                _count = 0;
                _dropped = 0;
                return taken;
            }
        }
    }

    internal sealed class EventBuffer
    {
        // Enough for a very busy step; past it events are dropped rather than growing without bound
        // while a collector is slow or gone.
        private const int Limit = 2_000_000;

        private readonly object _gate = new object();
        private Record[] _items = new Record[4096];
        private int _count;
        private long _dropped;

        internal void Add(in Record record)
        {
            lock (_gate)
            {
                if (_count == _items.Length)
                {
                    if (_count >= Limit)
                    {
                        _dropped++;
                        return;
                    }
                    Array.Resize(ref _items, _count * 2);
                }
                _items[_count++] = record;
            }
        }

        /// <summary>Swap the filled buffer for <paramref name="spare"/>; returns what was buffered.</summary>
        internal Record[] Take(Record[] spare, out int count, out long dropped)
        {
            lock (_gate)
            {
                Record[] taken = _items;
                count = _count;
                dropped = _dropped;
                _items = spare != null && spare.Length >= 4096 ? spare : new Record[4096];
                _count = 0;
                _dropped = 0;
                return taken;
            }
        }

        internal void Clear()
        {
            lock (_gate)
            {
                _items = new Record[4096];
                _count = 0;
            }
        }
    }

    internal sealed class MethodEntry
    {
        internal string Name;
        internal FileEntry File;
        internal int Line;
        internal int End;
    }

    internal sealed class FileEntry
    {
        /// <summary>Path relative to the repository root, forward slashes; null when the file is outside it.</summary>
        internal string Path;
        internal readonly List<byte[]> Hits = new List<byte[]>();
        internal readonly SortedSet<int> Executable = new SortedSet<int>();
        internal bool SourceSent;
    }

    /// <summary>What the woven assemblies told us about themselves: files, methods, hit arrays.</summary>
    internal sealed class Registry
    {
        private readonly object _gate = new object();
        private readonly Dictionary<string, FileEntry> _filesByPath = new Dictionary<string, FileEntry>();
        private readonly List<FileEntry> _files = new List<FileEntry>();

        // Replaced, never changed in place, so Enter can read it without a lock.
        private volatile MethodEntry[] _methods = new MethodEntry[0];

        // "assembly|key" -> method, for whoever has a MethodInfo and wants its source: the step source, which is
        // handed the test method by the test framework. The key is the weaver's: "Type+Nested::Name/argc".
        private readonly Dictionary<string, MethodEntry> _byKey = new Dictionary<string, MethodEntry>();

        /// <summary>The recorded method this MethodInfo names, or null.</summary>
        internal MethodEntry Find(System.Reflection.MethodInfo method)
        {
            Type type = method.DeclaringType;
            if (type == null) return null;
            if (type.IsGenericType) type = type.GetGenericTypeDefinition();
            string key = type.Assembly.GetName().Name + "|" + type.FullName + "::" + method.Name + "/" + method.GetParameters().Length;
            lock (_gate)
            {
                return _byKey.TryGetValue(key, out MethodEntry entry) ? entry : null;
            }
        }

        internal MethodEntry Method(int id)
        {
            MethodEntry[] methods = _methods;
            return (uint)id < (uint)methods.Length ? methods[id] : null;
        }

        internal bool IsRecorded(int id)
        {
            MethodEntry[] methods = _methods;
            return (uint)id < (uint)methods.Length && methods[id].File.Path != null;
        }

        /// <summary>Held while a woven assembly registers, and by the writer while it reads the files.</summary>
        internal object Gate => _gate;

        internal List<FileEntry> Files => _files;

        /// <summary>
        /// The map is text, one record per line, tab separated:
        ///   A  assembly-name
        ///   F  path-as-in-the-pdb  executable-lines ("3,5-9,12")
        ///   M  file-index  first-line  last-line  name  key
        /// File n of the map owns hits[n], a byte per source line.
        /// </summary>
        internal int Add(byte[][] hits, string map, string root)
        {
            var files = new List<FileEntry>();
            var methods = new List<MethodEntry>();
            string assembly = null;
            lock (_gate)
            {
                foreach (string line in map.Split('\n'))
                {
                    if (line.Length == 0) continue;
                    string[] parts = line.Split('\t');
                    if (parts[0] == "A")
                    {
                        assembly = parts[1];
                    }
                    else if (parts[0] == "F")
                    {
                        string relative = Paths.Relative(root, parts[1]);
                        // A file outside the root still needs an entry: its methods index into `files`.
                        string key = relative ?? "\0" + parts[1];
                        if (!_filesByPath.TryGetValue(key, out FileEntry file))
                        {
                            file = new FileEntry { Path = relative };
                            _filesByPath.Add(key, file);
                            _files.Add(file);
                        }
                        file.Hits.Add(hits[files.Count]);
                        Ranges.Parse(parts[2], file.Executable);
                        files.Add(file);
                    }
                    else if (parts[0] == "M")
                    {
                        var method = new MethodEntry
                        {
                            File = files[int.Parse(parts[1])],
                            Line = int.Parse(parts[2]),
                            End = int.Parse(parts[3]),
                            Name = parts[4],
                        };
                        methods.Add(method);
                        if (assembly != null && parts.Length > 5) _byKey[assembly + "|" + parts[5]] = method;
                    }
                }

                MethodEntry[] before = _methods;
                var after = new MethodEntry[before.Length + methods.Count];
                Array.Copy(before, after, before.Length);
                methods.CopyTo(after, before.Length);
                _methods = after;
                return before.Length;
            }
        }
    }

    internal static class Paths
    {
        /// <summary>The path relative to root with forward slashes, or null when it is not beneath root.</summary>
        internal static string Relative(string root, string path)
        {
            if (string.IsNullOrEmpty(root) || string.IsNullOrEmpty(path)) return null;
            string normalRoot = root.Replace('\\', '/').TrimEnd('/') + "/";
            string normalPath = path.Replace('\\', '/');
            // Windows and (by default) macOS file systems ignore case; a PDB may hold either spelling.
            StringComparison comparison = System.IO.Path.DirectorySeparatorChar == '\\'
                ? StringComparison.OrdinalIgnoreCase
                : StringComparison.Ordinal;
            if (!normalPath.StartsWith(normalRoot, comparison)) return null;
            return normalPath.Substring(normalRoot.Length);
        }
    }

    internal static class Ranges
    {
        internal static void Parse(string text, SortedSet<int> into)
        {
            if (text.Length == 0) return;
            foreach (string part in text.Split(','))
            {
                int dash = part.IndexOf('-');
                if (dash < 0)
                {
                    into.Add(int.Parse(part));
                    continue;
                }
                int last = int.Parse(part.Substring(dash + 1));
                for (int n = int.Parse(part.Substring(0, dash)); n <= last; n++) into.Add(n);
            }
        }
    }
}
