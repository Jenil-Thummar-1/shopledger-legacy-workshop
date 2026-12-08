const test = require('node:test');
const assert = require('node:assert/strict');
const orders = require('../lib/orders');
const ledger = require('../lib/ledger');
const dates = require('../lib/dates');
const store = require('../lib/store');
const customerRouter = require('../routes/customers');
const orderRouter = require('../routes/orders');

function history() {
  return { orders: [
    { id: 11, date: '28/12/2023', customer: 'Test Retail' },
    { id: 12, date: '30/01/2024', customer: 'Test Retail', status: 'pending' },
    { id: 13, date: '15/03/2024', customer: 'Test Retail', status: 'pending' },
    { id: 14, date: '29/02/2024', customer: 'Test Wholesale', coupon: 'TEST' }
  ] };
}

function account() {
  return {
    customers: [{ id: 7, name: 'Test account', openingBalance: 50, totalBilled: 2382.01, totalSettled: 1200 }],
    settlements: [], nextSettlementId: 31, auditLog: []
  };
}

function ids(db, filters) {
  return orders.list(db, filters).map(order => order.id);
}

test('history keeps status, case-insensitive customer, coupon and ID searches', () => {
  const db = history();
  assert.deepEqual(ids(db, { status: 'completed', search: 'retail' }), [11]);
  assert.deepEqual(ids(db, { search: 'WHOLESALE' }), [14]);
  assert.deepEqual(ids(db, { search: ' TEST ', status: 'pending' }).sort(), [12, 13]);
  assert.deepEqual(ids(db, { search: '13' }), [13]);
  db.orders[3].coupon = 'Voucher';
  assert.deepEqual(ids(db, { search: 'voucher' }), [14]);
});

test('numeric payments retain settlement IDs and permit a customer credit balance', () => {
  const db = account();
  const result = ledger.recordSettlement(db, 7, 1250, 'cash', 'Test credit');
  assert.equal(result.ok, true);
  assert.equal(result.settlement.id, 31);
  assert.equal(result.settlement.amount, 1250);
  assert.equal(result.customer.balance, -17.99);
  assert.equal(db.nextSettlementId, 32);
  assert.deepEqual(db.settlements, [result.settlement]);
  assert.equal(ledger.listCustomers(db)[0].balance, -17.99);
});

test('history shows March before February, January and the previous December', () => {
  assert.deepEqual(ids(history()), [13, 14, 12, 11]);
});

test('January date-picker bounds select only January orders', () => {
  assert.deepEqual(ids(history(), { from: '2024-01-01', to: '2024-01-31' }), [12]);
});

test('a browser payment string increases settled funds and reduces balance due by the same amount', () => {
  const result = ledger.recordSettlement(account(), 7, '500');
  assert.equal(result.customer.totalSettled, 1700);
  assert.equal(result.customer.balance, 732.01);
});

test('one-sided and combined date filters include both boundaries across months and years', () => {
  const db = history();
  const original = structuredClone(db);
  assert.deepEqual(ids(db, { from: '2024-01-30' }), [13, 14, 12]);
  assert.deepEqual(ids(db, { to: '29/02/2024' }), [14, 12, 11]);
  assert.deepEqual(ids(db, { from: '2023-12-28', to: '30/01/2024' }), [12, 11]);
  assert.deepEqual(ids(db, { from: '2024-03-15', to: '2024-03-15', status: 'pending', search: 'retail' }), [13]);
  assert.deepEqual(db, original);
});

test('same-date orders use descending numeric order ID regardless of input format or insertion order', () => {
  const db = { orders: [
    { id: 100, date: '2024-03-15' }, { id: 2, date: '15/03/2024' }, { id: 10, date: '15/03/2024' }
  ] };
  assert.deepEqual(ids(db), [100, 10, 2]);
  db.orders.reverse();
  assert.deepEqual(ids(db), [100, 10, 2]);
});

test('invalid stored dates remain visible last and cannot enter a bounded date range', () => {
  const db = { orders: [
    { id: 1, date: '29/02/2000' }, { id: 2, date: '29/02/1900' },
    { id: 3, date: '31/04/2024' }, { id: 4 }, { id: 5, date: 'not a date' }
  ] };
  assert.deepEqual(ids(db), [1, 5, 4, 3, 2]);
  assert.deepEqual(ids(db, { to: '2099-12-31' }), [1]);
  assert.deepEqual(ids(db, { from: '1899-01-01' }), [1]);
  assert.equal(dates.getFiscalYear('2024-03-31'), 'FY23-24');
  assert.equal(dates.getFiscalYear('01/04/2024'), 'FY24-25');
});

test('invalid bounds and reversed ranges return an empty history list', () => {
  for (const filters of [
    { from: '00/01/2024' }, { to: '2024-02-30' }, { to: '2024-13-01' },
    { to: '2024-01-31extra' }, { to: ['2024-03-15'] }, { from: '2024-03-01', to: '2024-01-31' }
  ]) assert.deepEqual(ids(history(), filters), [], JSON.stringify(filters));
  assert.deepEqual(ids(history(), { from: '', to: '' }), [13, 14, 12, 11]);
});

function postSettlement(amount) {
  return post(customerRouter, '/customers/7/settle', { amount, mode: 'cash' });
}

function post(router, url, body) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); }
    };
    router.handle({ method: 'POST', url, body }, res, err => reject(err || new Error('Unhandled ' + url)));
  });
}

test('repeated browser and numeric payments persist numeric totals, entries and exact balances', async t => {
  let saved = account();
  const c = saved.customers[0];
  c.openingBalance = '50.00';
  c.totalBilled = '2382.01';
  c.totalSettled = '1200.00';
  t.mock.method(store, 'read', () => structuredClone(saved));
  const write = t.mock.method(store, 'write', db => { saved = structuredClone(db); });
  for (const [amount, settled, balance] of [['500', 1700, 732.01], [0.29, 1700.29, 731.72], ['.72', 1701.01, 731]]) {
    const result = await postSettlement(amount);
    assert.equal(result.status, 201);
    assert.equal(saved.customers[0].totalSettled, settled);
    assert.equal(saved.customers[0].balance, balance);
    assert.equal(result.body.settlement.amount, Number(amount));
    assert.equal(ledger.listCustomers(saved)[0].balance, balance);
  }
  assert.deepEqual(saved.settlements.map(s => s.id), [33, 32, 31]);
  assert.equal(write.mock.callCount(), 3);
  assert.equal(saved.auditLog.length, 3);
});

test('invalid or unrepresentable payments return 400 before any ledger mutation or storage write', async t => {
  let db;
  t.mock.method(store, 'read', () => db);
  const write = t.mock.method(store, 'write', () => {});
  for (const amount of [0, -1, '', ' ', 'abc', '2abc', NaN, Infinity, -Infinity, null, true, [2], {},
    '1e309', '0x10', Number.MAX_SAFE_INTEGER, '0.001', '1.00000000000000001', '90071992547409.93']) {
    db = account();
    const before = structuredClone(db);
    const result = await postSettlement(amount);
    assert.equal(result.status, 400, String(amount));
    assert.equal(typeof result.body.error, 'string');
    assert.deepEqual(db, before);
    assert.equal(write.mock.callCount(), 0);
  }
});

test('unsafe cumulative totals and malformed stored amounts leave the entire ledger intact', () => {
  for (const [field, value, amount] of [
    ['totalSettled', 90071992547409.90, '0.02'],
    ['totalSettled', 90071992547409.90, '0.01'],
    ['openingBalance', 'not money', 1], ['totalSettled', 'unknown', 1], ['totalSettled', 0.301, 1]
  ]) {
    const db = account();
    db.customers[0][field] = value;
    const before = structuredClone(db);
    assert.equal(ledger.recordSettlement(db, 7, amount).ok, false);
    assert.deepEqual(db, before);
  }
});

test('a cent-exact settlement works with a stored numeric total left by earlier floating-point addition', () => {
  const db = account();
  db.customers[0].totalSettled = 0.1 + 0.2;
  assert.equal(ledger.listCustomers(db)[0].balance, 2431.71);
  assert.equal(ledger.recordSettlement(db, 7, '7e-1').ok, true);
  assert.equal(db.customers[0].totalSettled, 1);
  assert.equal(db.customers[0].balance, 2431.01);
});

test('a Khata charge cannot replace a valid balance with an unrepresentable billed total', () => {
  const db = account();
  Object.assign(db.customers[0], { openingBalance: 0, totalBilled: 90071992547409.90, totalSettled: 90071992547400 });
  const before = structuredClone(db);
  assert.equal(ledger.chargeOrderToKhata(db, 7, 0.01).ok, false);
  assert.deepEqual(db, before);
});

test('a settlement, new Khata charge and its cancellation agree on the remaining balance', () => {
  const db = account();
  db.customers[0].openingBalance = '50.00';
  db.customers[0].totalBilled = '2382.01';
  assert.equal(ledger.recordSettlement(db, 7, '500').customer.balance, 732.01);
  assert.equal(ledger.chargeOrderToKhata(db, 7, 9.99).customer.balance, 742);
  db.orders = [{ id: 8, customerId: 7, paymentMode: 'khata', total: 9.99, items: [] }];
  assert.equal(orders.cancel(db, 8, 'Synthetic cancellation').ok, true);
  assert.equal(db.customers[0].totalSettled, 1700);
  assert.equal(db.customers[0].balance, 732.01);
  assert.equal(ledger.listCustomers(db)[0].balance, 732.01);
});

test('accumulated legacy settlement drift still permits the next exact payment', () => {
  const db = account();
  const customer = db.customers[0];
  customer.totalSettled = 0;
  for (let i = 0; i < 20; i++) customer.totalSettled += 10.10;
  assert.equal(customer.totalSettled, 201.99999999999994);
  assert.equal(ledger.listCustomers(db)[0].balance, 2230.01);
  assert.equal(ledger.recordSettlement(db, 7, '1.00').ok, true);
  assert.equal(customer.totalSettled, 203);
  assert.equal(customer.balance, 2229.01);
});

test('legacy drift tolerance rejects corrupt stored amounts and sub-paise new payments', () => {
  for (const [stored, payment] of [
    [202.00001, 1], ['201.99999999999994', 1], [1e-12, 1], [202, 201.99999999999994]
  ]) {
    const db = account();
    db.customers[0].totalSettled = stored;
    const before = structuredClone(db);
    assert.equal(ledger.recordSettlement(db, 7, payment).ok, false);
    assert.deepEqual(db, before);
  }
});

test('Khata cancellation rejects an unrepresentable reversal before mutation or persistence', { timeout: 5000 }, async t => {
  const db = account();
  Object.assign(db.customers[0], { openingBalance: 0, totalBilled: 0.02, totalSettled: 0 });
  db.products = [{ id: 2, stock: 3, reserved: 2 }];
  db.orders = [{
    id: 9, status: 'completed', customerId: 7, paymentMode: 'khata', total: 0.01,
    items: [{ id: 2, qty: 1 }]
  }];
  assert.equal(ledger.recordSettlement(db, 7, '90071992547409.72').ok, true);
  const before = structuredClone(db);
  t.mock.method(store, 'read', () => db);
  const write = t.mock.method(store, 'write', () => {});
  const result = await post(orderRouter, '/orders/9/cancel', {});
  assert.equal(result.status, 400);
  assert.equal(typeof result.body.error, 'string');
  assert.equal(write.mock.callCount(), 0);
  assert.deepEqual(db, before);
});
