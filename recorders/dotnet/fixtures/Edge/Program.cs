// A console program whose only job is to contain the shapes of C# that are awkward to rewrite:
// iterators, async of every flavour, lambdas, local functions, generics, structs, try/catch/finally with
// returns inside, filters, switches, ref returns, spans, pointers. It prints what it computes; the
// end-to-end run compares that output woven and unwoven, and checks the recorded call tree.
using System.Runtime.CompilerServices;
using System.Text;

namespace Edge;

public static class Program
{
    public static async Task<int> Main()
    {
        var output = new StringBuilder();
        void Say(string label, object? value) => output.Append(label).Append(": ").Append(value).Append('\n');

        Say("iterator", string.Join(",", Iterators.Evens(10)));
        Say("iterator with finally", string.Join(",", Iterators.Guarded(3)));
        Say("iterator stopped early", Iterators.Guarded(5).First());
        Say("async iterator", await Iterators.SumAsync(Iterators.CountAsync(4)));

        Say("generic", new Box<int>(20).Map(value => value + 1).Describe());
        Say("generic method", Generic.Largest(new[] { 3, 9, 4 }));
        Say("generic async", await Generic.EchoAsync("echo"));
        Say("struct", new Point(3, 4).Scale(2).Length2());
        Say("record", new Money(250, "EUR").Add(new Money(175, "EUR")));
        Say("interface default", ((IGreeter)new Greeter()).Greet("Ada"));
        Say("explicit interface", ((IComparable<Money>)new Money(1, "EUR")).CompareTo(new Money(2, "EUR")));
        Say("operator", (new Point(1, 2) + new Point(3, 4)).Length2());
        Say("static abstract", Generic.Sum<int>([1, 2, 3, 4]));

        Say("closure", Lambdas.Counter(5));
        Say("nested lambda", Lambdas.Nested(3));
        Say("local function", Lambdas.Factorial(6));
        Say("static local function", Lambdas.Twice(21));
        Say("lambda in field", Lambdas.Square(7));

        Say("return in try", Flow.ReturnInTry(4));
        Say("return in catch", Flow.ReturnInCatch("x"));
        Say("finally runs", Flow.FinallyOrder());
        Say("filter", Flow.Filter(3) + "/" + Flow.Filter(-3));
        Say("rethrow", Flow.Rethrow());
        Say("always throws", Flow.Catch(() => Flow.AlwaysThrows("boom")));
        Say("switch", string.Join(",", Enumerable.Range(0, 7).Select(Flow.Switch)));
        Say("switch expression", string.Join(",", new object?[] { 1, "two", 3.0, null, new Point(0, 0) }.Select(Flow.Describe)));
        Say("loops", Flow.Loops(30));
        Say("goto", Flow.Goto(5));
        Say("long method", Flow.Long(3));
        Say("using and lock", Flow.UsingAndLock());
        Say("recursion", Flow.Depth(2000));
        Say("out and ref", Flow.OutAndRef());
        Say("ref return", Memory.RefReturn());
        Say("span", Memory.SpanSum(8));
        Say("stackalloc span return", Memory.Fill(stackalloc int[4])[3]);
        Say("pointer", Memory.Pointer());
        Say("properties", Members.Exercise());
        Say("static constructor", Members.Created);
        Say("params and extension", Members.Join("a", "b", "c").Shout());

        Say("async", await Asyncs.AddAsync(2, 3));
        Say("value task", await Asyncs.ValueAsync(7));
        Say("await completes synchronously", await Asyncs.NoYieldAsync(5));
        Say("await in try/catch/finally", await Asyncs.TryCatchFinallyAsync());
        Say("async exception", await Asyncs.CatchAsync());
        Say("configure await", await Asyncs.ConfigureAwaitAsync());
        Say("task run", await Asyncs.RunAsync());
        Say("async void", await Asyncs.VoidAsync());
        Say("when all", string.Join(",", await Asyncs.FanOutAsync(4)));
        Say("parent after exception", Tree.AfterException());
        Say("parent after async exception", await Tree.AfterExceptionAsync());
        Say("stack trace line", Tree.ThrowLine());

        Console.Write(output.ToString());

        // The end-to-end run asks for a pause here, so that it can send a mark before the process ends.
        if (Environment.GetEnvironmentVariable("EDGE_WAIT") == "1")
        {
            Console.WriteLine("EDGE_DONE");
            Console.In.ReadLine();
        }
        return 0;
    }
}

public static class Iterators
{
    public static IEnumerable<int> Evens(int below)
    {
        for (int n = 0; n < below; n++)
        {
            if (n % 2 != 0) continue;
            yield return n;
        }
    }

    public static IEnumerable<string> Guarded(int count)
    {
        var log = new List<string>();
        try
        {
            for (int n = 0; n < count; n++)
            {
                if (n == 4) yield break;
                yield return "item" + n;
            }
        }
        finally
        {
            log.Add("disposed");
        }
        yield return "after:" + log.Count;
    }

    public static async IAsyncEnumerable<int> CountAsync(int count)
    {
        for (int n = 1; n <= count; n++)
        {
            await Task.Yield();
            yield return n;
        }
    }

    public static async Task<int> SumAsync(IAsyncEnumerable<int> numbers)
    {
        int sum = 0;
        await foreach (int n in numbers)
        {
            sum += n;
        }
        return sum;
    }
}

public sealed class Box<T>(T value)
{
    private readonly T _value = value;

    public Box<TResult> Map<TResult>(Func<T, TResult> map)
    {
        return new Box<TResult>(map(_value));
    }

    public string Describe() => $"Box<{typeof(T).Name}>({_value})";
}

public interface IAddable<TSelf>
    where TSelf : IAddable<TSelf>
{
    static abstract TSelf Zero { get; }
    static abstract TSelf operator +(TSelf left, TSelf right);
}

public static class Generic
{
    public static T Largest<T>(IEnumerable<T> items)
        where T : IComparable<T>
    {
        T? best = default;
        bool any = false;
        foreach (T item in items)
        {
            if (!any || item.CompareTo(best) > 0)
            {
                best = item;
                any = true;
            }
        }
        return best!;
    }

    public static async Task<T> EchoAsync<T>(T value)
    {
        await Task.Yield();
        return value;
    }

    public static T Sum<T>(ReadOnlySpan<T> values)
        where T : System.Numerics.INumber<T>
    {
        T sum = T.Zero;
        foreach (T value in values) sum += value;
        return sum;
    }
}

public readonly struct Point(int x, int y)
{
    public int X { get; } = x;
    public int Y { get; } = y;

    public Point Scale(int factor) => new(X * factor, Y * factor);

    public int Length2()
    {
        return X * X + Y * Y;
    }

    public static Point operator +(Point left, Point right)
    {
        return new Point(left.X + right.X, left.Y + right.Y);
    }
}

public sealed record Money(int Cents, string Currency) : IComparable<Money>
{
    public Money Add(Money other)
    {
        if (other.Currency != Currency) throw new InvalidOperationException("currencies differ");
        return this with { Cents = Cents + other.Cents };
    }

    int IComparable<Money>.CompareTo(Money? other)
    {
        return Cents.CompareTo(other?.Cents ?? 0);
    }
}

public interface IGreeter
{
    string Name => "greeter";

    string Greet(string who)
    {
        return $"{Name} greets {who}";
    }
}

public sealed class Greeter : IGreeter;

public static class Lambdas
{
    public static readonly Func<int, int> Square = n => n * n;

    public static int Counter(int times)
    {
        int count = 0;
        Action bump = () => count++;
        for (int n = 0; n < times; n++) bump();
        return count;
    }

    public static int Nested(int n)
    {
        Func<int, Func<int, int>> adder = a => b => a + b + n;
        return adder(1)(2);
    }

    public static int Factorial(int n)
    {
        return Go(n);

        int Go(int k)
        {
            return k <= 1 ? 1 : k * Go(k - 1);
        }
    }

    public static int Twice(int n)
    {
        return Double(n);

        static int Double(int k) => k * 2;
    }
}

public static class Flow
{
    public static int ReturnInTry(int n)
    {
        try
        {
            if (n > 3) return n * 2;
            return n;
        }
        finally
        {
            n = 0;
        }
    }

    public static string ReturnInCatch(string text)
    {
        try
        {
            return int.Parse(text).ToString();
        }
        catch (FormatException)
        {
            return "not a number";
        }
    }

    public static string FinallyOrder()
    {
        var order = new StringBuilder();
        try
        {
            try
            {
                order.Append('a');
                throw new InvalidOperationException();
            }
            finally
            {
                order.Append('b');
            }
        }
        catch (InvalidOperationException)
        {
            order.Append('c');
        }
        return order.ToString();
    }

    public static string Filter(int n)
    {
        try
        {
            if (n != 0) throw new ArgumentOutOfRangeException(nameof(n), n, null);
            return "zero";
        }
        catch (ArgumentOutOfRangeException error) when (error.ActualValue is int value && value > 0)
        {
            return "positive";
        }
        catch (ArgumentOutOfRangeException)
        {
            return "negative";
        }
    }

    public static string Rethrow()
    {
        try
        {
            try
            {
                throw new NotSupportedException("inner");
            }
            catch (NotSupportedException)
            {
                throw;
            }
        }
        catch (Exception error)
        {
            return error.Message;
        }
    }

    public static int AlwaysThrows(string message)
    {
        throw new InvalidOperationException(message);
    }

    public static string Catch(Func<int> action)
    {
        try
        {
            return action().ToString();
        }
        catch (Exception error)
        {
            return error.GetType().Name + ":" + error.Message;
        }
    }

    public static string Switch(int n)
    {
        switch (n)
        {
            case 0:
                return "zero";
            case 1:
            case 2:
                return "few";
            case 3:
                goto case 5;
            case 4:
                break;
            case 5:
                return "five-ish";
            default:
                return "many";
        }
        return "four";
    }

    public static string Describe(object? value) => value switch
    {
        int n when n > 0 => "positive int",
        int => "int",
        string { Length: > 2 } text => "string " + text,
        double => "double",
        null => "null",
        _ => value.GetType().Name,
    };

    public static int Loops(int n)
    {
        int total = 0;
        for (int i = 0; i < n; i++)
        {
            if (i % 3 == 0) continue;
            if (i > 25) break;
            int j = 0;
            while (j < 3)
            {
                j++;
                if (j == 2) continue;
                total += j;
            }
            do
            {
                total--;
            } while (total % 7 == 0);
        }
        return total;
    }

    public static int Goto(int n)
    {
        int total = 0;
    again:
        total += n;
        n--;
        if (n > 0) goto again;
        return total;
    }

    // Long enough that the loop's branches no longer fit in a short jump once every line is counted.
    public static int Long(int rounds)
    {
        int a = 1, b = 2, c = 3, d = 4;
        for (int round = 0; round < rounds; round++)
        {
            a += b;
            b += c;
            c += d;
            d += a;
            a ^= b;
            b ^= c;
            c ^= d;
            d ^= a;
            a += 1;
            b += 2;
            c += 3;
            d += 4;
            a -= d;
            b -= a;
            c -= b;
            d -= c;
            a = a % 1000;
            b = b % 1000;
            c = c % 1000;
            d = d % 1000;
            if (a == b) continue;
            a += b;
            b += c;
            c += d;
            d += a;
            a ^= b;
            b ^= c;
            c ^= d;
            d ^= a;
            a = a % 1000;
            b = b % 1000;
            c = c % 1000;
            d = d % 1000;
        }
        return a + b + c + d;
    }

    private static readonly object s_gate = new();

    public static string UsingAndLock()
    {
        using var writer = new StringWriter();
        lock (s_gate)
        {
            writer.Write("locked");
        }
        using (var reader = new StringReader("text"))
        {
            writer.Write(reader.ReadToEnd());
        }
        return writer.ToString();
    }

    public static int Depth(int n)
    {
        return n == 0 ? 0 : 1 + Depth(n - 1);
    }

    public static int OutAndRef()
    {
        int value = 1;
        Bump(ref value, out int doubled, in value);
        return value * 100 + doubled;
    }

    private static void Bump(ref int value, out int doubled, in int original)
    {
        doubled = original * 2;
        value += 4;
    }
}

public static class Memory
{
    private static readonly int[] s_numbers = [1, 2, 3];

    public static ref int Second()
    {
        return ref s_numbers[1];
    }

    public static int RefReturn()
    {
        ref int second = ref Second();
        second += 40;
        return s_numbers[1];
    }

    public static int SpanSum(int count)
    {
        Span<int> numbers = stackalloc int[count];
        for (int n = 0; n < numbers.Length; n++) numbers[n] = n;
        int sum = 0;
        foreach (int n in numbers) sum += n;
        return sum;
    }

    public static Span<int> Fill(Span<int> numbers)
    {
        for (int n = 0; n < numbers.Length; n++) numbers[n] = n * 3;
        return numbers;
    }

    public static unsafe int Pointer()
    {
        int value = 5;
        int* pointer = &value;
        *Advance(pointer, 0) += 2;
        fixed (int* first = s_numbers)
        {
            return value + *first;
        }
    }

    private static unsafe int* Advance(int* pointer, int by)
    {
        return pointer + by;
    }
}

public sealed class Members
{
    public static readonly string Created;

    static Members()
    {
        Created = "yes";
    }

    private int _celsius;
    private readonly List<string> _heard = [];
    private event Action<string>? Changed;

    public int Fahrenheit
    {
        get
        {
            return _celsius * 9 / 5 + 32;
        }
        set
        {
            _celsius = (value - 32) * 5 / 9;
            Changed?.Invoke("set " + _celsius);
        }
    }

    public string this[int index] => _heard[index];

    public static string Exercise()
    {
        var members = new Members();
        members.Changed += members.Hear;
        members.Fahrenheit = 212;
        return members.Fahrenheit + " " + members[0];
    }

    private void Hear(string what)
    {
        _heard.Add(what);
    }

    public static string Join(params string[] parts)
    {
        return string.Join("-", parts);
    }
}

public static class Extensions
{
    public static string Shout(this string text)
    {
        return text.ToUpperInvariant() + "!";
    }
}

public static class Asyncs
{
    public static async Task<int> AddAsync(int a, int b)
    {
        await Task.Delay(1);
        return a + b;
    }

    public static async ValueTask<int> ValueAsync(int n)
    {
        await Task.Yield();
        return n * 2;
    }

    public static async Task<int> NoYieldAsync(int n)
    {
        await Task.CompletedTask;
        return n + await Task.FromResult(1);
    }

    public static async Task<string> TryCatchFinallyAsync()
    {
        var order = new StringBuilder();
        try
        {
            order.Append('a');
            await Task.Yield();
            throw new InvalidOperationException();
        }
        catch (InvalidOperationException)
        {
            await Task.Yield();
            order.Append('b');
        }
        finally
        {
            await Task.Yield();
            order.Append('c');
        }
        return order.ToString();
    }

    public static async Task<string> CatchAsync()
    {
        try
        {
            await FailAsync();
            return "no error";
        }
        catch (InvalidOperationException error)
        {
            return error.Message;
        }
    }

    public static async Task FailAsync()
    {
        await Task.Yield();
        throw new InvalidOperationException("failed after a yield");
    }

    public static async Task<int> ConfigureAwaitAsync()
    {
        await Task.Delay(1).ConfigureAwait(false);
        return Leaf(1);
    }

    public static async Task<int> RunAsync()
    {
        return await Task.Run(() => Leaf(2));
    }

    public static Task<string> VoidAsync()
    {
        var done = new TaskCompletionSource<string>();
        Fire(done);
        return done.Task;
    }

    private static async void Fire(TaskCompletionSource<string> done)
    {
        await Task.Yield();
        done.SetResult("fired");
    }

    public static async Task<int[]> FanOutAsync(int branches)
    {
        return await Task.WhenAll(Enumerable.Range(1, branches).Select(BranchAsync));
    }

    public static async Task<int> BranchAsync(int n)
    {
        await Task.Delay(5 * (5 - n));
        int leaf = Leaf(n);
        await Task.Yield();
        return leaf + Leaf(n * 10);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static int Leaf(int n)
    {
        return n * 10;
    }
}

public static class Tree
{
    public static string AfterException()
    {
        try
        {
            Thrower();
        }
        catch (InvalidOperationException)
        {
        }
        return Witness("sync");
    }

    public static async Task<string> AfterExceptionAsync()
    {
        try
        {
            await Asyncs.FailAsync();
        }
        catch (InvalidOperationException)
        {
        }
        return Witness("async");
    }

    private static void Thrower()
    {
        Deeper();
    }

    /// <summary>The line the debug symbols give for a throw: the same number only if the woven PDB is right.</summary>
    public static string ThrowLine()
    {
        try
        {
            Thrower();
            return "no error";
        }
        catch (InvalidOperationException error)
        {
            var trace = new System.Diagnostics.StackTrace(error, true);
            return string.Join(",", trace.GetFrames().Select(frame => frame.GetMethod()?.Name + "@" + frame.GetFileLineNumber()));
        }
    }

    private static void Deeper()
    {
        throw new InvalidOperationException("deep");
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static string Witness(string label)
    {
        return "witness " + label;
    }
}
