namespace Shop.Api;

public sealed class ShopOptions
{
    /// <summary>How long the (pretend) warehouse takes to answer a reservation.</summary>
    public int WarehouseLatencyMs { get; set; }
}

public sealed class Product
{
    public int Id { get; set; }
    public string Name { get; set; } = "";
    public int PriceCents { get; set; }
    public int Stock { get; set; }
}

public sealed class Order
{
    public int Id { get; set; }
    public string Reference { get; set; } = "";
    public int ProductId { get; set; }
    public int Quantity { get; set; }
    public int TotalCents { get; set; }
}

public sealed record PlaceOrderRequest(string Reference, int ProductId, int Quantity);

public sealed record OrderView(string Reference, int ProductId, int Quantity, int TotalCents);

public enum PlaceStatus
{
    Placed,
    UnknownProduct,
    OutOfStock,
}

public sealed record PlaceResult(PlaceStatus Status, OrderView? Order, string? Error)
{
    public static PlaceResult Placed(Order order)
    {
        return new PlaceResult(PlaceStatus.Placed, new OrderView(order.Reference, order.ProductId, order.Quantity, order.TotalCents), null);
    }

    public static PlaceResult Failed(PlaceStatus status, string error)
    {
        return new PlaceResult(status, null, error);
    }
}

public enum ReserveOutcome
{
    Reserved,
    UnknownProduct,
    OutOfStock,
}

public sealed record Reservation(ReserveOutcome Outcome, int UnitPriceCents, int Available);

public static class Fibonacci
{
    public static long Of(int n)
    {
        return n < 2 ? n : Of(n - 1) + Of(n - 2);
    }
}
