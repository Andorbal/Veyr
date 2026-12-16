namespace Shop.Basket
{
    public sealed class Discounts
    {
        public int For(int subtotalCents)
        {
            if (subtotalCents >= 10000) return Percent(subtotalCents, 10);
            return 0;
        }

        private static int Percent(int cents, int percent)
        {
            return cents * percent / 100;
        }
    }
}
