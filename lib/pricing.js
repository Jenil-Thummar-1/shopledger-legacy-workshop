var tax = require('./tax');
var coupons = require('./coupons');

function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

exports.round2 = round2;

function rupees(paise) {
  var amount = paise / 100;
  return Number.isSafeInteger(paise) && Math.round(amount * 100) === paise ? amount : null;
}

function subtotal(items, legacyRounding) {
  var s = 0;
  for (var i = 0; i < items.length; i++) {
    var gross = Number(items[i].price) * Number(items[i].qty);
    s += legacyRounding ? gross : Math.round(round2(gross) * 100);
  }
  return legacyRounding ? rupees(Math.round(round2(s) * 100)) : rupees(s);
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
  var subtotalPaise = BigInt(Math.round(sub * 100));
  var remaining = paise;
  var amounts = [];
  var remainders = gross.map(function (amount, i) {
    // Both amounts fit in safe paise, but their product need not.
    var numerator = BigInt(Math.round(amount * 100)) * BigInt(paise);
    amounts[i] = Number(numerator / subtotalPaise);
    remaining -= amounts[i];
    return { index: i, remainder: Number(numerator % subtotalPaise) };
  });
  remainders.sort(function (a, b) { return b.remainder - a.remainder || a.index - b.index; });
  for (var i = 0; i < remaining; i++) amounts[remainders[i].index]++;
  return amounts.map(rupees);
}

function numericField(value) {
  return Number.isFinite(value) || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()));
}

function computeTotals(items, code, order, legacyRounding) {
  var gross = items.map(function (it) {
    if (order && (!it || !numericField(it.price) || Number(it.price) < 0 ||
        !numericField(it.qty) || !Number.isSafeInteger(Number(it.qty)) || Number(it.qty) <= 0)) return null;
    var amount = round2(it.price * it.qty);
    return amount >= 0 ? rupees(Math.round(amount * 100)) : null;
  });
  var sub = gross.includes(null) || (order && !items.length) ? null : subtotal(items, legacyRounding);
  if (!Number.isFinite(sub)) sub = null;
  var rawDiscount = order && order.discount != null ? order.discount : exports.discount(sub, code);
  var disc = sub !== null && Number.isFinite(rawDiscount) && rawDiscount >= 0 && rawDiscount <= sub
    ? round2(rawDiscount) : null;
  var discounts = sub > 0 && disc > 0 && !legacyRounding ? allocateDiscount(gross, sub, disc) : null;
  var discountRatio = sub > 0 ? disc / sub : 0;

  var totalTax = disc === null ? null : 0;
  var lineBreakdowns = [];

  for (var i = 0; i < items.length; i++) {
    var it = items[i] || {};
    var lineGross = gross[i];
    var lineDiscount = disc === null ? null : (discounts ? discounts[i] : round2(lineGross * discountRatio));
    var lineTaxable = lineDiscount === null ? null : rupees(Math.round(lineGross * 100) - Math.round(lineDiscount * 100));
    var rate = order && (it.gstRate != null || it.gstRateUnit != null) ? tax.getRecordedRate(it) : tax.getRateForItem(it);
    var lineTax = lineTaxable === null || rate === null ? null : round2(lineTaxable * rate);

    totalTax = totalTax === null || lineTax === null ? null : totalTax + Math.round(lineTax * 100);
    lineBreakdowns.push({
      id: it.id,
      name: it.name,
      hsn: it.hsn || '',
      gstPercent: rate === null ? null : round2(rate * 100),
      gross: lineGross,
      discount: lineDiscount,
      taxable: lineTaxable,
      tax: lineTax,
      net: lineTax === null ? null : rupees(Math.round(lineTaxable * 100) + Math.round(lineTax * 100))
    });
  }

  var taxable = disc === null ? null : rupees(Math.round(sub * 100) - Math.round(disc * 100));
  totalTax = totalTax === null ? null : rupees(totalTax);
  var split = totalTax === null ? { cgst: null, sgst: null } : tax.splitCgstSgst(totalTax);

  return {
    subtotal: sub,
    discount: disc,
    taxable: taxable,
    tax: totalTax,
    cgst: split.cgst,
    sgst: split.sgst,
    total: totalTax === null || taxable === null ? null : rupees(Math.round(taxable * 100) + Math.round(totalTax * 100)),
    lines: lineBreakdowns
  };
}

exports.computeTotals = function (items, code) {
  return computeTotals(items, code);
};

exports.computeOrderTotals = function (order) {
  var items = Array.isArray(order.items) ? order.items : [];
  // Older checkouts rounded each discount independently and saved no rate snapshot.
  // Use that rounding only when it reproduces the recorded subtotal, GST and bill.
  if (Number.isFinite(order.total) && items.some(function (it) { return it && it.gstRate == null; })) {
    var legacy = computeTotals(items, order.coupon, order, true);
    if (legacy.subtotal === order.subtotal && legacy.tax === order.tax && legacy.total === order.total) {
      return legacy;
    }
  }
  return computeTotals(items, order.coupon, order);
};
