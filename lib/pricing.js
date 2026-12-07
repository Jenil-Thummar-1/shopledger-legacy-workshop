var tax = require('./tax');
var coupons = require('./coupons');

function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

exports.round2 = round2;

function subtotal(items, legacyRounding) {
  var s = 0;
  for (var i = 0; i < items.length; i++) {
    var gross = Number(items[i].price) * Number(items[i].qty);
    s += legacyRounding ? gross : round2(gross);
  }
  return round2(s);
}

exports.subtotal = function (items) {
  return subtotal(items, false);
};

exports.discount = function (subtotal, code) {
  return coupons.calculateDiscount(subtotal, code);
};

// Assign whole paise proportionally, then give spare paise to the largest remainders.
function allocateDiscount(gross, sub, disc) {
  var paise = Math.round(disc * 100);
  var subtotalPaise = Math.round(sub * 100);
  var remaining = paise;
  var amounts = [];
  var remainders = gross.map(function (amount, i) {
    var share = Math.round(amount * 100) * paise / subtotalPaise;
    amounts[i] = Math.floor(share);
    remaining -= amounts[i];
    return { index: i, fraction: share - amounts[i] };
  });
  remainders.sort(function (a, b) { return b.fraction - a.fraction || a.index - b.index; });
  for (var i = 0; i < remaining; i++) amounts[remainders[i].index]++;
  return amounts.map(function (amount) { return amount / 100; });
}

function computeTotals(items, code, recordedDiscount, legacyRounding) {
  var sub = subtotal(items, legacyRounding);
  var disc = Number.isFinite(recordedDiscount) ? recordedDiscount : exports.discount(sub, code);
  var gross = items.map(function (it) { return round2(it.price * it.qty); });
  var discounts = sub > 0 && disc > 0 && !legacyRounding ? allocateDiscount(gross, sub, disc) : null;
  var discountRatio = sub > 0 ? disc / sub : 0;

  var totalTax = 0;
  var lineBreakdowns = [];

  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var lineGross = gross[i];
    var lineDiscount = discounts ? discounts[i] : round2(lineGross * discountRatio);
    var lineTaxable = round2(lineGross - lineDiscount);
    var rate = tax.getRateForItem(it);
    var lineTax = round2(lineTaxable * rate);

    totalTax = round2(totalTax + lineTax);
    lineBreakdowns.push({
      id: it.id,
      name: it.name,
      hsn: it.hsn || '',
      gstPercent: tax.getSlabPercent(it),
      gross: lineGross,
      discount: lineDiscount,
      taxable: lineTaxable,
      tax: lineTax,
      net: round2(lineTaxable + lineTax)
    });
  }

  var taxable = round2(sub - disc);
  var split = tax.splitCgstSgst(totalTax);

  return {
    subtotal: round2(sub),
    discount: round2(disc),
    taxable: taxable,
    tax: round2(totalTax),
    cgst: split.cgst,
    sgst: split.sgst,
    total: round2(taxable + totalTax),
    lines: lineBreakdowns
  };
}

exports.computeTotals = function (items, code) {
  return computeTotals(items, code);
};

exports.computeOrderTotals = function (order) {
  var items = order.items || [];
  // Older checkouts rounded each discount independently and saved no rate snapshot.
  // Use that rounding only when it reproduces the recorded subtotal, GST and bill.
  if (Number.isFinite(order.total) && items.some(function (it) { return it.gstRate == null; })) {
    var legacy = computeTotals(items, order.coupon, order.discount, true);
    if (legacy.subtotal === order.subtotal && legacy.tax === order.tax && legacy.total === order.total) {
      return legacy;
    }
  }
  return computeTotals(items, order.coupon, order.discount);
};
