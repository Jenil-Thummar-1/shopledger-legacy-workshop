var dates = require('./dates');

// Shift the decimal point in the input text so converting to Number cannot
// silently round a fraction of a paise or change a large payment.
function toPaise(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return NaN;
  var match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(value).trim());
  if (!match || !(match[2] || match[3])) return NaN;
  var fraction = match[3] || '';
  var digits = (match[2] + fraction).replace(/^0+/, '');
  if (!digits) return 0;
  var length = digits.length - fraction.length + Number(match[4] || 0) + 2;
  if (length < 1 || length > 16 || /[1-9]/.test(digits.slice(length))) return NaN;
  var paise = Number(match[1] + digits.slice(0, length).padEnd(length, '0'));
  return Number.isSafeInteger(paise) ? paise : NaN;
}

function toRupees(paise) {
  var amount = paise / 100;
  return Number.isSafeInteger(paise) && toPaise(amount) === paise ? amount : NaN;
}

function storedSettledPaise(customer) {
  var value = customer.totalSettled ?? 0;
  var paise = toPaise(value);
  if (Number.isSafeInteger(paise) || typeof value !== 'number') return paise;
  var roundedPaise = Math.round(value * 100);
  var rounded = toRupees(roundedPaise);
  // A historical sum of positive whole-paise payments had at most this many additions.
  // Allow their accumulated floating-point error, capped at one billionth of a rupee.
  var additions = Math.max(0, roundedPaise - 1);
  var tolerance = Math.min(1e-9, additions * Number.EPSILON * Math.abs(rounded));
  return Math.abs(value - rounded) <= tolerance ? roundedPaise : NaN;
}

function balanceAfterSettlements(customer, settledPaise, billed = toPaise(customer.totalBilled ?? 0)) {
  var opening = toPaise(customer.openingBalance ?? 0);
  if (![opening, billed, settledPaise].every(Number.isSafeInteger)) return NaN;
  return toRupees(Number(BigInt(opening) + BigInt(billed) - BigInt(settledPaise)));
}

function findCustomer(db, id) {
  if (!id || !db.customers) return null;
  for (var i = 0; i < db.customers.length; i++) {
    if (db.customers[i].id == id) return db.customers[i];
  }
  return null;
}

exports.findCustomer = findCustomer;

exports.listCustomers = function (db) {
  return (db.customers || []).map(function (c) {
    return {
      id: c.id,
      name: c.name,
      phone: c.phone,
      type: c.type || 'Retail',
      gstin: c.gstin || '',
      creditLimit: c.creditLimit || 5000,
      openingBalance: c.openingBalance || 0,
      totalBilled: c.totalBilled || 0,
      totalSettled: c.totalSettled || 0,
      balance: balanceAfterSettlements(c, storedSettledPaise(c))
    };
  });
};

// Called when an order is placed with paymentMode === 'khata'
exports.chargeOrderToKhata = function (db, customerId, orderTotal) {
  var c = findCustomer(db, customerId);
  if (!c) return { ok: false, error: 'Customer account not found for Khata billing' };

  var billedPaise = toPaise(c.totalBilled ?? 0) + toPaise(orderTotal);
  var totalBilled = toRupees(billedPaise);
  var projected = balanceAfterSettlements(c, storedSettledPaise(c), billedPaise);
  if (!Number.isFinite(totalBilled) || !Number.isFinite(projected)) {
    return { ok: false, error: 'Charge cannot be recorded with these ledger totals' };
  }

  if (c.creditLimit && projected > c.creditLimit) {
    return {
      ok: false,
      error: 'Khata credit limit exceeded for ' + c.name + ' (Limit: ₹' + c.creditLimit + ', Projected: ₹' + projected.toFixed(2) + ')'
    };
  }

  c.totalBilled = totalBilled;
  c.balance = projected;
  return { ok: true, customer: c };
};

exports.reverseOrderDebit = function (db, customerId, orderTotal) {
  var c = findCustomer(db, customerId);
  if (!c) return { ok: false, error: 'Customer account not found for Khata reversal' };
  var debitPaise = toPaise(orderTotal);
  var billedPaise = Math.max(0, toPaise(c.totalBilled ?? 0) - debitPaise);
  var totalBilled = toRupees(billedPaise);
  var balance = balanceAfterSettlements(c, storedSettledPaise(c), billedPaise);
  if (debitPaise < 0 || !Number.isFinite(totalBilled) || !Number.isFinite(balance)) {
    return { ok: false, error: 'Khata reversal cannot be recorded with these ledger totals' };
  }
  c.totalBilled = totalBilled;
  c.balance = balance;
  return { ok: true };
};

// Records a customer payment settling their outstanding Khata balance
exports.recordSettlement = function (db, customerId, amount, mode, note) {
  var c = findCustomer(db, customerId);
  if (!c) return { ok: false, error: 'Customer not found' };

  var paymentPaise = toPaise(amount);
  var payment = toRupees(paymentPaise);
  if (!Number.isFinite(payment) || payment <= 0) {
    return { ok: false, error: 'Enter a positive settlement amount in whole paise' };
  }

  var settledPaise = storedSettledPaise(c) + paymentPaise;
  var totalSettled = toRupees(settledPaise);
  var balance = balanceAfterSettlements(c, settledPaise);
  if (!Number.isFinite(totalSettled) || !Number.isFinite(balance)) {
    return { ok: false, error: 'Settlement cannot be recorded with these ledger totals' };
  }
  c.totalSettled = totalSettled;
  c.balance = balance;

  var entry = {
    id: db.nextSettlementId++,
    customerId: c.id,
    customerName: c.name,
    date: dates.today(),
    amount: payment,
    mode: mode || 'upi',
    note: note || 'Khata settlement'
  };

  if (!db.settlements) db.settlements = [];
  db.settlements.unshift(entry);

  return {
    ok: true,
    settlement: entry,
    customer: c
  };
};
