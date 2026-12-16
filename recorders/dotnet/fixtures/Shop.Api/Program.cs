using Microsoft.EntityFrameworkCore;
using Shop.Api;
using Shop.Api.Data;
using Shop.Api.Services;

var builder = WebApplication.CreateBuilder(args);
builder.Services.Configure<ShopOptions>(builder.Configuration.GetSection("Shop"));
var dbPath = builder.Configuration["Shop:DbPath"] ?? "shop.db";
builder.Services.AddDbContext<ShopDb>(options => options.UseSqlite($"Data Source={dbPath}"));
builder.Services.AddScoped<CatalogService>();
builder.Services.AddScoped<InventoryService>();
builder.Services.AddScoped<OrderService>();

var app = builder.Build();
await Seed.ResetAsync(app.Services);

// A small page (wwwroot) so that a browser can drive the shop.
app.UseDefaultFiles();
app.UseStaticFiles();

app.MapGet("/products", async (CatalogService catalog) => Results.Ok(await catalog.ListAsync()));

app.MapPost("/orders", async (PlaceOrderRequest request, OrderService orders) =>
{
    var result = await orders.PlaceAsync(request);
    return result.Status switch
    {
        PlaceStatus.Placed => Results.Created($"/orders/{request.Reference}", result.Order),
        PlaceStatus.UnknownProduct => Results.NotFound(new { error = result.Error }),
        _ => Results.Conflict(new { error = result.Error }),
    };
});

app.MapGet("/orders/{reference}", async (string reference, OrderService orders) =>
{
    var order = await orders.FindAsync(reference);
    return order is null ? Results.NotFound(new { error = $"No order {reference}" }) : Results.Ok(order);
});

// Not part of the shop: a CPU-bound endpoint that makes about 1.6^n recorded calls, for measuring
// what recording costs per call.
app.MapGet("/bench/fib/{n:int}", (int n) => Results.Ok(new { n, value = Fibonacci.Of(n) }));

app.Run();
