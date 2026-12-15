using System;
using System.Collections.Generic;
using System.Linq;

namespace Shop.Basket
{
    public sealed class Line
    {
        public string Sku;
        public int UnitCents;
        public int Quantity;
    }

    public sealed class Basket
    {
        private readonly List<Line> _lines = new List<Line>();

        public void Add(string sku, int unitCents, int quantity)
        {
            if (quantity <= 0) throw new ArgumentOutOfRangeException(nameof(quantity), "quantity must be positive");
            _lines.Add(new Line { Sku = sku, UnitCents = unitCents, Quantity = quantity });
        }

        public IReadOnlyList<Line> Lines()
        {
            return _lines;
        }

        public int Subtotal()
        {
            return _lines.Sum(line => line.UnitCents * line.Quantity);
        }

        public int Total(Discounts discounts)
        {
            int subtotal = Subtotal();
            return subtotal - discounts.For(subtotal);
        }
    }
}
