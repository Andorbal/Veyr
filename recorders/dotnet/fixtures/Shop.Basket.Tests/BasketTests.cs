using System;
using NUnit.Framework;

// The step source must still see one test at a time: the weaver removes this for the recording.
[assembly: Parallelizable(ParallelScope.Fixtures)]

namespace Shop.Basket.Tests
{
    public class BasketTests
    {
        private Basket _basket;

        [SetUp]
        public void StartWithTea()
        {
            _basket = new Basket();
            _basket.Add("tea", 250, 2);
        }

        [Test]
        public void Subtotal_adds_every_line()
        {
            _basket.Add("kettle", 3000, 1);
            Assert.That(_basket.Subtotal(), Is.EqualTo(3500));
        }

        [TestCase(2, 500)]
        [TestCase(40, 9000)]
        public void Total_takes_off_ten_percent_from_100(int mugs, int expected)
        {
            _basket = new Basket();
            _basket.Add("mug", 250, mugs);
            Assert.That(_basket.Total(new Discounts()), Is.EqualTo(expected));
        }

        [Test]
        public void Rejects_a_quantity_of_zero()
        {
            Assert.Throws<ArgumentOutOfRangeException>(() => _basket.Add("tea", 250, 0));
        }
    }
}
