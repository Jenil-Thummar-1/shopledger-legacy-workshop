// Date utilities for ShopLedger (Indian DD/MM/YYYY format)

function pad2(n) {
  return ('0' + n).slice(-2);
}

exports.today = function () {
  var d = new Date();
  return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear();
};

// Added for date-picker filtering (Vikram, Oct 2021)
// Accepts either DD/MM/YYYY or the date picker's YYYY-MM-DD.
exports.normalizeDateKey = function (str) {
  if (!str) return '';
  var s = String(str).trim();
  if (s.indexOf('-') !== -1) {
    // HTML5 input[type="date"] sends YYYY-MM-DD; convert to DD/MM/YYYY to match db.json
    var p = s.split('-');
    if (p.length === 3) {
      return p[2] + '/' + p[1] + '/' + p[0];
    }
  }
  return s;
};

// Numeric YYYYMMDD sorts chronologically. Zero denotes a missing or invalid date.
exports.dateKey = function (value) {
  if (typeof value !== 'string') return 0;
  var parts = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(exports.normalizeDateKey(value));
  if (!parts || parts[3] === '0000') return 0;
  var iso = parts[3] + '-' + parts[2] + '-' + parts[1];
  var date = new Date(iso + 'T00:00:00Z');
  if (date.getUTCDate() !== Number(parts[1])) return 0;
  return Number(parts[3] + parts[2] + parts[1]);
};

exports.getFiscalYear = function (dateStr) {
  var s = exports.normalizeDateKey(dateStr);
  var parts = s.split('/');
  if (parts.length !== 3) return 'FY21-22';
  var month = parseInt(parts[1], 10);
  var year = parseInt(parts[2], 10);
  if (month >= 4) {
    return 'FY' + String(year).slice(-2) + '-' + String(year + 1).slice(-2);
  }
  return 'FY' + String(year - 1).slice(-2) + '-' + String(year).slice(-2);
};
