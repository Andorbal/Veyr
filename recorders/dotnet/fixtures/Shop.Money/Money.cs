namespace Shop.Money
{
    public static class Money
    {
        public static string Format(int cents)
        {
            int whole = System.Math.Abs(cents);
            return (cents < 0 ? "-" : "") + (whole / 100) + "." + (whole % 100).ToString("00");
        }
    }
}
