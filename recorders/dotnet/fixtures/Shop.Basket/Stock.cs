using System.Threading.Tasks;

namespace Shop.Basket
{
    public static class Stock
    {
        public static async Task<bool> InStockAsync(string sku)
        {
            await Task.Yield();
            return Count(sku) > 0;
        }

        public static int Count(string sku)
        {
            return sku == "kettle" ? 3 : 0;
        }
    }
}
