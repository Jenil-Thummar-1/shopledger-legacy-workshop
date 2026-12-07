const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const reportsRouter = require('../routes/reports');
const store = require('../lib/store');

const appScript = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
const unsafeQuantity = '9007199254740992';

function openPreview(t) {
  const product = { id: 1, name: 'Test item', price: 10, hsn: '1006', stock: 10, reserved: 0 };
  t.mock.method(store, 'read', () => ({ products: [{ ...product }] }));
  const write = t.mock.method(store, 'write', () => {});
  t.after(() => assert.equal(write.mock.callCount(), 0));

  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, { textContent: '', value: '' });
    return elements.get(id);
  }

  // Deliver real preview responses to the browser callback in the order chosen by the test.
  let pending;
  class LocalRequest {
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    send(body) {
      if (this.method === 'GET') return; // The catalog is supplied by the fixture below.
      assert.equal(this.url, '/api/pricing/preview');
      pending = new Promise((resolve, reject) => {
        const xhr = this;
        xhr.status = 200;
        const res = {
          status(code) { xhr.status = code; return this; },
          json(data) { xhr.responseText = JSON.stringify(data); resolve(xhr); },
        };
        reportsRouter.handle({ method: this.method, url: '/pricing/preview', body: JSON.parse(body) },
          res, err => reject(err || new Error('Preview route did not respond')));
      });
    }
  }

  const page = { document: { getElementById: element, querySelectorAll: () => [] }, XMLHttpRequest: LocalRequest };
  page.window = page;
  vm.runInNewContext(appScript, page);
  page.allProducts = [product];
  return {
    enter(quantity) { page.onQtyInput(product.id, quantity); return pending; },
    amounts() { return ['subtotal', 'discount', 'tax', 'total'].map(key => element('preview-' + key).textContent); },
    feedback: element('coupon-feedback'),
  };
}

test('a rejected quantity clears the displayed quote and the next valid quantity restores it', { timeout: 5000 }, async t => {
  const page = openPreview(t);
  const first = await page.enter('2');
  assert.equal(first.status, 200);
  first.onload();
  assert.deepEqual(page.amounts(), ['₹20.00', '-₹0.00', '₹1.00', '₹21.00']);

  const invalid = await page.enter(unsafeQuantity);
  assert.equal(invalid.status, 400);
  const { error } = JSON.parse(invalid.responseText);
  assert.match(error, /quantity/i);
  invalid.onload();
  assert.deepEqual(page.amounts(), ['—', '—', '—', '—']);
  assert.equal(page.feedback.textContent, error);

  const corrected = await page.enter('3');
  assert.equal(corrected.status, 200);
  corrected.onload();
  assert.deepEqual(page.amounts(), ['₹30.00', '-₹0.00', '₹1.50', '₹31.50']);
  assert.equal(page.feedback.textContent, '');
});

test('an older preview response cannot overwrite a newer rejection or correction', { timeout: 5000 }, async t => {
  const page = openPreview(t);
  const delayedQuote = await page.enter('2');
  const rejection = await page.enter(unsafeQuantity);
  rejection.onload();
  delayedQuote.onload();
  assert.equal(page.amounts()[3], '—');
  assert.equal(page.feedback.textContent, JSON.parse(rejection.responseText).error);

  const delayedRejection = await page.enter(unsafeQuantity);
  const corrected = await page.enter('3');
  corrected.onload();
  delayedRejection.onload();
  assert.equal(page.amounts()[3], '₹31.50');
  assert.equal(page.feedback.textContent, '');
});
