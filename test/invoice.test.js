const test = require('node:test');
const assert = require('node:assert/strict');
const pricing = require('../lib/pricing');
const tax = require('../lib/tax');
const invoice = require('../lib/invoice');
const reports = require('../lib/reports');
const config = require('../config');
const store = require('../lib/store');
const orderRouter = require('../routes/orders');
const reportRouter = require('../routes/reports');

function item(hsn, price, qty = 1) {
  return { id: 71, name: 'Synthetic item', sku: 'TEST', hsn, price, qty };
}

test('checkout apportions a flat discount before calculating mixed-rate GST', () => {
  const totals = pricing.computeTotals([item('1006', 200), item('0405', 100)], 'FLAT50');
  assert.deepEqual(totals.lines.map(l => [l.gstPercent, l.discount, l.taxable, l.tax]), [
    [5, 33.33, 166.67, 8.33], [12, 16.67, 83.33, 10]
  ]);
  assert.deepEqual([totals.taxable, totals.tax, totals.cgst, totals.sgst, totals.total],
    [250, 18.33, 9.17, 9.16, 268.33]);
});

test('a full-rate sale without a coupon prints its original gross and reconciles', () => {
  const order = { id: 731, items: [item('2106', 25, 2)], subtotal: 50, discount: 0, tax: 9, total: 59 };
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.subtotal, figures.discount, figures.tax, figures.total], [50, 0, 9, 59]);
  assert.deepEqual(figures.rows[0], {
    name: 'Synthetic item', sku: 'TEST', hsn: '2106', qty: 2, price: 25, gstPercent: 18, line: 50, lineTax: 9
  });
  assert.match(invoice.render(order), /Invoice Total<\/td><td class="r">₹59\.00/);
  const report = reports.getGstReconciliation({ orders: [order, { ...order, status: 'cancelled' }] });
  assert.equal(report.totalChecked, 1);
  assert.equal(report.mismatchCount, 0);
});

test('the invoice applies the percentage discount before calculating 5% GST', () => {
  const order = { items: [item('1006', 510, 2)], coupon: 'SAVE10' };
  const { discount, tax, total } = invoice.computeInvoiceFigures(order);
  assert.deepEqual([discount, tax, total], [102, 45.90, 963.90]);
});

test('invoice caps SAVE10 on gross and taxes the discounted amount at the HSN rate', () => {
  const items = [item('1508', 1000, 2)];
  const figures = invoice.computeInvoiceFigures({ items, coupon: 'SAVE10' });
  assert.deepEqual([figures.discount, figures.rows[0].lineTax, figures.total], [150, 92.5, 1942.5]);
});

test('invoice uses checkout coupon eligibility when a legacy order omits its discount', () => {
  for (const [coupon, price] of [['SAVE10', 100], ['DIWALI20', 2000]]) {
    const figures = invoice.computeInvoiceFigures({ items: [item('2106', price)], coupon });
    assert.deepEqual([figures.discount, figures.tax, figures.total], [0, price * 0.18, price * 1.18]);
  }
});

test('invoice honours explicit zero, decimal and percentage rates, then HSN and default rates', () => {
  const items = [
    { ...item('2106', 100), gstRate: 0 }, { ...item('2106', 100), gstRate: 0.12 },
    { ...item('2106', 100), gstRate: 5 }, item('0405', 100), item('unmapped', 100)
  ];
  const figures = invoice.computeInvoiceFigures({ items });
  assert.deepEqual(figures.rows.map(r => [r.gstPercent, r.lineTax]),
    [[0, 0], [12, 12], [5, 5], [12, 12], [18, 18]]);
  assert.equal(figures.total, 547);
});

test('legacy invoice uses the billed discount even when the coupon is retired', () => {
  const order = { items: [item('1006', 200), item('0405', 100)], coupon: 'RETIRED', discount: 50 };
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures.rows.map(r => r.lineTax), [8.33, 10]);
  assert.deepEqual([figures.discount, figures.cgst, figures.sgst, figures.total], [50, 9.17, 9.16, 268.33]);
  assert.match(invoice.render({ ...order, total: 268.33 }), /Invoice Total<\/td><td class="r">₹268\.33/);
});

test('allocated discount, taxable amounts and line nets reconcile to the paise', () => {
  for (const price of [0.10, 0.09]) {
    const items = [item('1006', price), item('0405', price), item('2106', price), item('2106', 0)];
    const totals = pricing.computeTotals(items, 'WELCOME');
    const sum = field => totals.lines.reduce((s, l) => s + Math.round(l[field] * 100), 0);
    assert.equal(sum('discount'), Math.round(totals.discount * 100));
    assert.equal(sum('taxable'), Math.round(totals.taxable * 100));
    assert.equal(sum('net'), Math.round(totals.total * 100));
    assert.equal(totals.lines[3].discount, 0);
    const figures = invoice.computeInvoiceFigures({ items, coupon: 'WELCOME' });
    assert.deepEqual(figures.rows.map(r => r.lineTax), totals.lines.map(l => l.tax));
    assert.equal(figures.total, totals.total);
  }
});

test('fractional-paise unit prices produce a subtotal equal to the printed line grosses', () => {
  const items = [item('1006', 1.045), item('1006', 1.045)];
  const totals = pricing.computeTotals(items, '');
  assert.equal(pricing.subtotal(items), 2.10);
  assert.deepEqual(totals.lines.map(l => l.gross), [1.05, 1.05]);
  const figures = invoice.computeInvoiceFigures({ items });
  assert.deepEqual([totals.total, figures.subtotal, figures.tax, figures.total], [2.20, 2.10, 0.10, 2.20]);
  assert.ok(invoice.render({ items, total: 2.20 }).includes('<td class="r">₹1.045</td>'),
    'the unit rate retains the precision used to calculate the line gross');
});

test('a historical receipt keeps the per-line GST and total billed under the old rounding rule', () => {
  const order = {
    items: ['0405', '1006', '2106'].map(hsn => item(hsn, 0.05)), coupon: 'WELCOME',
    subtotal: 0.15, discount: 0.01, tax: 0.02, total: 0.16
  };
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures.rows.map(r => r.lineTax), [0.01, 0, 0.01]);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [0.01, 0.02, 0.16]);
});

test('reconciliation balances mixed-rate invoices and still flags genuine ledger differences', () => {
  const order = { items: [item('1006', 100), item('0405', 100)], subtotal: 200, discount: 0, tax: 17, total: 217 };
  const result = reports.getGstReconciliation({ orders: [
    order, { ...order, tax: 17.01 }, { ...order, total: 216 }, { ...order, status: 'cancelled' }
  ] });
  assert.deepEqual(result.rows.map(r => r.matched), [true, false, false]);
  assert.deepEqual([result.totalChecked, result.mismatchCount, result.totalDelta], [3, 2, 1]);
});

test('product, checkout and invoice display the fractional GST rate actually applied', () => {
  const line = { ...item('0405', 100), gstRate: 2.5 };
  const totals = pricing.computeTotals([line], '');
  const printed = invoice.computeInvoiceFigures({ items: [line] });
  assert.deepEqual([tax.getSlabPercent(line), totals.lines[0].gstPercent, printed.rows[0].gstPercent],
    [2.5, 2.5, 2.5]);
  assert.equal(printed.tax, 2.5);
});

test('reconciliation flags an incorrect recorded subtotal even when GST and total agree', () => {
  const order = { items: [item('1006', 100)], subtotal: 99, discount: 0, tax: 5, total: 105 };
  const report = reports.getGstReconciliation({ orders: [order] });
  assert.equal(report.rows[0].matched, false);
  assert.equal(report.mismatchCount, 1);
  assert.equal(report.totalDelta, 0);
});

function post(router, url, body) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data }); }
    };
    router.handle({ method: 'POST', url, body }, res, err => reject(err || Error('Unhandled ' + url)));
  });
}

test('preview, checkout and later reprints retain the rate and discount applied at sale', { timeout: 5000 }, async t => {
  let db = {
    products: [
      { ...item('2106', 300), id: 81, stock: 5, gstRate: 0 },
      { ...item('0405', 300), id: 82, stock: 5 }
    ],
    orders: [], nextOrderId: 731
  };
  t.mock.method(store, 'read', () => structuredClone(db));
  t.mock.method(store, 'write', data => { db = structuredClone(data); });
  const body = { items: [{ id: 81, qty: 1 }, { id: 82, qty: 1 }], coupon: 'SAVE10' };
  const preview = await post(reportRouter, '/pricing/preview', body);
  const placed = await post(orderRouter, '/orders', body);
  assert.equal(preview.status, 200);
  assert.equal(placed.status, 201);
  for (const result of [preview.data.totals, placed.data, db.orders[0]]) {
    assert.deepEqual([result.discount, result.tax, result.total], [60, 32.4, 572.4]);
  }

  const oldRate = config.tax.hsnSlabs['0405'];
  t.after(() => { config.tax.hsnSlabs['0405'] = oldRate; });
  config.tax.hsnSlabs['0405'] = 18;
  const printed = invoice.computeInvoiceFigures(db.orders[0]);
  assert.deepEqual(printed.rows.map(r => r.gstPercent), [0, 12]);
  assert.deepEqual([printed.discount, printed.tax, printed.total], [60, 32.4, 572.4]);
});
