/* Read-only SoneVibe DEX V3 totals for the analytics page.
   Loads the same-origin file data/v3-stats.json and writes values with textContent.
   No wallet, no RPC, no other hosts. */
(function () {
  'use strict';

  var STALE_AFTER_SEC = 2 * 60 * 60;
  var STATS_URL = 'data/v3-stats.json';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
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

  function zeros(n) {
    if (n <= 0) return '';
    return new Array(n + 1).join('0');
  }

  function stripLeadingZerosInt(s) {
    var t = String(s).replace(/^0+(?=\d)/, '');
    return t || '0';
  }

  function groupInteger(intStr) {
    var s = String(intStr);
    var out = '';
    var i = 0;
    var len = s.length;
    while (i < len) {
      if (i > 0 && (len - i) % 3 === 0) out += ',';
      out += s.charAt(i);
      i += 1;
    }
    return out;
  }

  /* Expand a numeric literal to plain digits. Exponent only; the coefficient stays text. */
  function toPlainDecimal(unsigned) {
    var match = /^((?:0|[1-9]\d*)(?:\.\d+)?)(?:[eE]([+-]?\d+))?$/.exec(unsigned);
    if (!match) return null;
    var exp = match[2] == null ? 0 : Number(match[2]);
    if (!Number.isFinite(exp) || Math.abs(exp) > 80) return null;
    var bits = match[1].split('.');
    var whole = bits[0];
    var frac = bits[1] || '';
    var digits = whole + frac;
    var point = whole.length + exp;
    var plain;
    if (point <= 0) plain = '0.' + zeros(-point) + digits;
    else if (point >= digits.length) plain = digits + zeros(point - digits.length);
    else plain = digits.slice(0, point) + '.' + digits.slice(point);
    var parts = plain.split('.');
    parts[0] = stripLeadingZerosInt(parts[0]);
    return parts.length > 1 ? parts[0] + '.' + parts[1] : parts[0];
  }

  function cmpPlain(a, b) {
    var as = String(a).split('.');
    var bs = String(b).split('.');
    var ai = stripLeadingZerosInt(as[0] || '0');
    var bi = stripLeadingZerosInt(bs[0] || '0');
    if (ai.length !== bi.length) return ai.length > bi.length ? 1 : -1;
    if (ai !== bi) return ai > bi ? 1 : -1;
    var af = as[1] || '';
    var bf = bs[1] || '';
    var len = af.length > bf.length ? af.length : bf.length;
    while (af.length < len) af += '0';
    while (bf.length < len) bf += '0';
    if (af === bf) return 0;
    return af > bf ? 1 : -1;
  }

  function roundPlain(plain, places) {
    var bits = String(plain).split('.');
    var whole = stripLeadingZerosInt(bits[0] || '0');
    var frac = bits[1] || '';
    if (frac.length < places) {
      return places === 0 ? whole : whole + '.' + frac + zeros(places - frac.length);
    }
    var keep = frac.slice(0, places);
    var next = frac.charAt(places) || '0';
    if (next >= '5') {
      var digits = (whole + keep).split('');
      var i = digits.length - 1;
      while (i >= 0 && digits[i] === '9') {
        digits[i] = '0';
        i -= 1;
      }
      if (i < 0) digits.unshift('1');
      else digits[i] = String.fromCharCode(digits[i].charCodeAt(0) + 1);
      var joined = digits.join('');
      if (places === 0) return stripLeadingZerosInt(joined);
      whole = stripLeadingZerosInt(joined.slice(0, joined.length - places));
      keep = joined.slice(joined.length - places);
    }
    if (places === 0) return whole;
    return whole + '.' + keep;
  }

  function trimFrac(plain, minPlaces) {
    var bits = String(plain).split('.');
    if (bits.length < 2) return bits[0];
    var frac = bits[1];
    while (frac.length > minPlaces && frac.charAt(frac.length - 1) === '0') frac = frac.slice(0, -1);
    return frac.length ? bits[0] + '.' + frac : bits[0];
  }

  function formatCount(value) {
    var literal = numericLiteral(value);
    if (literal == null) return 'n/a';
    var negative = literal.charAt(0) === '-';
    var body = negative ? literal.slice(1) : literal;
    if (/[eE]/.test(body)) return literal;
    var bits = body.split('.');
    var whole = stripLeadingZerosInt(bits[0]);
    var out = groupInteger(whole);
    if (bits.length > 1) out += '.' + bits[1];
    return (negative ? '-' : '') + out;
  }

  /* Display rounding only. Null and non-numeric values stay n/a, never $0.
     Amounts of at least $1 use 2 decimal places. Smaller amounts keep up to 4.
     A strictly positive amount that rounds to zero is shown as <$0.0001. */
  function formatUsd(value) {
    var literal = numericLiteral(value);
    if (literal == null) return 'n/a';
    var negative = literal.charAt(0) === '-';
    var body = negative ? literal.slice(1) : literal;
    var plain = toPlainDecimal(body);
    if (plain == null) return (negative ? '-$' : '$') + body;
    var atLeastOne = cmpPlain(plain, '1') >= 0;
    var rounded = roundPlain(plain, atLeastOne ? 2 : 4);
    if (!atLeastOne && cmpPlain(rounded, '1') >= 0) {
      rounded = roundPlain(plain, 2);
      atLeastOne = true;
    }
    if (!atLeastOne) rounded = trimFrac(rounded, 2);
    var rb = rounded.split('.');
    var whole = rb[0];
    var frac = rb.length > 1 ? rb[1] : '';
    if (whole === '0' && (frac === '' || /^0+$/.test(frac))) {
      if (!negative && cmpPlain(plain, '0') > 0) return '<$0.0001';
      negative = false;
    }
    var text = groupInteger(whole);
    if (frac !== '') text += '.' + frac;
    return (negative ? '-$' : '$') + text;
  }

  function formatApr(value) {
    var literal = numericLiteral(value);
    if (literal == null) return 'n/a';
    var usd = formatUsd(literal);
    if (usd.slice(0, 2) === '<$') return '<' + usd.slice(2) + '%';
    if (usd.charAt(0) === '-') return '-' + usd.slice(2) + '%';
    if (usd.charAt(0) === '$') return usd.slice(1) + '%';
    return usd + '%';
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
    var match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(iso);
    var month = match ? Number(match[2]) : 0;
    var day = match ? Number(match[3]) : 0;
    if (!match || month < 1 || month > 12 || day < 1 || day > 31) {
      var utc = /(?:Z|[+]00:00)$/.test(iso) ? ' UTC' : '';
      return 'Updated ' + iso + utc;
    }
    var zone = (match[6] === 'Z' || match[6] === '+00:00') ? ' UTC' : ' ' + match[6];
    return 'Updated ' + MONTHS[month - 1] + ' ' + String(day) + ', ' + match[1] + ', ' + match[4] + ':' + match[5] + zone;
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
    if (!node) return;
    node.textContent = value;
    node.classList.toggle('is-muted', value === 'n/a' || value === 'Not priced');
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
    if (value === 'n/a' || value === 'Not priced') span.classList.add('is-muted');
    span.textContent = value;
    return span;
  }

  function cell(label, value, kind) {
    var td = document.createElement('td');
    td.setAttribute('data-label', label);
    if (kind) td.className = kind;
    td.appendChild(valueSpan(value));
    return td;
  }

  function aprCell(value) {
    var td = document.createElement('td');
    td.setAttribute('data-label', APR_LABEL);
    td.className = 'sv-v3-num sv-v3-apr';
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
    tr.appendChild(cell('Pair', pairText(source), 'sv-v3-pair'));
    tr.appendChild(cell('Fee tier', feeTierText(source.fee), 'sv-v3-fee'));
    tr.appendChild(cell('TVL', formatUsd(source.tvlUsd), 'sv-v3-num'));
    tr.appendChild(cell('Volume 24h', volumeUsdText(source.volume24h), 'sv-v3-num'));
    tr.appendChild(cell('Volume 7d', volumeUsdText(source.volume7d), 'sv-v3-num'));
    tr.appendChild(cell('Swaps 24h', formatCount(source.swaps24h), 'sv-v3-num'));
    tr.appendChild(cell('Swaps 7d', formatCount(source.swaps7d), 'sv-v3-num'));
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

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  function secondsOf(value) {
    var literal = numericLiteral(value);
    if (literal == null || !/^\d+(?:\.\d+)?$/.test(literal) || literal.length > 16) return null;
    var seconds = Number(literal);
    return Number.isFinite(seconds) ? seconds : null;
  }

  function utcDayFromSeconds(seconds) {
    if (seconds == null) return null;
    var date = new Date(seconds * 1000);
    if (!Number.isFinite(date.getTime())) return null;
    var month = String(date.getUTCMonth() + 1);
    var day = String(date.getUTCDate());
    if (month.length < 2) month = '0' + month;
    if (day.length < 2) day = '0' + day;
    return date.getUTCFullYear() + '-' + month + '-' + day;
  }

  function validDay(day) {
    if (typeof day !== 'string' || !DAY_RE.test(day)) return false;
    var year = Number(day.slice(0, 4));
    var month = Number(day.slice(5, 7));
    var date = Number(day.slice(8, 10));
    var utc = new Date(Date.UTC(year, month - 1, date));
    return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date;
  }

  function nonNegative(value) {
    var literal = numericLiteral(value);
    if (literal == null || literal.charAt(0) === '-') return null;
    var number = Number(literal);
    if (!Number.isFinite(number) || number < 0) return null;
    return literal;
  }

  function nonNegativeInt(value) {
    var literal = nonNegative(value);
    if (literal == null || !/^\d+$/.test(literal)) return null;
    return literal;
  }

  function nextUtcDay(day) {
    var year = Number(day.slice(0, 4));
    var month = Number(day.slice(5, 7));
    var date = Number(day.slice(8, 10));
    var utc = new Date(Date.UTC(year, month - 1, date + 1));
    var nextMonth = String(utc.getUTCMonth() + 1);
    var nextDate = String(utc.getUTCDate());
    if (nextMonth.length < 2) nextMonth = '0' + nextMonth;
    if (nextDate.length < 2) nextDate = '0' + nextDate;
    return utc.getUTCFullYear() + '-' + nextMonth + '-' + nextDate;
  }

  /* totals.daily7d from the stats file: day, volumeUsd, feesUsd, swaps, unpricedSwaps.
     A missing or non-numeric field rejects the series. Nothing is filled in as zero. */
  function parseDaily(list) {
    if (!Array.isArray(list) || list.length < 1 || list.length > 8) return null;
    var rows = [];
    var previous = '';
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!row || typeof row !== 'object' || Array.isArray(row) || !validDay(row.day)) return null;
      if (previous && row.day !== nextUtcDay(previous)) return null;
      if (!Object.prototype.hasOwnProperty.call(row, 'volumeUsd') ||
          !Object.prototype.hasOwnProperty.call(row, 'feesUsd') ||
          !Object.prototype.hasOwnProperty.call(row, 'swaps') ||
          !Object.prototype.hasOwnProperty.call(row, 'unpricedSwaps')) return null;
      var volumeUsd = nonNegative(row.volumeUsd);
      var feesUsd = nonNegative(row.feesUsd);
      var swaps = nonNegativeInt(row.swaps);
      var unpricedSwaps = nonNegativeInt(row.unpricedSwaps);
      if (volumeUsd == null || feesUsd == null || swaps == null || unpricedSwaps == null) return null;
      if (BigInt(unpricedSwaps) > BigInt(swaps)) return null;
      previous = row.day;
      rows.push({
        day: row.day,
        volumeUsd: volumeUsd,
        feesUsd: feesUsd,
        swaps: swaps,
        unpricedSwaps: unpricedSwaps
      });
    }
    return rows;
  }

  function shortDay(day) {
    var month = Number(day.slice(5, 7));
    var date = Number(day.slice(8, 10));
    if (month < 1 || month > 12) return day;
    return MONTHS[month - 1] + ' ' + String(date);
  }

  function svgEl(name, attrs) {
    var node = document.createElementNS(SVG_NS, name);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) { node.setAttribute(key, attrs[key]); });
    }
    return node;
  }

  function chartMessage(text) {
    var el = document.getElementById('svV3Chart');
    if (!el) return;
    clearChildren(el);
    var div = document.createElement('div');
    div.className = 'sv-empty-sm';
    div.textContent = text;
    el.appendChild(div);
  }

  function setChartNote(text) {
    var note = document.getElementById('svV3ChartNote');
    if (!note) return;
    note.textContent = text || '';
    note.hidden = !text;
  }

  function renderDaily(data) {
    var totals = data.totals && typeof data.totals === 'object' && !Array.isArray(data.totals) ? data.totals : {};
    var rows = parseDaily(totals.daily7d);
    setText('svV3ChartTotal', formatUsd(totals.volume7dUsd));
    if (!rows) {
      chartMessage('Daily breakdown coming soon');
      setChartNote('');
      return;
    }
    var window7d = data.window7d && typeof data.window7d === 'object' ? data.window7d : {};
    var fromSec = secondsOf(window7d.fromTimestamp);
    var toSec = secondsOf(window7d.toTimestamp);
    if (toSec == null) toSec = secondsOf(data.updatedAt);
    var snapshotDay = utcDayFromSeconds(secondsOf(data.updatedAt));
    var first = rows[0];
    var last = rows[rows.length - 1];
    var firstMidnight = Date.parse(first.day + 'T00:00:00.000Z');
    var lastNextMidnight = Date.parse(last.day + 'T00:00:00.000Z') + 86400000;
    var firstPartial = fromSec != null && Number.isFinite(firstMidnight) && fromSec * 1000 > firstMidnight;
    var lastPartial = toSec != null && Number.isFinite(lastNextMidnight) && toSec * 1000 < lastNextMidnight;
    var lastToday = snapshotDay != null && last.day === snapshotDay;
    var notes = [];
    if (firstPartial) notes.push('First day is a partial day.');
    if (lastToday) notes.push('Last day is today so far.');
    else if (lastPartial) notes.push('Last day is a partial day.');
    var unpricedDays = rows.filter(function (row) { return row.unpricedSwaps !== '0'; });
    if (unpricedDays.length) {
      notes.push('Unpriced swaps have no USD price and are not included in the volume.');
    }
    setChartNote(notes.join(' '));

    var amounts = rows.map(function (row) { return Number(row.volumeUsd); });
    var max = 0;
    amounts.forEach(function (value) { if (value > max) max = value; });
    var count = rows.length;
    var width = 720;
    var gap = 16;
    var padL = 8;
    var padR = 8;
    var top = 20;
    var barArea = 124;
    var baseline = top + barArea;
    var plot = width - padL - padR;
    var barWidth = (plot - gap * (count - 1)) / count;
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + (baseline + 24),
      role: 'img',
      'aria-label': 'Daily volume in USD, last 7 days'
    });
    svg.appendChild(svgEl('line', {
      x1: String(padL),
      x2: String(width - padR),
      y1: String(baseline + 0.5),
      y2: String(baseline + 0.5),
      stroke: 'rgba(255,255,255,0.16)',
      'stroke-width': '1'
    }));
    var list = document.createElement('ul');
    list.className = 'sv-v3-daylist';
    rows.forEach(function (row, index) {
      var amount = amounts[index];
      var usable = barArea - 8;
      var barHeight = max > 0 ? Math.max(8, (amount / max) * usable) : 8;
      var x = padL + index * (barWidth + gap);
      var y = baseline - barHeight;
      var today = index === count - 1 && lastToday;
      var cls = today ? 'sv-bar today' : 'sv-bar';
      var group = svgEl('g', { class: cls });
      var swapWord = row.swaps === '1' ? ' swap' : ' swaps';
      var tip = row.day + ': ' + formatUsd(row.volumeUsd) + ' · ' + formatCount(row.swaps) + swapWord + ' · ' + formatCount(row.unpricedSwaps) + ' unpriced';
      if (index === 0 && firstPartial) tip += ' · partial day';
      if (index === count - 1 && lastToday) tip += ' · today so far';
      else if (index === count - 1 && lastPartial) tip += ' · partial day';
      var title = svgEl('title');
      title.textContent = tip;
      var value = svgEl('text', {
        class: 'sv-bar-val',
        x: String(x + barWidth / 2),
        y: String(Math.max(12, y - 7)),
        'text-anchor': 'middle'
      });
      value.textContent = formatUsd(row.volumeUsd);
      var rect = svgEl('rect', {
        x: String(x),
        y: String(y),
        width: String(barWidth),
        height: String(barHeight),
        rx: '2',
        fill: today ? '#d7dee8' : '#7d8ba0'
      });
      var dayName = today ? 'Today' : shortDay(row.day);
      var label = svgEl('text', {
        class: 'sv-bar-day',
        x: String(x + barWidth / 2),
        y: String(baseline + 16),
        'text-anchor': 'middle'
      });
      label.textContent = dayName;
      group.appendChild(title);
      group.appendChild(rect);
      group.appendChild(value);
      group.appendChild(label);
      svg.appendChild(group);

      var item = document.createElement('li');
      var name = document.createElement('span');
      name.textContent = dayName;
      var amountText = document.createElement('span');
      amountText.className = 'sv-v3-val';
      amountText.textContent = formatUsd(row.volumeUsd);
      item.appendChild(name);
      item.appendChild(amountText);
      list.appendChild(item);
    });
    var host = document.getElementById('svV3Chart');
    if (!host) return;
    clearChildren(host);
    host.appendChild(svg);
    host.appendChild(list);
  }

  /* history: all-time totals since V3 launch. Same strictness as parseDaily.
     A plain object, positive integer blocks (fromBlock <= toBlock), non-negative
     integer swap counts (unpricedSwaps <= swaps), and volumeUsd/feesUsd each
     null or a finite number >= 0. Anything else stays off the page. Null USD
     is "Not priced", never $0. unpricedFeesByToken is not shown. */
  function positiveInt(value) {
    var literal = nonNegativeInt(value);
    if (literal == null || literal === '0') return null;
    return literal;
  }

  function pricedUsd(value) {
    if (value === null) return null;
    var literal = nonNegative(value);
    return literal == null ? undefined : literal;
  }

  function parseHistory(history) {
    if (!history || typeof history !== 'object' || Array.isArray(history)) return null;
    if (!Object.prototype.hasOwnProperty.call(history, 'fromBlock') ||
        !Object.prototype.hasOwnProperty.call(history, 'toBlock') ||
        !Object.prototype.hasOwnProperty.call(history, 'volumeUsd') ||
        !Object.prototype.hasOwnProperty.call(history, 'feesUsd') ||
        !Object.prototype.hasOwnProperty.call(history, 'swaps') ||
        !Object.prototype.hasOwnProperty.call(history, 'unpricedSwaps')) return null;
    var fromBlock = positiveInt(history.fromBlock);
    var toBlock = positiveInt(history.toBlock);
    var swaps = nonNegativeInt(history.swaps);
    var unpricedSwaps = nonNegativeInt(history.unpricedSwaps);
    if (fromBlock == null || toBlock == null || swaps == null || unpricedSwaps == null) return null;
    if (BigInt(fromBlock) > BigInt(toBlock)) return null;
    if (BigInt(unpricedSwaps) > BigInt(swaps)) return null;
    var volumeUsd = pricedUsd(history.volumeUsd);
    var feesUsd = pricedUsd(history.feesUsd);
    if (volumeUsd === undefined || feesUsd === undefined) return null;
    return {
      fromBlock: fromBlock,
      toBlock: toBlock,
      volumeUsd: volumeUsd,
      feesUsd: feesUsd,
      swaps: swaps,
      unpricedSwaps: unpricedSwaps
    };
  }

  function unpricedSwapsNote(count) {
    if (count === '1') return '1 swap could not be priced in USD and is excluded from USD totals.';
    return formatCount(count) + ' swaps could not be priced in USD and are excluded from USD totals.';
  }

  function hideHistoryValues() {
    setText('svV3HistVol', '');
    setText('svV3HistFees', '');
    setText('svV3HistSwaps', '');
    setText('svV3HistBlocks', '');
    setText('svV3HistUnpriced', '');
    showBlock('svV3HistUnpriced', false);
    showBlock('svV3History', false);
  }

  function renderHistory(data) {
    try {
      var parsed = data && typeof data === 'object' ? parseHistory(data.history) : null;
      if (!parsed) {
        hideHistoryValues();
        showBlock('svV3HistSoon', true);
        return;
      }
      setText('svV3HistVol', parsed.volumeUsd == null ? 'Not priced' : formatUsd(parsed.volumeUsd));
      setText('svV3HistFees', parsed.feesUsd == null ? 'Not priced' : formatUsd(parsed.feesUsd));
      setText('svV3HistSwaps', formatCount(parsed.swaps));
      setText('svV3HistBlocks', 'Blocks ' + formatCount(parsed.fromBlock) + ' to ' + formatCount(parsed.toBlock));
      if (parsed.unpricedSwaps === '0') {
        setText('svV3HistUnpriced', '');
        showBlock('svV3HistUnpriced', false);
      } else {
        setText('svV3HistUnpriced', unpricedSwapsNote(parsed.unpricedSwaps));
        showBlock('svV3HistUnpriced', true);
      }
      showBlock('svV3HistSoon', false);
      showBlock('svV3History', true);
    } catch (error) {
      hideHistoryValues();
      showBlock('svV3HistSoon', true);
    }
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
      if (old) stale.textContent = 'Delayed, updating';
    }
    setStatus('');
    showBlock('svV3Totals', true);
    showBlock('svV3AprNote', true);
    showBlock('svV3TableWrap', true);
    renderPools(data.pools);
    renderDaily(data);
    renderHistory(data);
  }

  function showUnavailable() {
    setStatus('V3 stats unavailable');
    setText('svV3Updated', '');
    var stale = document.getElementById('svV3Stale');
    if (stale) stale.hidden = true;
    showBlock('svV3Totals', false);
    showBlock('svV3AprNote', false);
    showBlock('svV3TableWrap', false);
    setText('svV3ChartTotal', 'n/a');
    chartMessage('V3 stats unavailable');
    setChartNote('');
    hideHistoryValues();
    showBlock('svV3HistSoon', false);
  }

  function setVersion(version, push) {
    var isV3 = version === 3;
    var v2Panel = document.getElementById('plV2Panel');
    var v3Panel = document.getElementById('svV3Panel');
    if (v2Panel) v2Panel.hidden = isV3;
    if (v3Panel) v3Panel.hidden = !isV3;
    ['plV2', 'plV3'].forEach(function (id) {
      var button = document.getElementById(id);
      if (!button) return;
      var on = (id === 'plV3') === isV3;
      button.classList.toggle('active', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
      button.tabIndex = on ? 0 : -1;
    });
    if (!isV3) {
      var chart = document.getElementById('svChart');
      if (chart) void chart.offsetWidth;
    }
    if (push && window.history && window.history.replaceState) {
      var url = new URL(window.location.href);
      if (isV3) url.searchParams.delete('v');
      else url.searchParams.set('v', '2');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  }

  function initTabs() {
    var v2 = document.getElementById('plV2');
    var v3 = document.getElementById('plV3');
    var list = document.getElementById('plVersion');
    if (!v2 || !v3 || !list) return;
    v2.addEventListener('click', function () { setVersion(2, true); });
    v3.addEventListener('click', function () { setVersion(3, true); });
    list.addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      var next = document.activeElement === v2 ? v3 : v2;
      next.focus();
      next.click();
    });
    var initial = 3;
    try {
      if (new URLSearchParams(window.location.search).get('v') === '2') initial = 2;
    } catch (error) {
      initial = 3;
    }
    setVersion(initial, false);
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
    initTabs();
    if (document.getElementById('svV3Stats')) load();
  }

  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
