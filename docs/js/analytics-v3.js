/* SoneVibe analytics — V3 tab.
 * V2 stays in analytics.js and is not called from here.
 * Cards and the pool table read same-origin data/v3-stats.json.
 * The daily chart reads v3-analytics.json on the data/v3-analytics branch.
 * Fetched values are checked, then written with textContent / createElement.
 */
(function () {
  "use strict";

  var FACTORY = "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0";
  var BNB_CHAIN = 56;
  var STATS_URL = "data/v3-stats.json";
  var DAILY_URL = "https://raw.githubusercontent.com/SoneVibe/Lending/data/v3-analytics/v3-analytics.json";
  var MAX_AGE = 2 * 3600 * 1000;
  var LOW_LIQ_TVL = 1000;
  var LOW_LIQ_SWAPS = 10;
  var STABLES = {
    "0x55d398326f99059ff775485246999027b3197955": 1,
    "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d": 1,
    "0xe9e7cea3dedca5984780bafc599bd69add087d56": 1,
    "0xc5f0f7b66764f6ec8c8dff7ba683102295e16409": 1,
    "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d": 1
  };
  var APR_TITLE = "Variable, not guaranteed. Based on the last 24h of fees earned by liquidity providers and the current TVL (fees × 365 ÷ TVL). It is an average over all pool liquidity: a position's own return depends on its price range and time in range.";
  var UNAVAILABLE = "Daily breakdown unavailable";

  var ui = { version: 2, sort: { key: "tvl", dir: -1 }, stats: null, daily: null, logos: {}, loading: false };

  function $(id) { return document.getElementById(id); }

  function finiteOrNull(x) {
    return x == null || (typeof x === "number" && Number.isFinite(x));
  }
  function isAddr(a) {
    return typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
  }
  function safeSymbol(symbol) {
    return typeof symbol === "string" && /^[A-Za-z0-9]{1,12}$/.test(symbol) ? symbol : "";
  }
  function feeText(fee) {
    if (!Number.isInteger(fee) || fee <= 0 || fee > 1000000) return "—";
    return (fee / 10000).toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%";
  }
  function fmtUsd(n, compact) {
    if (typeof n !== "number" || !Number.isFinite(n)) return "—";
    if (n === 0) return "$0";
    if (n > 0 && n < 0.01) return "<$0.01";
    if (compact !== false && Math.abs(n) >= 1e4) {
      return "$" + new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(n);
    }
    return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function aprText(entry) {
    if (!entry || typeof entry.feeApr !== "number" || !Number.isFinite(entry.feeApr)) return "—";
    if (typeof entry.tvlUsd !== "number" || !(entry.tvlUsd > 0)) return "—";
    if (entry.feeApr > 9999) return ">9,999%";
    return entry.feeApr.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%";
  }
  function lowLiq(entry) {
    return !!entry && typeof entry.feeApr === "number" && Number.isFinite(entry.feeApr)
      && typeof entry.tvlUsd === "number" && entry.tvlUsd > 0
      && (entry.tvlUsd < LOW_LIQ_TVL || !(entry.swaps24h >= LOW_LIQ_SWAPS));
  }
  function agoText(ts) {
    var s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 3600) return Math.max(1, Math.floor(s / 60)) + " min ago";
    if (s < 86400) return Math.floor(s / 3600) + " h ago";
    return Math.floor(s / 86400) + " d ago";
  }
  function fresh(at) {
    return typeof at === "number" && Date.now() - at <= MAX_AGE && at <= Date.now() + 600000;
  }
  function numOrNull(v) {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  function intOrNull(v) {
    return Number.isInteger(v) ? v : null;
  }

  function el(tag, props, children) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value == null) return;
        if (key === "className") node.className = value;
        else if (key === "text") node.textContent = value;
        else if (key === "title") node.title = value;
        else node.setAttribute(key, value);
      });
    }
    (children || []).forEach(function (child) { if (child) node.appendChild(child); });
    return node;
  }
  function svg(tag, props, children) {
    var node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value == null) return;
        if (key === "className") node.setAttribute("class", value);
        else if (key === "text") node.textContent = value;
        else node.setAttribute(key, value);
      });
    }
    (children || []).forEach(function (child) { if (child) node.appendChild(child); });
    return node;
  }
  function setText(id, text) {
    var node = $(id);
    if (node) node.textContent = text;
  }
  function show(id, on) {
    var node = $(id);
    if (node) node.hidden = !on;
  }

  // Same acceptance rules as docs/landing.js loadV3Stats: wrong schema, chain, or factory
  // makes the file unusable. Figures are shown only while updatedAt is under 2 hours old.
  function parseStats(json) {
    var at = Number(json && json.updatedAt) * 1000;
    var totals = json && json.totals;
    var ok = json && json.schemaVersion === 1 && json.chainId === BNB_CHAIN
      && String(json.factory || "").toLowerCase() === FACTORY.toLowerCase()
      && Number.isFinite(at) && at > 0 && at <= Date.now() + 600000
      && totals && ["tvlUsd", "volume24hUsd", "fees24hUsd", "lpFees24hUsd", "feeApr"].every(function (key) { return finiteOrNull(totals[key]); })
      && Array.isArray(json.pools) && json.pools.every(function (pool) {
        return pool && isAddr(pool.address) && finiteOrNull(pool.tvlUsd) && finiteOrNull(pool.feeApr)
          && pool.volume24h && finiteOrNull(pool.volume24h.usd)
          && pool.fees24h && finiteOrNull(pool.fees24h.usd)
          && Number.isInteger(pool.swaps24h);
      });
    if (!ok) return { status: "invalid" };
    return { status: "ok", updatedAt: at, totals: totals, pools: json.pools.slice() };
  }

  function dayNumber(day) {
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!match) return null;
    var y = Number(match[1]);
    var m = Number(match[2]);
    var d = Number(match[3]);
    var ts = Date.UTC(y, m - 1, d);
    var back = new Date(ts);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
    return ts;
  }

  function parseDailyRows(rows) {
    if (!Array.isArray(rows) || (rows.length !== 7 && rows.length !== 8)) return null;
    var out = [];
    var prev = null;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var ts = row && dayNumber(row.day);
      if (ts == null) return null;
      if (prev != null && ts !== prev + 86400000) return null;
      prev = ts;
      if (typeof row.volumeUsd !== "number" || !Number.isFinite(row.volumeUsd) || row.volumeUsd < 0) return null;
      if (typeof row.feesUsd !== "number" || !Number.isFinite(row.feesUsd) || row.feesUsd < 0) return null;
      if (!Number.isInteger(row.swaps) || row.swaps < 0) return null;
      if (typeof row.partial !== "boolean") return null;
      out.push({
        day: row.day,
        volumeUsd: row.volumeUsd,
        feesUsd: row.feesUsd,
        swaps: row.swaps,
        partial: row.partial
      });
    }
    return out;
  }

  function parseDailyFile(json) {
    var at = Number(json && json.updatedAt) * 1000;
    if (!json || json.schemaVersion !== 1 || json.chainId !== BNB_CHAIN) return { status: "invalid" };
    if (String(json.factory || "").toLowerCase() !== FACTORY.toLowerCase()) return { status: "invalid" };
    if (!Number.isFinite(at) || at <= 0 || at > Date.now() + 600000) return { status: "invalid" };
    if (json.ready !== true) return { status: "not-ready", updatedAt: at };
    var daily = parseDailyRows(json.totals && json.totals.daily);
    if (!daily) return { status: "invalid" };
    return { status: "ok", updatedAt: at, daily: daily };
  }

  function selectedChain() {
    var sel = $("networkSelect");
    if (!sel) return null;
    return /^\d+$/.test(String(sel.value || "")) ? Number(sel.value) : null;
  }
  function selectedLabel() {
    var sel = $("networkSelect");
    var opt = sel && sel.selectedOptions && sel.selectedOptions[0];
    var text = opt ? String(opt.textContent || "").trim() : "";
    return text && text !== "Loading…" ? text : "";
  }

  function moneySub(n) {
    return n == null ? "—" : fmtUsd(n, false);
  }

  function setMoney(id, n) {
    var node = $(id);
    if (!node) return;
    if (typeof n !== "number" || !Number.isFinite(n)) {
      node.textContent = "—";
      node.removeAttribute("title");
      return;
    }
    node.textContent = fmtUsd(n, true);
    node.title = fmtUsd(n, false);
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function dayLabel(day) {
    var ts = dayNumber(day);
    var date = new Date(ts);
    var weekday = date.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
    return weekday + " " + date.getUTCDate();
  }

  // Same geometry as the V2 chart in analytics.js (700× bars, gradient, last bar highlighted).
  function drawChart(rows) {
    var host = $("v3Chart");
    var totalEl = $("v3ChartTotal");
    if (!host) return;
    clearNode(host);
    var volumes = rows.map(function (row) { return row.volumeUsd; });
    var total = volumes.reduce(function (sum, value) { return sum + value; }, 0);
    if (totalEl) totalEl.textContent = fmtUsd(total, false);
    var max = Math.max.apply(Math, volumes.concat([0]));
    if (!(max > 0)) {
      host.appendChild(el("div", { className: "sv-empty-sm", text: "No swaps in the last 7 days." }));
      return;
    }
    var W = 700, H = 150, TOP = 32, gap = 14;
    var bw = (W - gap * (rows.length - 1)) / rows.length;
    var grad = svg("linearGradient", { id: "v3Bar", x1: "0", y1: "0", x2: "0", y2: "1" }, [
      svg("stop", { offset: "0%", "stop-color": "#00e0ff" }),
      svg("stop", { offset: "100%", "stop-color": "#a855f7", "stop-opacity": "0.6" })
    ]);
    var bars = rows.map(function (row, i) {
      var h = Math.max(3, (row.volumeUsd / max) * H);
      var x = i * (bw + gap);
      var y = TOP + H - h;
      var today = i === rows.length - 1;
      var label = dayLabel(row.day);
      var tip = label + ": " + fmtUsd(row.volumeUsd, false) + " · " + row.swaps + " swaps"
        + (row.partial ? " · partial day" : "");
      return svg("g", { className: today ? "sv-bar today" : "sv-bar" }, [
        svg("title", { text: tip }),
        svg("text", { className: "sv-bar-val", x: String(x + bw / 2), y: String(y - 9), "text-anchor": "middle", text: fmtUsd(row.volumeUsd, true) }),
        svg("rect", { x: String(x), y: String(y), width: String(bw), height: String(h), rx: "6", fill: "url(#v3Bar)" }),
        svg("text", { x: String(x + bw / 2), y: String(TOP + H + 24), "text-anchor": "middle", text: label })
      ]);
    });
    host.appendChild(svg("svg", {
      viewBox: "0 0 " + W + " " + (TOP + H + 32),
      role: "img",
      "aria-label": "Daily volume in USD, last 7 days"
    }, [svg("defs", null, [grad])].concat(bars)));
  }

  function showUnavailable(total) {
    var host = $("v3Chart");
    if (host) {
      clearNode(host);
      host.appendChild(el("div", { className: "sv-empty-sm", text: UNAVAILABLE }));
    }
    setText("v3ChartTotal", typeof total === "number" ? fmtUsd(total, false) : "—");
  }

  function logoFor(address) {
    var listed = ui.logos[String(address || "").toLowerCase()];
    return listed && /^icons\/[A-Za-z0-9._-]+$/.test(listed) ? listed : "icons/token.svg";
  }
  function icon(address) {
    var img = el("img", { src: logoFor(address), alt: "", width: "32", height: "32" });
    img.loading = "lazy";
    img.addEventListener("error", function () {
      if (img.dataset.fallback) return;
      img.dataset.fallback = "1";
      img.src = "icons/token.svg";
    });
    return img;
  }

  function sides(pool) {
    var t0 = pool.token0 || {};
    var t1 = pool.token1 || {};
    var a0 = String(t0.address || "").toLowerCase();
    var a1 = String(t1.address || "").toLowerCase();
    var quoteIs0 = !!STABLES[a0] && !STABLES[a1];
    var base = quoteIs0 ? t1 : t0;
    var quote = quoteIs0 ? t0 : t1;
    var baseSymbol = safeSymbol(base.symbol);
    var quoteSymbol = safeSymbol(quote.symbol);
    var baseAddr = isAddr(base.address) ? base.address : "";
    var quoteAddr = isAddr(quote.address) ? quote.address : "";
    return {
      base: baseSymbol || shortAddr(baseAddr),
      quote: quoteSymbol || shortAddr(quoteAddr),
      baseLink: baseSymbol || baseAddr,
      quoteLink: quoteSymbol || quoteAddr,
      baseAddr: baseAddr,
      quoteAddr: quoteAddr
    };
  }
  function shortAddr(address) {
    var a = String(address || "");
    return isAddr(a) ? a.slice(0, 6) + "…" + a.slice(-4) : "—";
  }
  function linkParams(side, fee) {
    var params = new URLSearchParams();
    if (side.baseLink) params.set("in", side.baseLink);
    if (side.quoteLink) params.set("out", side.quoteLink);
    if (Number.isInteger(fee) && fee > 0 && fee <= 1000000) params.set("fee", String(fee));
    return params;
  }

  function sortValue(pool, key) {
    var side = sides(pool);
    if (key === "pair") return (side.base + "/" + side.quote).toLowerCase();
    if (key === "fee") return Number.isInteger(pool.fee) ? pool.fee : null;
    if (key === "tvl") return numOrNull(pool.tvlUsd);
    if (key === "vol24") return pool.volume24h ? numOrNull(pool.volume24h.usd) : null;
    if (key === "fees24") return pool.fees24h ? numOrNull(pool.fees24h.usd) : null;
    if (key === "vol7") return pool.volume7d ? numOrNull(pool.volume7d.usd) : null;
    if (key === "apr") return (typeof pool.feeApr === "number" && pool.tvlUsd > 0) ? pool.feeApr : null;
    return null;
  }

  function renderTable(pools) {
    var body = $("v3PoolsBody");
    var table = $("v3PoolsTable");
    if (!body) return;
    if (table) {
      table.querySelectorAll("th[data-sort]").forEach(function (th) {
        var on = th.getAttribute("data-sort") === ui.sort.key;
        th.classList.toggle("sorted", on);
        if (on) th.setAttribute("data-dir", ui.sort.dir > 0 ? "asc" : "desc");
      });
    }
    clearNode(body);
    if (!pools.length) {
      body.appendChild(el("tr", null, [
        el("td", { className: "sv-empty", colspan: "8", text: "No SoneVibe DEX V3 pools in the stats file yet." })
      ]));
      return;
    }
    var rows = pools.slice().sort(function (a, b) {
      var va = sortValue(a, ui.sort.key);
      var vb = sortValue(b, ui.sort.key);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      var cmp = typeof va === "string" ? va.localeCompare(vb) : va - vb;
      return cmp * ui.sort.dir;
    });
    rows.forEach(function (pool) {
      var side = sides(pool);
      var addr = String(pool.address || "").toLowerCase();
      var pair = side.base + " / " + side.quote;
      var vol24 = pool.volume24h ? numOrNull(pool.volume24h.usd) : null;
      var fees24 = pool.fees24h ? numOrNull(pool.fees24h.usd) : null;
      var vol7 = pool.volume7d ? numOrNull(pool.volume7d.usd) : null;
      var lp = pool.fees24h ? numOrNull(pool.fees24h.lpUsd) : null;
      var swaps = intOrNull(pool.swaps24h);
      var apr = aprText(pool);
      var aprSub = apr === "—" ? "Variable, not guaranteed" : (lowLiq(pool) ? "Low liquidity — APR can change a lot. Variable, not guaranteed" : "Variable, not guaranteed");
      var swapParams = linkParams(side, pool.fee);
      var addParams = linkParams(side, pool.fee);
      addParams.set("tab", "new");
      var scan = isAddr(addr) ? "https://bscscan.com/address/" + addr : "";
      var icons = el("div", { className: "double-icon-container" }, [icon(side.baseAddr), icon(side.quoteAddr)]);
      var pairCell = el("td", { "data-label": "Pair" }, [
        el("div", { className: "sv-pair" }, [
          icons,
          el("div", null, [
            el("div", { className: "sv-strong", text: pair }),
            el("div", { className: "sv-sub", text: shortAddr(pool.address) })
          ])
        ])
      ]);
      var actions = el("td", { className: "sv-actions", "data-label": "" });
      var swapLink = el("a", { className: "btn-ghost btn-xs", href: "v3.html?" + swapParams.toString(), text: "Swap" });
      swapLink.setAttribute("aria-label", "Swap " + pair + " on SoneVibe DEX V3");
      var addLink = el("a", { className: "btn-primary btn-xs", href: "v3.html?" + addParams.toString(), text: "Add" });
      addLink.setAttribute("aria-label", "Add liquidity to " + pair + " " + feeText(pool.fee) + " on SoneVibe DEX V3");
      actions.appendChild(swapLink);
      actions.appendChild(addLink);
      if (scan) {
        var ext = el("a", { className: "btn-ghost btn-xs", href: scan, text: "↗" });
        ext.target = "_blank";
        ext.rel = "noopener noreferrer";
        ext.setAttribute("aria-label", "View " + pair + " pool contract on BscScan");
        actions.appendChild(ext);
      }
      body.appendChild(el("tr", null, [
        pairCell,
        el("td", { "data-label": "Fee tier", text: feeText(pool.fee) }),
        el("td", { "data-label": "TVL" }, [el("div", { className: "sv-strong", text: fmtUsd(numOrNull(pool.tvlUsd), true) })]),
        el("td", { "data-label": "Volume 24h" }, [
          el("div", { className: "sv-strong", text: fmtUsd(vol24, true) }),
          el("div", { className: "sv-sub", text: swaps == null ? "—" : swaps.toLocaleString("en-US") + " swaps" })
        ]),
        el("td", { "data-label": "Fees 24h" }, [
          el("div", { className: "sv-strong", text: fmtUsd(fees24, true) }),
          el("div", { className: "sv-sub", text: lp == null ? "\u00a0" : "LP share " + fmtUsd(lp, true) })
        ]),
        el("td", { "data-label": "Volume 7d", text: fmtUsd(vol7, true) }),
        el("td", { "data-label": "APR", title: APR_TITLE }, [
          el("div", { className: "sv-strong", text: apr, title: APR_TITLE }),
          el("div", { className: lowLiq(pool) ? "sv-sub sv-warn" : "sv-sub", text: aprSub })
        ]),
        actions
      ]));
    });
  }

  function renderStats() {
    var stats = ui.stats;
    var ready = stats && stats.status === "ok" && fresh(stats.updatedAt);
    var totals = ready ? stats.totals : null;
    ["v3hTvl", "v3hVol", "v3hFees", "v3hVol7", "v3hFees7", "v3hApr"].forEach(function (id) {
      var node = $(id);
      if (node) node.removeAttribute("title");
    });
    if (!ready) {
      ["v3hTvl", "v3hVol", "v3hFees", "v3hVol7", "v3hFees7", "v3hApr"].forEach(function (id) { setText(id, "—"); });
      ["v3hTvlSub", "v3hVolSub", "v3hFeesSub", "v3hVol7Sub", "v3hFees7Sub"].forEach(function (id) { setText(id, "\u00a0"); });
      setText("v3hAprSub", "Variable, not guaranteed");
      renderTable([]);
      var body = $("v3PoolsBody");
      if (body) {
        clearNode(body);
        body.appendChild(el("tr", null, [
          el("td", {
            className: "sv-empty",
            colspan: "8",
            text: stats && stats.status === "ok"
              ? "Figures are hidden because the stats file is more than 2 hours old."
              : "SoneVibe DEX V3 figures are unavailable right now."
          })
        ]));
      }
      return;
    }
    var priced = intOrNull(totals.pricedPools);
    var poolCount = intOrNull(totals.pools);
    var swaps24 = intOrNull(totals.swaps24h);
    var swaps7 = intOrNull(totals.swaps7d);
    setMoney("v3hTvl", numOrNull(totals.tvlUsd));
    setText("v3hTvlSub", priced != null && poolCount != null ? priced + " of " + poolCount + " pools priced" : "BNB Chain");
    setMoney("v3hVol", numOrNull(totals.volume24hUsd));
    setText("v3hVolSub", swaps24 == null ? "Last 24 hours" : swaps24.toLocaleString("en-US") + " swaps");
    setMoney("v3hFees", numOrNull(totals.fees24hUsd));
    setText("v3hFeesSub", numOrNull(totals.lpFees24hUsd) == null ? "Swap volume × fee tier" : "LP share " + fmtUsd(totals.lpFees24hUsd, true));
    setMoney("v3hVol7", numOrNull(totals.volume7dUsd));
    setText("v3hVol7Sub", swaps7 == null ? "Last 7 days" : swaps7.toLocaleString("en-US") + " swaps");
    setMoney("v3hFees7", numOrNull(totals.fees7dUsd));
    setText("v3hFees7Sub", numOrNull(totals.lpFees7dUsd) == null ? "Input × fee tier" : "LP share " + fmtUsd(totals.lpFees7dUsd, true));
    setText("v3hApr", aprText(totals));
    setText("v3hAprSub", lowLiq(totals) ? "Low liquidity — APR can change a lot. Variable, not guaranteed" : "Variable, not guaranteed");
    var aprNode = $("v3hApr");
    if (aprNode) aprNode.title = APR_TITLE;
    renderTable(stats.pools);
  }

  function renderDaily() {
    var stats = ui.stats;
    var statsReady = stats && stats.status === "ok" && fresh(stats.updatedAt);
    var fallback = statsReady ? numOrNull(stats.totals.volume7dUsd) : null;
    var daily = ui.daily;
    if (daily && daily.status === "ok" && fresh(daily.updatedAt) && daily.daily) {
      drawChart(daily.daily);
      return;
    }
    showUnavailable(fallback);
  }

  function render() {
    var chain = selectedChain();
    var v3 = ui.version === 3;
    document.body.classList.toggle("an-v3-on", v3);
    var topline = $("anV3Topline");
    if (topline) topline.hidden = !v3;
    if (!v3) return;
    if (chain == null) {
      setText("anV3Status", "SoneVibe DEX V3");
      setText("anV3Note", "Checking the selected network…");
      $("anV3Note").classList.remove("stale");
      show("anV3Metrics", false);
      show("anV3Mid", false);
      show("anV3PoolsSec", false);
      return;
    }
    if (chain !== BNB_CHAIN) {
      var label = selectedLabel();
      setText("anV3Status", "SoneVibe DEX V3 is on BNB Chain only");
      setText("anV3Note", "SoneVibe DEX V3 is on BNB Chain only." + (label ? " This page is showing " + label + "." : ""));
      $("anV3Note").classList.add("stale");
      show("anV3Metrics", false);
      show("anV3Mid", false);
      show("anV3PoolsSec", false);
      return;
    }
    show("anV3Metrics", true);
    show("anV3Mid", true);
    show("anV3PoolsSec", true);
    if (!ui.stats) {
      setText("anV3Status", "Reading SoneVibe DEX V3 stats…");
      setText("anV3Note", "");
      loadFiles();
      return;
    }
    var statsReady = ui.stats.status === "ok" && fresh(ui.stats.updatedAt);
    var dailyReady = ui.daily && ui.daily.status === "ok" && fresh(ui.daily.updatedAt);
    if (!statsReady) {
      $("anV3Note").classList.add("stale");
      setText("anV3Note", ui.stats.status === "ok"
        ? "SoneVibe DEX V3 figures are hidden: they were last updated " + agoText(ui.stats.updatedAt) + " and are shown only while less than 2 hours old."
        : "SoneVibe DEX V3 figures are unavailable right now.");
      setText("anV3Status", "SoneVibe DEX V3 · figures hidden");
    } else {
      $("anV3Note").classList.remove("stale");
      var age = "Updated " + agoText(ui.stats.updatedAt);
      setText("anV3Note", age + " from BNB Chain. Fee APR is variable, not guaranteed."
        + (dailyReady ? "" : " " + UNAVAILABLE + "."));
      setText("anV3Status", "SoneVibe DEX V3 · BNB Chain · " + age);
    }
    renderStats();
    renderDaily();
  }

  function loadFiles() {
    if (ui.loading) return;
    ui.loading = true;
    Promise.all([
      fetch(STATS_URL, { cache: "no-cache" }).then(function (res) {
        if (!res.ok) throw new Error("stats HTTP " + res.status);
        return res.json();
      }).then(parseStats).catch(function () { return { status: "missing" }; }),
      fetch(DAILY_URL, { cache: "no-cache", mode: "cors" }).then(function (res) {
        if (!res.ok) throw new Error("daily HTTP " + res.status);
        return res.json();
      }).then(parseDailyFile).catch(function () { return { status: "missing" }; }),
      ui.logosReady || fetch("token-list.json").then(function (res) { return res.ok ? res.json() : { tokens: [] }; }).then(function (json) {
        (json.tokens || []).forEach(function (token) {
          if (Number(token.chainId) === BNB_CHAIN && isAddr(token.address) && typeof token.logoURI === "string" && /^icons\/[A-Za-z0-9._-]+$/.test(token.logoURI)) {
            ui.logos[token.address.toLowerCase()] = token.logoURI;
          }
        });
        ui.logosReady = true;
      }).catch(function () { ui.logosReady = true; })
    ]).then(function (result) {
      ui.stats = result[0];
      ui.daily = result[1];
    }).finally(function () {
      ui.loading = false;
      render();
    });
  }

  function setVersion(version, push) {
    var isV3 = version === 3;
    ui.version = isV3 ? 3 : 2;
    var v2 = $("anV2");
    var v3 = $("anV3");
    var v2Panel = $("anV2Panel");
    var v3Panel = $("anV3Panel");
    if (v2Panel) v2Panel.hidden = isV3;
    if (v3Panel) v3Panel.hidden = !isV3;
    [v2, v3].forEach(function (button, index) {
      if (!button) return;
      var on = isV3 ? index === 1 : index === 0;
      button.classList.toggle("active", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
      button.tabIndex = on ? 0 : -1;
    });
    if (push) {
      var url = new URL(location.href);
      if (isV3) url.searchParams.set("v", "3");
      else url.searchParams.delete("v");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    render();
  }

  function init() {
    var v2 = $("anV2");
    var v3 = $("anV3");
    var list = $("anVersion");
    if (!v2 || !v3 || !list || !$("anV3Panel")) return;
    v2.addEventListener("click", function () { setVersion(2, true); });
    v3.addEventListener("click", function () { setVersion(3, true); });
    list.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      var next = document.activeElement === v2 ? v3 : v2;
      next.focus();
      next.click();
    });
    var table = $("v3PoolsTable");
    if (table) {
      table.addEventListener("click", function (event) {
        var th = event.target.closest("th[data-sort]");
        if (!th) return;
        var key = th.getAttribute("data-sort");
        if (ui.sort.key === key) ui.sort.dir = -ui.sort.dir;
        else ui.sort = { key: key, dir: key === "pair" ? 1 : -1 };
        render();
      });
    }
    var refresh = $("anV3Refresh");
    if (refresh) refresh.addEventListener("click", function () { ui.stats = null; ui.daily = null; render(); });
    var sel = $("networkSelect");
    if (sel) {
      sel.addEventListener("change", render);
      new MutationObserver(render).observe(sel, { childList: true });
    }
    var tries = 0;
    (function watch() {
      render();
      if (selectedChain() == null && tries++ < 40) setTimeout(watch, 100);
    })();
    if (new URLSearchParams(location.search).get("v") === "3") setVersion(3, false);
    setInterval(function () {
      if (document.hidden || selectedChain() !== BNB_CHAIN) return;
      ui.stats = null;
      ui.daily = null;
      if (ui.version === 3) render();
      else loadFiles();
    }, 5 * 60 * 1000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
