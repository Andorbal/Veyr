using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Shop.Api.Data;

namespace Shop.Api.Services;

public sealed class InventoryService(ShopDb db, IOptions<ShopOptions> options)
{
    public async Task<Reservation> ReserveAsync(int productId, int quantity)
    {
        // The warehouse is "remote": this always gives the thread back, so whatever follows runs in a
        // continuation, usually on another thread.
        await Task.Yield();
        if (options.Value.WarehouseLatencyMs > 0)
        {
            await Task.Delay(options.Value.WarehouseLatencyMs);
        }

        var product = await db.Products.FirstOrDefaultAsync(candidate => candidate.Id == productId);
        if (product is null)
        {
            return new Reservation(ReserveOutcome.UnknownProduct, 0, 0);
        }
        if (!StockPolicy.CanReserve(product, quantity))
        {
            return new Reservation(ReserveOutcome.OutOfStock, product.PriceCents, product.Stock);
        }

        product.Stock -= quantity;
        await db.SaveChangesAsync();
        return new Reservation(ReserveOutcome.Reserved, product.PriceCents, product.Stock);
    }
}

public static class StockPolicy
{
    public static bool CanReserve(Product product, int quantity)
    {
        return quantity > 0 && product.Stock >= quantity;
    }
}
