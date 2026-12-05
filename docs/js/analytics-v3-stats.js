/* Read-only SoneVibe DEX V3 totals for the analytics page.
   Loads the same-origin file data/v3-stats.json and writes values with textContent.
   No wallet, no RPC, no other hosts. */
(function () {
  'use strict';

  var STALE_AFTER_SEC = 2 * 60 * 60;
  var STATS_URL = 'data/v3-stats.json';
  var APR_LABEL = 'Fee APR (variable, not guaranteed)';
  var NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

  var TOTAL_FIELDS = [
    ['svV3Tvl', 'tvlUsd', formatUsd],
    ['svV3Vol24', 'volume24hUsd', formatUsd],
    ['svV3Fees24', 'fees24hUsd', formatUsd],
    ['svV3Swaps24', 'swaps24h', formatCount],
    ['svV3Vol7d', 'volume7dUsd', formatUsd],
    ['svV3Fees7d', 'fees7dUsd', formatUsd],
    ['svV3Swaps7d', 'swaps7d', formatCount],
    ['svV3PoolCount', 'pools', formatCount]
  ];

  function numericLiteral(value) {
    return typeof value === 'string' && NUMBER_RE.test(value) ? value : null;
  }

  /* Keep the JSON number text. Number() can round values that do not fit in a float. */
  function parseExact(text) {
    var out = '';
    var i = 0;
    var n = text.length;
    while (i < n) {
      var c = text.charAt(i);
      if (c === '"') {
        var j = i + 1;
        while (j < n) {
          var d = text.charAt(j);
          if (d === '\\') {
            j += 2;
            continue;
          }
          j += 1;
          if (d === '"') break;
        }
        out += text.slice(i, j);
        i = j;
        continue;
      }
      if (c === '-' || (c >= '0' && c <= '9')) {
        var start = i;
        var k = i;
        if (text.charAt(k) === '-') k += 1;
        if (k < n && text.charAt(k) === '0') {
          k += 1;
        } else if (k < n && text.charAt(k) >= '1' && text.charAt(k) <= '9') {
          k += 1;
          while (k < n && text.charAt(k) >= '0' && text.charAt(k) <= '9') k += 1;
        } else {
          out += c;
          i += 1;
          continue;
        }
        if (k < n && text.charAt(k) === '.') {
          var dot = k;
          k += 1;
          var frac = k;
          while (k < n && text.charAt(k) >= '0' && text.charAt(k) <= '9') k += 1;
          if (k === frac) k = dot;
        }
        if (k < n && (text.charAt(k) === 'e' || text.charAt(k) === 'E')) {
          var exp = k;
          k += 1;
          if (k < n && (text.charAt(k) === '+' || text.charAt(k) === '-')) k += 1;
          var expDigits = k;
          while (k < n && text.charAt(k) >= '0' && text.charAt(k) <= '9') k += 1;
          if (k === expDigits) k = exp;
        }
        out += JSON.stringify(text.slice(start, k));
        i = k;
        continue;
      }
      out += c;
      i += 1;
    }
    return JSON.parse(out);
  }

  function formatCount(value) {
    var literal = numericLiteral(value);
    return literal == null ? 'n/a' : literal;
  }

  function formatUsd(value) {
    var literal = numericLiteral(value);
    if (literal == null) return 'n/a';
    if (literal.charAt(0) === '-') return '-$' + literal.slice(1);
    return '$' + literal;
  }

  function formatApr(value) {
    var literal = numericLiteral(value);
    return literal == null ? 'n/a' : literal + '%';
  }

  /* fee tier percent = fee / 10000, shifted as text so the result is not rounded. */
  function feeTierText(fee) {
    var literal = numericLiteral(fee);
    if (literal == null || literal.charAt(0) === '-' || /[eE]/.test(literal)) return 'n/a';
    var parts = literal.split('.');
    var scale = (parts[1] ? parts[1].length : 0) + 4;
    var digits = (parts[0] + (parts[1] || '')).replace(/^0+/, '');
    if (!digits) return '0%';
    if (digits.length <= scale) {
      var small = digits.padStart(scale, '0').replace(/0+$/, '');
      return small ? '0.' + small + '%' : '0%';
    }
    var cut = digits.length - scale;
    var whole = digits.slice(0, cut);
    var frac = digits.slice(cut).replace(/0+$/, '');
    return frac ? whole + '.' + frac + '%' : whole + '%';
  }

  function tokenSymbol(token) {
    if (!token || typeof token !== 'object') return null;
    if (typeof token.symbol !== 'string' || token.symbol.length === 0) return null;
    return token.symbol;
  }

  function pairText(pool) {
    if (!pool || typeof pool !== 'object') return 'n/a';
    var a = tokenSymbol(pool.token0);
    var b = tokenSymbol(pool.token1);
    if (a == null || b == null) return 'n/a';
    return a + ' / ' + b;
  }

  function volumeUsdText(volume) {
    if (!volume || typeof volume !== 'object' || Array.isArray(volume)) return 'n/a';
    if (!Object.prototype.hasOwnProperty.call(volume, 'usd')) return 'n/a';
    return formatUsd(volume.usd);
  }

  function updatedText(iso) {
    if (typeof iso !== 'string' || iso.length === 0) return 'Updated n/a';
    var utc = /(?:Z|[+]00:00)$/.test(iso) ? ' UTC' : '';
    return 'Updated ' + iso + utc;
  }

  function isStale(updatedAt, nowMs) {
    var literal = numericLiteral(updatedAt);
    if (literal == null || !/^\d+(?:\.\d+)?$/.test(literal) || literal.length > 16) return false;
    var seconds = Number(literal);
    if (!Number.isFinite(seconds)) return false;
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    return now / 1000 - seconds > STALE_AFTER_SEC;
  }

  function setText(id, value) {
    var node = document.getElementById(id);
    if (node) node.textContent = value;
  }

  function showBlock(id, visible) {
    var node = document.getElementById(id);
    if (node) node.hidden = !visible;
  }

  function setStatus(message) {
    var node = document.getElementById('svV3Status');
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function valueSpan(value) {
    var span = document.createElement('span');
    span.className = 'sv-v3-val';
    span.textContent = value;
    return span;
  }

  function cell(label, value) {
    var td = document.createElement('td');
    td.setAttribute('data-label', label);
    td.appendChild(valueSpan(value));
    return td;
  }

  function aprCell(value) {
    var td = document.createElement('td');
    td.setAttribute('data-label', APR_LABEL);
    td.appendChild(valueSpan(value));
    var label = document.createElement('span');
    label.className = 'sr-only';
    label.textContent = ' ' + APR_LABEL;
    td.appendChild(label);
    return td;
  }

  function poolRow(pool) {
    var source = pool && typeof pool === 'object' ? pool : {};
    var tr = document.createElement('tr');
    tr.appendChild(cell('Pair', pairText(source)));
    tr.appendChild(cell('Fee tier', feeTierText(source.fee)));
    tr.appendChild(cell('TVL', formatUsd(source.tvlUsd)));
    tr.appendChild(cell('Volume 24h', volumeUsdText(source.volume24h)));
    tr.appendChild(cell('Volume 7d', volumeUsdText(source.volume7d)));
    tr.appendChild(cell('Swaps 24h', formatCount(source.swaps24h)));
    tr.appendChild(cell('Swaps 7d', formatCount(source.swaps7d)));
    tr.appendChild(aprCell(formatApr(source.feeApr)));
    return tr;
  }

  function emptyRow() {
    var tr = document.createElement('tr');
    var td = document.createElement('td');
    td.colSpan = 8;
    td.className = 'sv-empty';
    td.textContent = 'n/a';
    tr.appendChild(td);
    return tr;
  }

  function renderPools(pools) {
    var body = document.getElementById('svV3PoolsBody');
    if (!body) return;
    clearChildren(body);
    if (!Array.isArray(pools)) {
      body.appendChild(emptyRow());
      return;
    }
    pools.forEach(function (pool) {
      body.appendChild(poolRow(pool));
    });
  }

  function render(data) {
    var totals = data.totals && typeof data.totals === 'object' && !Array.isArray(data.totals) ? data.totals : {};
    TOTAL_FIELDS.forEach(function (spec) {
      setText(spec[0], spec[2](totals[spec[1]]));
    });
    setText('svV3Updated', updatedText(data.updatedAtIso));
    var stale = document.getElementById('svV3Stale');
    if (stale) {
      var old = isStale(data.updatedAt);
      stale.hidden = !old;
      if (old) stale.textContent = 'Data may be stale';
    }
    setStatus('');
    showBlock('svV3Totals', true);
    showBlock('svV3AprNote', true);
    showBlock('svV3TableWrap', true);
    renderPools(data.pools);
  }

  function showUnavailable() {
    setStatus('V3 stats unavailable');
    setText('svV3Updated', '');
    var stale = document.getElementById('svV3Stale');
    if (stale) stale.hidden = true;
    showBlock('svV3Totals', false);
    showBlock('svV3AprNote', false);
    showBlock('svV3TableWrap', false);
  }

  function load() {
    var root = document.getElementById('svV3Stats');
    if (!root) return;
    root.setAttribute('aria-busy', 'true');
    fetch(STATS_URL, { cache: 'no-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('status');
        return res.text();
      })
      .then(function (text) {
        var data = parseExact(text);
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('shape');
        render(data);
      })
      .catch(function () {
        showUnavailable();
      })
      .then(function () {
        root.removeAttribute('aria-busy');
      });
  }

  function boot() {
    if (document.getElementById('svV3Stats')) load();
  }

  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
