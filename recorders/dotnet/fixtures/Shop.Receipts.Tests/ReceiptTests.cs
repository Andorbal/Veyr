using NUnit.Framework;
using Shop.Basket;

namespace Shop.Receipts.Tests
{
    public class ReceiptTests
    {
        [Test]
        public void Prints_each_line_and_the_total()
        {
            var basket = new Shop.Basket.Basket();
            basket.Add("tea", 450, 2);
            string printed = Receipt.Print(basket, new Discounts());
            StringAssert.Contains("tea x2", printed);
            StringAssert.EndsWith("9.00", printed);
        }

        [Test]
        public void Prints_the_discount_on_a_large_order()
        {
            var basket = new Shop.Basket.Basket();
            basket.Add("kettle", 4000, 3);
            StringAssert.Contains("-12.00", Receipt.Print(basket, new Discounts()));
        }
    }
}
