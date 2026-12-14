namespace Shop.Pricing;

public static class PriceCalculator
{
    public static int Total(int unitPriceCents, int quantity)
    {
        return unitPriceCents * quantity;
    }
}
