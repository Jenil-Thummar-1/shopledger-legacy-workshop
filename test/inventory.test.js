const test = require('node:test');
const assert = require('node:assert/strict');
const inventory = require('../lib/inventory');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const store = require('../lib/store');
const orderRouter = require('../routes/orders');
const reportsRouter = require('../routes/reports');
const routeOptions = { timeout: 5000 };

function product(stock, reserved = 0) {
  return { id: 1, name: 'Test item', price: 10, stock, reserved };
}

// A completed sale of 3 units from 10 on hand, with 2 held for other orders.
function completedSale() {
  return {
    products: [product(7, 2)],
    orders: [{
      id: 101, status: 'completed', paymentMode: 'cash',
      items: [{ id: 1, name: 'Test item', price: 10, qty: 3 }]
    }]
  };
}

function mockOrderStore(t, initialDb) {
  let persisted = structuredClone(initialDb);
  const read = t.mock.method(store, 'read', () => structuredClone(persisted));
  const write = t.mock.method(store, 'write', (updated) => {
    persisted = structuredClone(updated);
  });
  return { read, write };
}

function postOrderRoute(url, body) {
  return postRoute(orderRouter, url, body);
}

function postRoute(router, url, body) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, body: data }); }
    };
    const req = { method: 'POST', url, body };
    router.handle(req, res, (error) => reject(error || new Error('Route did not respond: ' + url)));
  });
}

test('stock check accepts a quantity below sellable stock and leaves inventory intact', () => {
  const item = product(10, 2);
  assert.equal(inventory.getSellableStock(item), 8);
  assert.equal(inventory.check([item], [{ id: 1, qty: 7 }]).ok, true);
  assert.equal(item.stock, 10);
  assert.equal(item.reserved, 2);
});

test('stock check rejects a quantity above sellable stock even when it fits physical stock', () => {
  const item = product(10, 2);
  assert.equal(inventory.check([item], [{ id: 1, qty: 9 }]).ok, false);
});

test('fully reserved stock has zero sellable units and cannot fill a one-unit order', () => {
  const item = product(3, 3);
  assert.equal(inventory.getSellableStock(item), 0);
  assert.equal(inventory.check([item], [{ id: 1, qty: 1 }]).ok, false);
});

test('stock check accepts the last physical unit with no reservations', () => {
  const item = product(1);
  assert.equal(inventory.getSellableStock(item), 1);
  assert.equal(inventory.check([item], [{ id: 1, qty: 1 }]).ok, true);
});

test('stock check accepts the last sellable unit when other units are reserved', () => {
  const item = product(4, 3);
  assert.equal(inventory.getSellableStock(item), 1);
  assert.equal(inventory.check([item], [{ id: 1, qty: 1 }]).ok, true);
});

test('stock check rejects duplicate product lines that together exceed sellable stock', () => {
  const item = product(10, 2);
  const lines = [{ id: 1, qty: 5 }, { id: 1, qty: 4 }];
  assert.equal(inventory.getSellableStock(item), 8);
  assert.equal(inventory.check([item], lines).ok, false);
});

test('placing an order saves the physical stock deduction and preserves reservations', routeOptions, async (t) => {
  const db = { products: [product(10, 2)], orders: [], nextOrderId: 101 };
  const memory = mockOrderStore(t, db);
  const response = await postOrderRoute('/orders', { items: [{ id: 1, qty: 3 }] });
  const saved = memory.read();

  assert.equal(response.status, 201);
  assert.deepEqual(saved.orders, [response.body]);
  assert.equal(saved.products[0].stock, 7);
  assert.equal(saved.products[0].reserved, 2);
});

test('cancelling a completed sale restores the sold units', () => {
  const db = completedSale();
  const result = orders.cancel(db, 101, 'Test cancellation');
  assert.equal(result.ok, true);
  assert.equal(db.orders[0].status, 'cancelled');
  assert.equal(db.products[0].stock, 10);
  assert.equal(db.products[0].reserved, 2);
});

test('a second cancellation is rejected without changing the order or inventory again', () => {
  const db = completedSale();
  assert.equal(orders.cancel(db, 101, 'First cancellation').ok, true);
  const afterFirst = structuredClone(db);

  const result = orders.cancel(db, 101, 'Second cancellation');
  assert.equal(result.ok, false);
  assert.match(result.error, /already cancelled/);
  assert.deepEqual(db, afterFirst);
});

test('zero physical stock gives zero sellable units and rejects a one-unit request', () => {
  const item = product(0);
  assert.equal(inventory.getSellableStock(item), 0);
  assert.equal(inventory.check([item], [{ id: 1, qty: 1 }]).ok, false);
});

test('stock check accepts a request for all five sellable units', () => {
  const item = product(7, 2);
  assert.equal(inventory.getSellableStock(item), 5);
  assert.equal(inventory.check([item], [{ id: 1, qty: 5 }]).ok, true);
});

test('duplicate product lines pass when their combined quantity is below sellable stock', () => {
  const item = product(10, 2);
  const lines = [{ id: 1, qty: 3 }, { id: 1, qty: 4 }];
  assert.equal(inventory.getSellableStock(item), 8);
  assert.equal(inventory.check([item], lines).ok, true);
});

test('stock check identifies an unknown product following a valid line', () => {
  const lines = [{ id: 1, qty: 2 }, { id: 99, qty: 1 }];
  const result = inventory.check([product(5)], lines);
  assert.equal(result.ok, false);
  assert.match(result.msg, /Unknown product 99/);
});

test('order route rejects an unknown product without saving the valid part of the cart', routeOptions, async (t) => {
  const db = { products: [product(5)], orders: [], nextOrderId: 101 };
  const memory = mockOrderStore(t, db);
  const response = await postOrderRoute('/orders', { items: [{ id: 1, qty: 2 }, { id: 99, qty: 1 }] });

  assert.equal(response.status, 400);
  assert.match(response.body.error, /Unknown product ID 99/);
  assert.equal(memory.write.mock.callCount(), 0);
  assert.deepEqual(memory.read(), db);
});

test('order route saves a sale of the last sellable unit and preserves reservations', routeOptions, async (t) => {
  const db = { products: [product(4, 3)], orders: [], nextOrderId: 101 };
  const memory = mockOrderStore(t, db);
  const response = await postOrderRoute('/orders', { items: [{ id: 1, qty: 1 }] });

  assert.equal(response.status, 201);
  assert.equal(response.body.id, 101);
  assert.equal(memory.write.mock.callCount(), 1);
  const saved = memory.read();
  assert.deepEqual(saved.orders, [response.body]);
  assert.deepEqual(saved.products, [product(3, 3)]);
});

test('cancellation route saves a pending order as cancelled and restores its stock', routeOptions, async (t) => {
  const memory = mockOrderStore(t, { products: [product(10, 2)], orders: [], nextOrderId: 101 });
  const placed = await postOrderRoute('/orders', { status: 'pending', items: [{ id: 1, qty: 3 }] });
  assert.equal(placed.status, 201);
  const beforeCancel = memory.read();
  assert.equal(beforeCancel.orders[0].status, 'pending');
  assert.equal(beforeCancel.products[0].stock, 7);
  assert.equal(beforeCancel.products[0].reserved, 2);

  const cancelled = await postOrderRoute('/orders/' + placed.body.id + '/cancel', { reason: 'Before dispatch' });
  assert.equal(cancelled.status, 200);
  const saved = memory.read();
  assert.equal(saved.orders[0].status, 'cancelled');
  assert.equal(saved.orders[0].cancelReason, 'Before dispatch');
  assert.deepEqual(cancelled.body, saved.orders[0]);
  assert.equal(saved.products[0].stock, 10);
  assert.equal(saved.products[0].reserved, 2);
});

test('cancelling a multi-product order restores both products and preserves reservations', () => {
  const db = completedSale();
  db.products.push({ id: 2, name: 'Second item', price: 5, stock: 4, reserved: 1 });
  db.orders[0].items.push({ id: 2, name: 'Second item', price: 5, qty: 2 });
  const expectedProducts = structuredClone(db.products);
  expectedProducts[0].stock = 10;
  expectedProducts[1].stock = 6;

  assert.equal(orders.cancel(db, 101, 'Cancel both lines').ok, true);
  assert.equal(db.orders[0].status, 'cancelled');
  assert.deepEqual(db.products, expectedProducts);
});

test('Khata cancellation reverses the debit and restores physical stock', () => {
  const db = completedSale();
  Object.assign(db.orders[0], { paymentMode: 'khata', customerId: 2, total: 35.40 });
  db.customers = [{ id: 2, openingBalance: 20, totalBilled: 85.40, totalSettled: 5, balance: 100.40 }];

  assert.equal(orders.cancel(db, 101, 'Reverse credit sale').ok, true);
  assert.equal(db.orders[0].status, 'cancelled');
  assert.equal(db.customers[0].totalBilled, 50);
  assert.equal(db.customers[0].totalSettled, 5);
  assert.equal(db.customers[0].balance, 65);
  assert.equal(db.products[0].stock, 10);
  assert.equal(db.products[0].reserved, 2);
});

const invalidQuantities = [
  ['zero', 0],
  ['a negative number', -2],
  ['non-numeric text', 'many'],
  ['a fractional number', 1.5],
  ['a fractional string that rounds to a whole number', '2.00000000000000001'],
  ['partially numeric text', '2abc'],
  ['an overflowing decimal string', '9'.repeat(400)],
  ['a JSON number outside the finite range', JSON.parse('1e400')],
  ['an unsafe integer', Number.MAX_SAFE_INTEGER + 1],
  ['a boolean', true],
  ['a missing quantity', undefined],
];

for (const [label, qty] of invalidQuantities) {
  test('quantity validation at checkout rejects ' + label + ' without side effects', routeOptions, async (t) => {
    const db = {
      products: [product(10, 2)], orders: [], nextOrderId: 101,
      customers: [{ id: 2, name: 'Test account', openingBalance: 20, balance: 20 }],
    };
    const memory = mockOrderStore(t, db);
    const subtotal = t.mock.method(pricing, 'subtotal');
    const response = await postOrderRoute('/orders', {
      paymentMode: 'khata', customerId: 2, items: [{ id: 1, qty: 1 }, { id: 1, qty }],
    });

    assert.equal(response.status, 400);
    assert.match(response.body.error, /quantity/i);
    assert.equal(subtotal.mock.callCount(), 0);
    assert.equal(memory.write.mock.callCount(), 0);
    assert.deepEqual(memory.read.mock.calls[0].result, db);
  });
}

// A direct caller can also supply non-finite numbers that JSON cannot serialize.
for (const [label, qty] of [...invalidQuantities, ['NaN', NaN], ['negative infinity', -Infinity]]) {
  test('quantity validation in inventory rejects ' + label, () => {
    const result = inventory.check([product(10, 2)], [{ id: 1, qty }]);
    assert.equal(result.ok, false);
    assert.match(result.msg, /quantity/i);
  });
}

test('quantity validation rejects a negative duplicate before it can offset an over-limit line', () => {
  const items = [{ id: 1, qty: -2 }, { id: '1', qty: 9 }];
  const result = inventory.check([product(10, 2)], items);
  assert.equal(result.ok, false);
  assert.match(result.msg, /quantity/i);
});

test('quantity validation preserves whole numbers and decimal whole-unit strings at checkout', routeOptions, async (t) => {
  const db = { products: [product(10, 2)], orders: [], nextOrderId: 101 };
  const memory = mockOrderStore(t, db);
  const items = [2, '2', ' +02 ', '2.00'].map(qty => ({ id: 1, qty }));

  assert.equal(inventory.check(db.products, items).ok, true);
  const response = await postOrderRoute('/orders', { items });
  assert.equal(response.status, 201);
  assert.deepEqual(response.body.items.map(item => item.qty), [2, 2, 2, 2]);
  assert.equal(memory.write.mock.callCount(), 1);
  const saved = memory.read();
  assert.deepEqual(saved.orders, [response.body]);
  assert.deepEqual(saved.products, [product(2, 2)]);
});

const maxSafeQty = Number.MAX_SAFE_INTEGER;
for (const [name, stock, firstQty, secondQty, accepted] of [
  ['accepts the largest safe total', maxSafeQty, maxSafeQty - 1, 1, true],
  ['rejects the first unsafe total even when it equals stock', 2 ** 53, maxSafeQty, 1, false],
  ['rejects an over-limit total that rounds down to available stock', 2 ** 53, maxSafeQty, 2, false],
]) {
  test('duplicate-line stock check ' + name, () => {
    const items = [{ id: 1, qty: firstQty }, { id: 1, qty: secondQty }];
    assert.equal(inventory.check([product(stock)], items).ok, accepted);
  });
}

for (const [label, quantities] of [
  ['a fractional quantity', [1.5]],
  ['zero units', [0]],
  ['a negative quantity after a valid line', [1, -1]],
  ['a malformed quantity', ['2abc']],
  ['an unsafe integer', [Number.MAX_SAFE_INTEGER + 1]],
]) {
  test('preview and checkout reject ' + label + ' before pricing or writing', routeOptions, async (t) => {
    const db = { products: [product(10, 2)], orders: [], nextOrderId: 101 };
    const memory = mockOrderStore(t, db);
    const subtotal = t.mock.method(pricing, 'subtotal');
    const body = { items: quantities.map(qty => ({ id: 1, qty })) };

    const preview = await postRoute(reportsRouter, '/pricing/preview', body);
    const checkout = await postOrderRoute('/orders', body);
    assert.equal(checkout.status, 400);
    assert.equal(preview.status, 400);
    assert.match(checkout.body.error, /quantity/i);
    assert.deepEqual(preview.body, checkout.body);
    assert.equal(subtotal.mock.callCount(), 0);
    assert.equal(memory.write.mock.callCount(), 0);
    assert.deepEqual(memory.read(), db);
  });
}

for (const [label, qty, coupon, discount, tax, total] of [
  ['a whole number', 2, '', 0, 1, 21],
  ['a decimal whole-unit string', '2.00', 'WELCOME', 1, 0.95, 19.95],
]) {
  test('preview and checkout accept ' + label + ' with matching totals', routeOptions, async (t) => {
    const item = { ...product(10, 2), hsn: '1006' };
    const memory = mockOrderStore(t, { products: [item], orders: [], nextOrderId: 101 });
    const body = { items: [{ id: item.id, qty }], coupon };

    const preview = await postRoute(reportsRouter, '/pricing/preview', body);
    assert.equal(preview.status, 200);
    assert.equal(memory.write.mock.callCount(), 0);
    assert.equal(preview.body.couponStatus.valid, true);
    assert.equal(preview.body.couponStatus.code, coupon);
    assert.equal(preview.body.totals.lines[0].gstPercent, 5);

    const checkout = await postOrderRoute('/orders', body);
    assert.equal(checkout.status, 201);
    for (const totals of [preview.body.totals, checkout.body]) {
      assert.equal(totals.subtotal, 20);
      assert.equal(totals.discount, discount);
      assert.equal(totals.tax, tax);
      assert.equal(totals.total, total);
    }
    assert.equal(memory.write.mock.callCount(), 1);
    assert.equal(checkout.body.items[0].qty, 2);
    assert.deepEqual(memory.read().products, [{ ...item, stock: 8 }]);
  });
}
