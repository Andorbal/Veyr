using Microsoft.EntityFrameworkCore;
using Shop.Api.Data;
using Shop.Pricing;

namespace Shop.Api.Services;

public sealed class OrderService(ShopDb db, InventoryService inventory)
{
    public async Task<PlaceResult> PlaceAsync(PlaceOrderRequest request)
    {
        var reservation = await inventory.ReserveAsync(request.ProductId, request.Quantity);
        if (reservation.Outcome == ReserveOutcome.UnknownProduct)
        {
            return PlaceResult.Failed(PlaceStatus.UnknownProduct, $"Product {request.ProductId} does not exist");
        }
        if (reservation.Outcome == ReserveOutcome.OutOfStock)
        {
            var message = $"Only {reservation.Available} of product {request.ProductId} in stock";
            return PlaceResult.Failed(PlaceStatus.OutOfStock, message);
        }

        var order = new Order
        {
            Reference = request.Reference,
            ProductId = request.ProductId,
            Quantity = request.Quantity,
            TotalCents = PriceCalculator.Total(reservation.UnitPriceCents, request.Quantity),
        };
        db.Orders.Add(order);
        await db.SaveChangesAsync();
        return PlaceResult.Placed(order);
    }

    public async Task<OrderView?> FindAsync(string reference)
    {
        var order = await db.Orders.AsNoTracking().FirstOrDefaultAsync(candidate => candidate.Reference == reference);
        return order is null ? null : new OrderView(order.Reference, order.ProductId, order.Quantity, order.TotalCents);
    }
}
