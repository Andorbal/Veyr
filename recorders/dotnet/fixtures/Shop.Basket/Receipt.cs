using System.Text;

namespace Shop.Basket
{
    public static class Receipt
    {
        public static string Print(Basket basket, Discounts discounts)
        {
            var text = new StringBuilder();
            foreach (Line line in basket.Lines()) text.AppendLine(Row(line.Sku + " x" + line.Quantity, line.UnitCents * line.Quantity));
            int subtotal = basket.Subtotal();
            int off = discounts.For(subtotal);
            if (off > 0) text.AppendLine(Row("discount", -off));
            text.Append(Row("total", subtotal - off));
            return text.ToString();
        }

        private static string Row(string label, int cents)
        {
            return label.PadRight(16) + Money(cents).PadLeft(10);
        }

        private static string Money(int cents)
        {
            return (cents < 0 ? "-" : "") + (System.Math.Abs(cents) / 100) + "." + (System.Math.Abs(cents) % 100).ToString("00");
        }
    }
}
