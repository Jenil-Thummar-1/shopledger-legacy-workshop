const test = require('node:test');
const assert = require('node:assert/strict');
const inventory = require('../lib/inventory');
const orders = require('../lib/orders');
const orderRouter = require('../routes/orders');
const store = require('../lib/store');

function product(id, stock, reserved) {
  return { id, name: 'Item ' + id, price: 10, hsn: '1006', stock, reserved };
}

for (const [name, stock, reserved, qty] of [
  ['accept the last physical unit', 1, 0, 1],
  ['accept the last sellable unit and preserve reservations', 4, 3, 1],
  ['accept an order for exactly five sellable units', 7, 2, 5],
]) {
  test(name, () => {
    const products = [product(1, stock, reserved)];
    const items = [{ id: 1, qty }];
    assert.equal(inventory.getSellableStock(products[0]), qty);
    assert.equal(inventory.check(products, items).ok, true);

    inventory.reserve(products, items);
    assert.equal(products[0].stock, reserved);
    assert.equal(products[0].reserved, reserved);
  });
}

test('validate duplicate lines against their combined quantity', () => {
  const products = [product(1, 10, 2)];
  const exact = [{ id: 1, qty: 4 }, { id: 1, qty: 4 }];
  const over = [{ id: 1, qty: 5 }, { id: 1, qty: 4 }];
  assert.equal(inventory.check(products, exact).ok, true);
  assert.equal(inventory.check(products, over).ok, false);
});

// Checkout saved the product id on the line and deducted three units from ten.
function sale(status) {
  return {
    products: [product(1, 7, 2)],
    orders: [{
      id: 101, status, paymentMode: 'cash', total: 31.50,
      items: [{ id: 1, name: 'Item 1', price: 10, hsn: '1006', qty: 3 }],
    }],
  };
}

for (const status of ['completed', 'pending']) {
  test('restore stock when cancelling a ' + status + ' order', () => {
    const db = sale(status);
    const result = orders.cancel(db, 101);
    assert.equal(result.ok, true);
    assert.equal(db.orders[0].status, 'cancelled');
    assert.equal(db.products[0].reserved, 2);
    assert.equal(db.products[0].stock, 10);
  });
}

test('restore each product by its own cancelled quantity', () => {
  const db = sale('completed');
  db.products.push(product(2, 4, 1));
  db.orders[0].items.push({ id: 2, name: 'Item 2', price: 10, hsn: '1006', qty: 2 });
  db.orders[0].total = 52.50;

  assert.equal(orders.cancel(db, 101).ok, true);
  assert.deepEqual(db.products.map(p => p.reserved), [2, 1]);
  assert.deepEqual(db.products.map(p => p.stock), [10, 6]);
});

test('reverse the Khata debit and restore stock on cancellation', () => {
  const db = sale('completed');
  Object.assign(db.orders[0], { paymentMode: 'khata', customerId: 2 });
  db.customers = [{ id: 2, openingBalance: 20, totalBilled: 81.50, totalSettled: 5, balance: 96.50 }];

  assert.equal(orders.cancel(db, 101).ok, true);
  assert.equal(db.orders[0].status, 'cancelled');
  assert.equal(db.customers[0].totalBilled, 50);
  assert.equal(db.customers[0].totalSettled, 5);
  assert.equal(db.customers[0].balance, 65);
  assert.equal(db.products[0].reserved, 2);
  assert.equal(db.products[0].stock, 10);
});

test('place and persist an order for the last sellable unit', { timeout: 5000 }, async (t) => {
  let saved = { products: [product(1, 4, 3)], orders: [], nextOrderId: 101 };
  t.mock.method(store, 'read', () => structuredClone(saved));
  t.mock.method(store, 'write', db => { saved = structuredClone(db); });
  const req = { method: 'POST', url: '/orders', body: { items: [{ id: 1, qty: 1 }] } };
  const response = await new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); },
    };
    orderRouter.handle(req, res, error => reject(error || new Error('Order route did not respond')));
  });

  assert.equal(response.status, 201);
  assert.equal(response.body.id, 101);
  assert.deepEqual(saved.orders, [response.body]);
  assert.equal(saved.products[0].stock, 3);
  assert.equal(saved.products[0].reserved, 3);
});
