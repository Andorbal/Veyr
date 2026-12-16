using Microsoft.EntityFrameworkCore;
using Shop.Api.Data;

namespace Shop.Api.Services;

public sealed class CatalogService(ShopDb db)
{
    public async Task<List<Product>> ListAsync()
    {
        return await db.Products.AsNoTracking().OrderBy(product => product.Id).ToListAsync();
    }
}
