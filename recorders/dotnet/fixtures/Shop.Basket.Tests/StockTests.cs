using System.Threading.Tasks;
using NUnit.Framework;

namespace Shop.Basket.Tests
{
    public class StockTests
    {
        [Test]
        public async Task A_kettle_is_in_stock()
        {
            Assert.That(await Stock.InStockAsync("kettle"), Is.True);
        }

        [Test]
        public void Fails_on_purpose()
        {
            // The fixture's one failing test: the recording must show it failed, and why.
            Assert.That(Stock.Count("teapot"), Is.EqualTo(1), "there is no teapot");
        }
    }
}
