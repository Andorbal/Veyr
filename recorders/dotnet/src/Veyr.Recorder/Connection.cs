// The socket to the collector: handshake, a writer thread that turns buffered records into JSON lines,
// and a reader thread that answers `mark`.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace Veyr.Recorder
{
    internal sealed class Connection
    {
        private const int ConnectTimeoutMs = 1000;
        private const int WelcomeTimeoutMs = 2000;
        private const int FlushEveryMs = 20;
        private const int SendAtChars = 256 * 1024;

        // A client can read the last byte of a response before the server has finished the request, so a
        // `mark` sent "after the response" may arrive while its `response` event is still to come. The
        // answer to a mark therefore waits, up to this long, for requests in flight to end.
        private static readonly int s_settleMs = SettleMs();

        private static readonly Regex s_type = new Regex("\"type\"\\s*:\\s*\"([^\"]*)\"");
        private static readonly Regex s_step = new Regex("\"step\"\\s*:\\s*(\\d+)");
        private static readonly Regex s_root = new Regex("\"root\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
        private static readonly UTF8Encoding s_utf8 = new UTF8Encoding(false);

        private readonly Socket _socket;
        private readonly NetworkStream _stream;
        private readonly StreamReader _reader;

        // Held for every write, so a step's events, its counters and its `marked` go out in order.
        private readonly object _writeGate = new object();
        private readonly StringBuilder _json = new StringBuilder(64 * 1024);
        private Record[] _spare;

        /// <summary>The repository root that every `file` is made relative to.</summary>
        internal string Root { get; private set; }

        private Connection(Socket socket)
        {
            _socket = socket;
            _stream = new NetworkStream(socket, false);
            _reader = new StreamReader(_stream, s_utf8);
        }

        /// <summary>
        /// Connect and shake hands, or return null. This runs on the application's thread, once, at
        /// startup, so it is bounded: a refused connection returns at once, a silent collector costs at
        /// most the two timeouts.
        /// </summary>
        internal static Connection TryOpen()
        {
            string address = Environment.GetEnvironmentVariable("VEYR_COLLECTOR");
            if (string.IsNullOrEmpty(address)) return null;

            Uri uri;
            if (!Uri.TryCreate(address, UriKind.Absolute, out uri) || uri.Scheme != "tcp")
            {
                Log.Debug("VEYR_COLLECTOR is not a tcp:// address: " + address);
                return null;
            }
            string token = null;
            foreach (string pair in uri.Query.TrimStart('?').Split('&'))
            {
                if (pair.StartsWith("token=", StringComparison.Ordinal)) token = Uri.UnescapeDataString(pair.Substring(6));
            }

            Socket socket = null;
            try
            {
                socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
                IAsyncResult pending = socket.BeginConnect(uri.Host, uri.Port, null, null);
                if (!pending.AsyncWaitHandle.WaitOne(ConnectTimeoutMs)) throw new TimeoutException("connect timed out");
                socket.EndConnect(pending);

                var connection = new Connection(socket);
                var hello = new StringBuilder();
                hello.Append("{\"type\":\"hello\",\"v\":0,\"provider\":\"dotnet\",\"process\":");
                Json.String(hello, ProcessName());
                hello.Append(",\"kind\":\"server\"");
                if (token != null)
                {
                    hello.Append(",\"token\":");
                    Json.String(hello, token);
                }
                hello.Append("}\n");
                connection.WriteRaw(hello.ToString());

                socket.ReceiveTimeout = WelcomeTimeoutMs;
                string welcome = connection._reader.ReadLine();
                if (welcome == null || s_type.Match(welcome).Groups[1].Value != "welcome")
                {
                    throw new IOException("the collector did not answer hello with welcome");
                }
                socket.ReceiveTimeout = 0;

                string root = Environment.GetEnvironmentVariable("VEYR_ROOT");
                if (string.IsNullOrEmpty(root))
                {
                    Match match = s_root.Match(welcome);
                    if (match.Success) root = Regex.Unescape(match.Groups[1].Value);
                }
                if (string.IsNullOrEmpty(root)) throw new IOException("no VEYR_ROOT and no root in welcome");
                connection.Root = Path.GetFullPath(root);
                Log.Debug("connected to " + uri.Host + ":" + uri.Port + ", root " + connection.Root);
                return connection;
            }
            catch (Exception error)
            {
                Log.Debug("not recording: " + error.Message);
                try
                {
                    socket?.Dispose();
                }
                catch
                {
                    // Nothing to do about a socket that will not close.
                }
                return null;
            }
        }

        private static int SettleMs()
        {
            int value;
            return int.TryParse(Environment.GetEnvironmentVariable("VEYR_MARK_SETTLE_MS"), out value) && value >= 0 ? value : 250;
        }

        private static string ProcessName()
        {
            string name = Environment.GetEnvironmentVariable("VEYR_PROCESS");
            if (!string.IsNullOrEmpty(name)) return name;
            try
            {
                return System.Reflection.Assembly.GetEntryAssembly()?.GetName().Name ?? "dotnet";
            }
            catch
            {
                return "dotnet";
            }
        }

        internal void Close()
        {
            try
            {
                _socket.Dispose();
            }
            catch
            {
                // Already gone.
            }
        }

        internal void Start()
        {
            // Background threads: the recorder must never keep a finished app alive.
            new Thread(WriteLoop) { IsBackground = true, Name = "veyr-writer" }.Start();
            new Thread(ReadLoop) { IsBackground = true, Name = "veyr-reader" }.Start();
            AppDomain.CurrentDomain.ProcessExit += (sender, args) => Guarded(Flush);
        }

        private void WriteLoop()
        {
            while (Rt.Active)
            {
                Thread.Sleep(FlushEveryMs);
                Guarded(Flush);
            }
        }

        private void ReadLoop()
        {
            try
            {
                string line;
                while ((line = _reader.ReadLine()) != null)
                {
                    if (s_type.Match(line).Groups[1].Value != "mark") continue;
                    Match step = s_step.Match(line);
                    if (step.Success) AnswerMark(int.Parse(step.Groups[1].Value, CultureInfo.InvariantCulture));
                }
                Rt.Deactivate("the collector closed the connection");
            }
            catch (Exception error)
            {
                Rt.Deactivate("reading from the collector failed: " + error.Message);
            }
        }

        private void Guarded(Action action)
        {
            if (!Rt.Active) return;
            try
            {
                action();
            }
            catch (Exception error)
            {
                Rt.Deactivate("writing to the collector failed: " + error.Message);
            }
        }

        private void Flush()
        {
            lock (_writeGate)
            {
                AppendBuffered();
                Send();
            }
        }

        /// <summary>The step is ending: buffered events, then counters, then `marked`, in one write.</summary>
        private void AnswerMark(int step)
        {
            Guarded(() =>
            {
                var waited = System.Diagnostics.Stopwatch.StartNew();
                while (Rt.OpenRequests > 0 && waited.ElapsedMilliseconds < s_settleMs) Thread.Sleep(1);
                lock (_writeGate)
                {
                    AppendBuffered();
                    AppendCounters();
                    _json.Append("{\"type\":\"marked\",\"step\":").Append(step.ToString(CultureInfo.InvariantCulture)).Append("}\n");
                    Send();
                }
            });
        }

        private void AppendBuffered()
        {
            Record[] records = Rt.Buffer.Take(_spare, out int count, out long dropped);
            for (int i = 0; i < count; i++)
            {
                Append(ref records[i]);
                // A busy step can leave a million records here; they go out in pieces, not as one string.
                if (_json.Length >= SendAtChars) Send();
            }
            Array.Clear(records, 0, count);
            _spare = records;
            if (dropped > 0) Log.Debug(dropped + " events were dropped: the buffer was full");
        }

        private void Append(ref Record record)
        {
            StringBuilder json = _json;
            switch (record.Kind)
            {
                case RecordKind.Call:
                    MethodEntry method = Rt.Registry.Method(record.Method);
                    if (method == null || method.File.Path == null) return;
                    json.Append("{\"type\":\"call\",\"id\":\"").Append(record.Id).Append('"');
                    if (record.Parent != 0) json.Append(",\"parent\":\"").Append(record.Parent).Append('"');
                    if (record.Indirect) json.Append(",\"indirect\":true");
                    json.Append(",\"file\":");
                    Json.String(json, method.File.Path);
                    json.Append(",\"line\":").Append(method.Line).Append(",\"end\":").Append(method.End).Append(",\"name\":");
                    Json.String(json, method.Name);
                    break;
                case RecordKind.RequestIn:
                    json.Append("{\"type\":\"request.in\",\"id\":\"").Append(record.Id).Append("\",\"method\":");
                    Json.String(json, record.Text);
                    json.Append(",\"url\":");
                    Json.String(json, record.Text2);
                    if (!string.IsNullOrEmpty(record.Text3))
                    {
                        json.Append(",\"link\":");
                        Json.String(json, record.Text3);
                    }
                    break;
                case RecordKind.Response:
                    json.Append("{\"type\":\"response\",\"request\":\"").Append(record.Id).Append("\",\"status\":").Append(record.Status);
                    break;
                case RecordKind.Effect:
                    json.Append("{\"type\":\"effect\",\"kind\":");
                    Json.String(json, record.Text);
                    if (record.Parent != 0) json.Append(",\"parent\":\"").Append(record.Parent).Append('"');
                    json.Append(",\"text\":");
                    Json.String(json, record.Text2 ?? "");
                    break;
                default:
                    return;
            }
            json.Append(",\"t\":").Append(record.T.ToString("0.###", CultureInfo.InvariantCulture)).Append("}\n");
        }

        /// <summary>`source` once per file, then `lines` for every file with a line that ran since the last mark.</summary>
        private void AppendCounters()
        {
            var ran = new List<int>();
            lock (Rt.Registry.Gate)
            foreach (FileEntry file in Rt.Registry.Files)
            {
                if (file.Path == null) continue;
                if (!file.SourceSent)
                {
                    file.SourceSent = true;
                    _json.Append("{\"type\":\"source\",\"file\":");
                    Json.String(_json, file.Path);
                    _json.Append(",\"executable\":");
                    Json.Ranges(_json, file.Executable);
                    _json.Append("}\n");
                }

                ran.Clear();
                foreach (byte[] hits in file.Hits)
                {
                    for (int line = 0; line < hits.Length; line++)
                    {
                        // Read and clear one cell at a time. A line that runs between the two is counted in
                        // the next step, which is where a step boundary this racy puts it anyway.
                        if (hits[line] == 0) continue;
                        hits[line] = 0;
                        ran.Add(line);
                    }
                }
                if (ran.Count == 0) continue;
                ran.Sort();
                _json.Append("{\"type\":\"lines\",\"file\":");
                Json.String(_json, file.Path);
                _json.Append(",\"ran\":");
                Json.Ranges(_json, ran);
                _json.Append("}\n");
            }
        }

        private void Send()
        {
            if (_json.Length == 0) return;
            string text = _json.ToString();
            _json.Clear();
            WriteRaw(text);
        }

        private void WriteRaw(string text)
        {
            byte[] bytes = s_utf8.GetBytes(text);
            _stream.Write(bytes, 0, bytes.Length);
        }
    }

    internal static class Json
    {
        internal static void String(StringBuilder json, string value)
        {
            json.Append('"');
            foreach (char c in value)
            {
                switch (c)
                {
                    case '"': json.Append("\\\""); break;
                    case '\\': json.Append("\\\\"); break;
                    case '\n': json.Append("\\n"); break;
                    case '\r': json.Append("\\r"); break;
                    case '\t': json.Append("\\t"); break;
                    default:
                        if (c < ' ') json.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else json.Append(c);
                        break;
                }
            }
            json.Append('"');
        }

        /// <summary>Sorted line numbers as the format's ranges: runs of consecutive lines become [first,last].</summary>
        internal static void Ranges(StringBuilder json, IEnumerable<int> sorted)
        {
            json.Append('[');
            bool any = false;
            int first = -1, last = -1;
            foreach (int line in sorted)
            {
                if (first >= 0 && line == last) continue;
                if (first >= 0 && line == last + 1)
                {
                    last = line;
                    continue;
                }
                if (first >= 0) One(json, first, last, ref any);
                first = last = line;
            }
            if (first >= 0) One(json, first, last, ref any);
            json.Append(']');
        }

        private static void One(StringBuilder json, int first, int last, ref bool any)
        {
            if (any) json.Append(',');
            any = true;
            if (first == last) json.Append(first);
            else json.Append('[').Append(first).Append(',').Append(last).Append(']');
        }
    }
}
