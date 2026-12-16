using Microsoft.EntityFrameworkCore;

namespace Shop.Api.Data;

public sealed class ShopDb(DbContextOptions<ShopDb> options) : DbContext(options)
{
    public DbSet<Product> Products => Set<Product>();
    public DbSet<Order> Orders => Set<Order>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Order>().HasIndex(order => order.Reference).IsUnique();
    }
}

public static class Seed
{
    /// <summary>Every start begins from the same three products and no orders.</summary>
    public static async Task ResetAsync(IServiceProvider services)
    {
        using var scope = services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ShopDb>();
        await db.Database.EnsureDeletedAsync();
        await db.Database.EnsureCreatedAsync();
        db.Products.AddRange(
            new Product { Id = 1, Name = "Kettle", PriceCents = 2500, Stock = 10 },
            new Product { Id = 2, Name = "Teapot", PriceCents = 1800, Stock = 10 },
            new Product { Id = 3, Name = "Samovar", PriceCents = 9900, Stock = 0 });
        await db.SaveChangesAsync();
    }
}
