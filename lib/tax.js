var config = require('../config');

function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

exports.round2 = round2;

// Resolves the GST rate (as a decimal, e.g. 0.05, 0.12, 0.18) for a product or order line item
exports.getRateForItem = function (item) {
  if (!item) return config.tax.defaultRate;

  if (Number.isFinite(item.gstRate) && item.gstRate >= 0 && item.gstRate <= 100) {
    return item.gstRate > 1 ? item.gstRate / 100 : item.gstRate;
  }

  if (item.hsn && config.tax.hsnSlabs && config.tax.hsnSlabs[item.hsn] != null) {
    return config.tax.hsnSlabs[item.hsn] / 100;
  }

  return config.tax.defaultRate;
};

// An unlabelled historical 1 can mean one percent or a decimal rate of one.
exports.getRecordedRate = function (item) {
  var rate = item && item.gstRate;
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return null;
  if (item.gstRateUnit === 'fraction') return rate <= 1 ? rate : null;
  if (item.gstRateUnit === 'percent') return rate / 100;
  if (item.gstRateUnit != null || rate === 1) return null;
  return exports.getRateForItem(item);
};

exports.getSlabPercent = function (item) {
  return round2(exports.getRateForItem(item) * 100);
};

// Intra-state Maharashtra supply splits GST equally into CGST + SGST
exports.splitCgstSgst = function (taxAmount) {
  var half = round2(taxAmount / 2);
  var remainder = round2(taxAmount - half);
  return {
    cgst: half,
    sgst: remainder
  };
};
