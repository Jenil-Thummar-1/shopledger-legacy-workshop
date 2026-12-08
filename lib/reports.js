var inventory = require('./inventory');
var ledger = require('./ledger');
var invoice = require('./invoice');

function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

exports.getDashboardSummary = function (db) {
  var orders = db.orders || [];
  var activeOrders = orders.filter(function (o) {
    return (o.status || 'completed') !== 'cancelled';
  });

  var grossRevenue = 0;
  var totalTaxCollected = 0;
  var totalDiscountGiven = 0;
  var pendingCount = 0;
  var cancelledCount = 0;

  for (var i = 0; i < orders.length; i++) {
    var o = orders[i];
    if (o.status === 'cancelled') {
      cancelledCount++;
      continue;
    }
    if (o.status === 'pending') {
      pendingCount++;
    }
    grossRevenue += Number(o.total || 0);
    totalTaxCollected += Number(o.tax || 0);
    totalDiscountGiven += Number(o.discount || 0);
  }

  var customers = ledger.listCustomers(db);
  var totalKhataReceivable = 0;
  for (var j = 0; j < customers.length; j++) {
    totalKhataReceivable += Number(customers[j].balance || 0);
  }

  var invSummary = inventory.summarize(db.products || []);
  var recon = exports.getGstReconciliation(db);

  return {
    grossRevenue: round2(grossRevenue),
    totalTaxCollected: round2(totalTaxCollected),
    totalDiscountGiven: round2(totalDiscountGiven),
    totalOrders: orders.length,
    activeOrdersCount: activeOrders.length,
    pendingCount: pendingCount,
    cancelledCount: cancelledCount,
    totalKhataReceivable: round2(totalKhataReceivable),
    inventory: invSummary,
    reconciliationMismatchCount: recon.mismatchCount,
    reconciliationUnverifiedCount: recon.unverifiedCount,
    reconciliationTotalDelta: recon.totalDelta
  };
};

// Compares stored Order Ledger figures (pricing.js) against Accountant Invoice figures (invoice.js)
exports.getGstReconciliation = function (db) {
  var orders = db.orders || [];
  var rows = [];
  var mismatchCount = 0;
  var unverifiedCount = 0;
  var totalDelta = 0;

  for (var i = 0; i < orders.length; i++) {
    var o = orders[i];
    if (o.status === 'cancelled') continue;

    var inv = invoice.computeInvoiceFigures(o);
    var delta = Number.isFinite(o.total) && Number.isFinite(inv.total) ? round2(inv.total - o.total) : null;
    var status = inv.reconciliation.status;

    if (status === 'mismatch') {
      mismatchCount++;
      if (delta !== null) totalDelta = round2(totalDelta + Math.abs(delta));
    } else if (status === 'unverified') {
      unverifiedCount++;
    }

    rows.push({
      orderId: o.id,
      date: o.date,
      customer: o.customer || 'Walk-in',
      coupon: o.coupon || '',
      ledgerSubtotal: Number.isFinite(o.subtotal) ? round2(o.subtotal) : null,
      ledgerDiscount: Number.isFinite(o.discount) ? round2(o.discount) : null,
      ledgerTax: Number.isFinite(o.tax) ? round2(o.tax) : null,
      ledgerTotal: Number.isFinite(o.total) ? round2(o.total) : null,
      invoiceDiscount: inv.discount,
      invoiceTax: inv.tax,
      invoiceTotal: inv.total,
      delta: delta,
      // Kept for API clients comparing header amounts; status also checks line evidence.
      matched: inv.reconciliation.headersMatch,
      status: status
    });
  }

  return {
    totalChecked: rows.length,
    mismatchCount: mismatchCount,
    unverifiedCount: unverifiedCount,
    totalDelta: totalDelta,
    rows: rows
  };
};
