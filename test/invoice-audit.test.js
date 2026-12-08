const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const config = require('../config');
const pricing = require('../lib/pricing');
const invoice = require('../lib/invoice');
const reports = require('../lib/reports');
const store = require('../lib/store');
const orderRouter = require('../routes/orders');
const previewRouter = require('../routes/reports');

function sale() {
  return {
    id: 81, items: [{ id: 1, name: 'Test item', price: 100, qty: 1, hsn: '1006', gstRate: 0.05 }],
    subtotal: 100, discount: 0, tax: 5, total: 105
  };
}

function audit(order) {
  return reports.getGstReconciliation({ orders: [order] }).rows[0];
}

function notice(order) {
  return invoice.render(order).match(/<div class="warn-box">([\s\S]*?)<\/div>/)?.[1] || '';
}

test('offsetting HSN changes cannot verify historical lines even when all recorded totals agree', t => {
  const order = sale();
  delete order.items[0].gstRate;
  order.items.push({ ...order.items[0], id: 2, hsn: '0405' });
  Object.assign(order, { subtotal: 200, tax: 17, total: 217 });
  const slabs = config.tax.hsnSlabs;
  const original = [slabs['1006'], slabs['0405']];
  t.after(() => { [slabs['1006'], slabs['0405']] = original; });
  [slabs['1006'], slabs['0405']] = original.slice().reverse();
  assert.equal(invoice.computeInvoiceFigures(order).total, 217);
  assert.equal(audit(order).status, 'unverified');
  assert.match(notice(order), /GST rate/i);
  assert.equal(audit(sale()).status, 'matched');
});

test('missing pricing fields, totals or items cannot verify an invoice or display non-finite amounts', () => {
  for (const field of ['subtotal', 'discount', 'tax', 'total']) {
    const order = sale();
    delete order[field];
    assert.equal(audit(order).status, 'unverified', field);
    assert.ok(notice(order));
  }
  for (const items of [[], [null], [{ price: null, qty: 1, gstRate: 0 }], [{ price: 100, gstRate: 0 }]]) {
    const order = { ...sale(), items, subtotal: 0, discount: 0, tax: 0, total: 0 };
    assert.equal(audit(order).status, 'unverified');
    assert.ok(notice(order));
    assert.doesNotMatch(invoice.render(order), /NaN|Infinity/);
  }
});

test('legacy line rounding that disagrees with the header is visible on the invoice and audit', () => {
  const order = {
    items: [1, 2].map(id => ({ id, hsn: '1006', price: 1.045, qty: 1 })),
    subtotal: 2.09, discount: 0, tax: 0.10, total: 2.19
  };
  assert.equal(invoice.computeInvoiceFigures(order).total, 2.19);
  assert.match(notice(order), /line.*round|round.*line/i);
  assert.equal(audit(order).status, 'unverified');
});

test('the printed warning identifies GST-only and subtotal-only differences', () => {
  for (const [field, value, label] of [['tax', 4, /GST/i], ['subtotal', 99, /subtotal/i]]) {
    const order = { ...sale(), [field]: value };
    assert.equal(audit(order).delta, 0);
    assert.match(notice(order), label);
    assert.equal(audit(order).status, 'mismatch');
  }
  assert.equal(notice(sale()), '');
});

test('a recorded 1.005 discount uses the same rounded paise in every line and header', () => {
  const order = { ...sale(), discount: 1.005, tax: 4.95, total: 103.94 };
  const totals = pricing.computeOrderTotals(order);
  assert.deepEqual([totals.discount, totals.lines[0].discount, totals.taxable, totals.total],
    [1.01, 1.01, 98.99, 103.94]);
  assert.equal(audit(order).status, 'matched');
});

test('invalid recorded discounts cannot generate invented discounts or negative invoice amounts', () => {
  for (const discount of [-1, 100.01, Infinity, NaN, 'bad']) {
    const order = { ...sale(), discount, coupon: 'WELCOME' };
    const totals = pricing.computeOrderTotals(order);
    for (const field of ['discount', 'taxable', 'tax', 'total']) assert.equal(totals[field], null, field);
    assert.equal(totals.lines[0].taxable, null);
    assert.match(notice(order), /discount/i);
    assert.notEqual(audit(order).status, 'matched');
  }
});

test('large discounts allocate exactly within the supported paise range', () => {
  const order = { items: [45000000000000.89, 39999999999999.11].map(price =>
    ({ price, qty: 1, gstRate: 0.05 })), discount: 85000000000000 };
  const totals = pricing.computeOrderTotals(order);
  assert.deepEqual(totals.lines.map(line => line.taxable), [0, 0]);
  assert.equal(totals.total, 0);
  order.items = [{ price: 1e155, qty: 1, gstRate: 0.05 }];
  order.discount = 1e155;
  assert.equal(pricing.computeOrderTotals(order).total, null);
  assert.ok(notice(order));
});

test('historical ambiguous and invalid explicit rates are unknown, including when a matching HSN exists', () => {
  for (const rate of [1, Infinity, -Infinity, NaN, -5, 101]) {
    const order = sale();
    order.items[0].gstRate = rate;
    const figures = invoice.computeInvoiceFigures(order);
    assert.equal(figures.rows[0].gstPercent, null, String(rate));
    assert.equal(figures.rows[0].lineTax, null);
    assert.equal(figures.tax, null);
    assert.equal(audit(order).status, 'unverified');
    assert.match(notice(order), /GST rate/i);
    assert.doesNotMatch(invoice.render(order), /Infinity|NaN|100%<\/td>/);
  }
});

function post(router, url, body) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data }); } };
    router.handle({ method: 'POST', url, body }, res, err => reject(err || Error('Unhandled ' + url)));
  });
}

test('preview and checkout reject totals outside the supported paise range before writing', async t => {
  const db = { products: [{ ...sale().items[0], price: 1e155, stock: 2 }], nextOrderId: 1, orders: [] };
  t.mock.method(store, 'read', () => structuredClone(db));
  const write = t.mock.method(store, 'write', () => {});
  const body = { items: [{ id: 1, qty: 1 }], coupon: 'WELCOME' };
  for (const [router, url] of [[previewRouter, '/pricing/preview'], [orderRouter, '/orders']]) {
    const response = await post(router, url, body);
    assert.equal(response.status, 400);
    assert.equal(typeof response.data.error, 'string');
  }
  assert.equal(write.mock.callCount(), 0);
});

test('live rate 1 keeps its decimal meaning and new orders reprint it unambiguously', async t => {
  let db = { orders: [], nextOrderId: 81, products: [{ ...sale().items[0], stock: 5, gstRate: 1 }] };
  t.mock.method(store, 'read', () => structuredClone(db));
  t.mock.method(store, 'write', updated => { db = structuredClone(updated); });
  const body = { items: [{ id: 1, qty: 1 }] };
  const preview = await post(previewRouter, '/pricing/preview', body);
  const checkout = await post(orderRouter, '/orders', body);
  assert.equal(preview.data.totals.tax, 100);
  assert.equal(checkout.status, 201);
  assert.equal(invoice.computeInvoiceFigures(db.orders[0]).tax, 100);
  assert.equal(audit(db.orders[0]).status, 'matched');
  db.products[0].gstRate = Infinity;
  const fallback = await post(previewRouter, '/pricing/preview', body);
  assert.equal(fallback.data.totals.tax, 5);
});

test('a discount without a coupon code prints a plain label', () => {
  for (const coupon of [undefined, '', '  ']) {
    const html = invoice.render({ ...sale(), coupon, discount: 10, tax: 4.5, total: 94.5 });
    assert.match(html, /Discount<\/td>/);
    assert.doesNotMatch(html, /Discount\s*\(\s*\)/);
  }
  assert.match(invoice.render({ ...sale(), discount: 10, coupon: 'TEST' }), /Discount \(TEST\)/);
});

test('the audit table and dashboard flag unverifiable orders when the monetary delta is zero', () => {
  const order = sale();
  delete order.items[0].gstRate;
  const db = { orders: [order] };
  const report = reports.getGstReconciliation(db);
  const summary = reports.getDashboardSummary(db);
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {});
    return elements.get(id);
  }
  const page = { document: { getElementById: element, querySelector: element, querySelectorAll: () => [] },
    XMLHttpRequest: class { open() {} send() {} } };
  page.window = page;
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/js/app.js'), 'utf8'), page);
  page.get = (url, cb) => cb(url.endsWith('dashboard') ? { summary } : report);
  page.loadGstReconciliation();
  page.loadDashboardSummary();
  assert.match(element('#recon-table tbody').innerHTML, /unverified/i);
  for (const id of ['recon-summary-pill', 'recon-alert-text']) {
    assert.match(element(id).textContent, /unverified/i);
    assert.doesNotMatch(element(id).textContent, /balanced/i);
  }
});
