/* SoneVibe — V2 | V3 switch on the Liquidity Pools page.
 * V2 keeps the existing add/remove card (pools.js) untouched. V3 is a read-only list of
 * SoneVibe DEX V3 pools that links to v3.html for swaps and positions: no V3 transaction
 * code lives on this page. Pools and liquidity are read live from BNB Chain (same rules as
 * Home and the V3 page). 24h volume comes from data/v3-stats.json. Figures older than
 * 2 hours are shown as delayed. Fee APR is shown only while that file is less than 2 hours old. */
(function () {
  'use strict';

  const RPCS = ['https://bsc-dataseed.bnbchain.org', 'https://bsc-rpc.publicnode.com'];
  const READ_TIMEOUT = 12000;
  const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
  const STATS_MAX_AGE = 2 * 3600e3;
  const LOW_LIQ_TVL = 1000;
  const LOW_LIQ_SWAPS = 10;
  const V3 = {
    chainId: 56,
    factory: '0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0',
    fees: [10, 50, 500, 2500, 3000, 10000],
    usdt: '0x55d398326f99059ff775485246999027b3197955',
    wbnb: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',
    stables: [
      '0x55d398326f99059ff775485246999027b3197955', // USDT
      '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', // USDC
      '0xe9e7cea3dedca5984780bafc599bd69add087d56', // BUSD
      '0xc5f0f7b66764f6ec8c8dff7ba683102295e16409', // FDUSD
      '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d', // USD1
      '0x1af3f329e8be154074d8769d1ffa4ee058b1dbc3', // DAI
    ],
  };

  let TVL_METHOD = '';
  const valuationReady = Promise.all([import('./v3/valuation.js'), import('./v3/chains.js')]).then(([valuation, chains]) => {
    window.__poolTvl = valuation.poolTvl;
    TVL_METHOD = valuation.TVL_METHOD;
    V3.tvlAnchors = (chains.CHAINS.bnb.tvlAnchors || []).map((a) => a.toLowerCase());
  }).catch(() => {});

  function usePublishedPool(published, method) {
    return !!(published && method && published.tvlMethod === method);
  }

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
  const finiteOrNull = (x) => x == null || (typeof x === 'number' && Number.isFinite(x));

  function fmtUsd(n) {
    if (n == null || !isFinite(n)) return '—';
    if (n === 0) return '$0';
    if (n < 0.01) return '<$0.01';
    if (n >= 1e4) return '$' + new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(n);
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtNum(n) {
    if (!isFinite(n) || n <= 0) return '—';
    if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
    return n.toLocaleString('en-US', { maximumSignificantDigits: 4 });
  }
  const feeText = (fee) => `${(fee / 10000).toLocaleString('en-US', { maximumFractionDigits: 3 })}%`;
  function agoText(ts) {
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 3600) return `${Math.max(1, Math.floor(s / 60))} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
  }
  // Local date/time of the file's own updatedAt, not the fetch time.
  function asOfText(ts) {
    return new Date(ts).toLocaleString('en-US', {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });
  }

  // ---------- reads ----------
  let I = null;
  const iface = () => I || (I = {
    multicall: new ethers.Interface(['function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])']),
    erc20: new ethers.Interface(['function balanceOf(address) view returns (uint256)']),
    factory: new ethers.Interface(['function getPool(address, address, uint24) view returns (address)']),
    pool: new ethers.Interface(['function slot0() view returns (uint160, int24, uint16, uint16, uint16, uint8, bool)', 'function liquidity() view returns (uint128)']),
  });

  async function rpcCall(url, method, params) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), READ_TIMEOUT);
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || 'RPC error');
      if (json.result == null) throw new Error('Empty RPC result');
      return json.result;
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'timeout' : e.message);
    } finally {
      clearTimeout(timer);
    }
  }
  async function ethCall(to, data) {
    let last;
    for (const url of RPCS) {
      try { return await rpcCall(url, 'eth_call', [{ to, data }, 'latest']); } catch (e) { last = e; }
    }
    throw last;
  }
  async function multicall(calls) {
    if (!calls.length) return [];
    const { multicall: mc } = iface();
    const raw = await ethCall(MULTICALL3, mc.encodeFunctionData('aggregate3', [calls.map((c) => ({
      target: c.target, allowFailure: true, callData: c.iface.encodeFunctionData(c.fn, c.args || []),
    }))]));
    const [results] = mc.decodeFunctionResult('aggregate3', raw);
    return results.map((r, i) => {
      if (!r.success || r.returnData === '0x') return null;
      try { return calls[i].iface.decodeFunctionResult(calls[i].fn, r.returnData); } catch (e) { return null; }
    });
  }

  // Same pool discovery and USD rules as Home (landing.js): stablecoins at $1, WBNB from the
  // V3 USDT/WBNB 0.05% pool, other tokens from their deepest V3 pool against USDT or WBNB.
  async function scanPools() {
    const list = await fetch('token-list.json').then((r) => (r.ok ? r.json() : { tokens: [] }));
    const seen = new Set();
    const tokens = (list.tokens || []).filter((t) => Number(t.chainId) === V3.chainId && isAddr(t.address))
      .map((t) => ({ address: t.address.toLowerCase(), decimals: Number(t.decimals), symbol: String(t.symbol).slice(0, 12), logo: t.logoURI || 'icons/token.svg' }))
      .filter((t) => !seen.has(t.address) && seen.add(t.address));
    const { factory, pool, erc20 } = iface();
    const reqs = [];
    tokens.forEach((a, i) => tokens.slice(i + 1).forEach((b) => V3.fees.forEach((fee) => {
      const [t0, t1] = a.address < b.address ? [a, b] : [b, a];
      reqs.push({ t0, t1, fee });
    })));
    const found = await multicall(reqs.map((r) => ({ target: V3.factory, iface: factory, fn: 'getPool', args: [r.t0.address, r.t1.address, r.fee] })));
    if (found.length && found.every((r) => !r)) throw new Error('V3 factory.getPool() failed');
    const pools = reqs.map((r, i) => ({ ...r, address: found[i] && found[i][0] })).filter((p) => p.address && p.address !== ethers.ZeroAddress);
    const reads = await multicall(pools.flatMap((p) => [
      { target: p.address, iface: pool, fn: 'slot0' },
      { target: p.address, iface: pool, fn: 'liquidity' },
      { target: p.t0.address, iface: erc20, fn: 'balanceOf', args: [p.address] },
      { target: p.t1.address, iface: erc20, fn: 'balanceOf', args: [p.address] },
    ]));
    const live = pools.map((p, i) => {
      const [s, l, b0, b1] = reads.slice(i * 4, i * 4 + 4);
      if (!s || !l || !b0 || !b1 || s[0] === 0n) return null;
      const sq = Number(s[0]) / 2 ** 96;
      return {
        ...p, liq: l[0], spot: sq * sq * 10 ** (p.t0.decimals - p.t1.decimals),
        a0: parseFloat(ethers.formatUnits(b0[0], p.t0.decimals)), a1: parseFloat(ethers.formatUnits(b1[0], p.t1.decimals)),
      };
    }).filter(Boolean);

    const usd = {};
    V3.stables.forEach((a) => { usd[a] = 1; });
    const ref = live.find((p) => p.fee === 500 && p.t0.address === V3.usdt && p.t1.address === V3.wbnb && p.liq > 0n);
    if (ref && ref.spot > 0) usd[V3.wbnb] = 1 / ref.spot;
    const bases = { [V3.usdt]: 1 };
    if (usd[V3.wbnb]) bases[V3.wbnb] = usd[V3.wbnb];
    const best = {};
    live.forEach((p) => {
      if (p.liq === 0n) return;
      [[p.t0.address, p.t1.address, p.spot], [p.t1.address, p.t0.address, 1 / p.spot]].forEach(([tok, base, basePerTok]) => {
        if (!bases[base] || usd[tok] !== undefined) return;
        if (!best[tok] || p.liq > best[tok].liq) best[tok] = { liq: p.liq, price: basePerTok * bases[base] };
      });
    });
    Object.entries(best).forEach(([k, b]) => { if (isFinite(b.price) && b.price > 0) usd[k] = b.price; });

    const out = [];
    live.forEach((p) => {
      let p0 = usd[p.t0.address], p1 = usd[p.t1.address];
      if (p0 == null && p1 != null) p0 = p.spot * p1;
      if (p1 == null && p0 != null) p1 = p0 / p.spot;
      let v = null;
      if (window.__poolTvl) {
        const anchors = V3.stables.concat([V3.wbnb]).concat(V3.tvlAnchors || []);
        const anchorSet = new Set(anchors.map((a) => a.toLowerCase()));
        const valued = window.__poolTvl({
          chainId: V3.chainId,
          token0: p.t0.address, token1: p.t1.address,
          amount0: p.a0, amount1: p.a1,
          price0: p0, price1: p1,
          source0: anchorSet.has(p.t0.address) ? 'anchor' : 'pool-spot',
          source1: anchorSet.has(p.t1.address) ? 'anchor' : 'pool-spot',
          poolAddress: p.address, anchors
        });
        if (valued && isFinite(valued.usd)) v = valued.usd;
        p.ownToken = valued && valued.excludedOwnToken;
      }
      const priced = isFinite(v) && v >= 0;
      if (p.liq === 0n && !(priced && v >= 0.01)) return;
      const quoteIs0 = V3.stables.includes(p.t0.address) && !V3.stables.includes(p.t1.address);
      const [b, q] = quoteIs0 ? [p.t1, p.t0] : [p.t0, p.t1];
      out.push({
        address: p.address.toLowerCase(), fee: p.fee, tvl: priced ? v : null, inRange: p.liq > 0n,
        base: b.symbol, quote: q.symbol, icons: [b.logo, q.logo], price: quoteIs0 ? 1 / p.spot : p.spot,
        ownToken: p.ownToken, tokens: [p.t0, p.t1],
      });
    });
    out.sort((a, b) => (b.tvl || 0) - (a.tvl || 0));
    return out;
  }

  // Same checks as the V3 page: wrong schema, chain, factory or updatedAt = unusable.
  // updatedAt must be a finite number > 0 and at most 10 minutes ahead of now.
  async function loadStats() {
    try {
      const res = await fetch('data/v3-stats.json', { cache: 'no-cache' });
      if (!res.ok) return { status: 'missing' };
      const j = await res.json();
      const at = Number(j && j.updatedAt) * 1000;
      const ok = j && j.schemaVersion === 1 && j.chainId === 56 && String(j.factory || '').toLowerCase() === V3.factory.toLowerCase()
        && Number.isFinite(at) && at > 0 && at <= Date.now() + 600e3
        && Array.isArray(j.pools) && j.pools.every((p) => p && isAddr(p.address) && finiteOrNull(p.tvlUsd) && finiteOrNull(p.feeApr)
          && p.volume24h && finiteOrNull(p.volume24h.usd) && Number.isInteger(p.swaps24h));
      if (!ok) return { status: 'invalid' };
      return { status: 'ok', updatedAt: at, pools: Object.fromEntries(j.pools.map((p) => [p.address.toLowerCase(), p])) };
    } catch (e) {
      return { status: 'missing' };
    }
  }
  // Real fee APR (LP fees 24h × 365 ÷ TVL); "—" only when it cannot be computed.
  const aprOk = (e) => !!e && typeof e.feeApr === 'number' && Number.isFinite(e.feeApr) && typeof e.tvlUsd === 'number' && e.tvlUsd > 0;
  function aprText(e) {
    if (!aprOk(e)) return '—';
    return e.feeApr > 9999 ? '>9,999%' : `${e.feeApr.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  }
  const lowLiq = (e) => aprOk(e) && (e.tvlUsd < LOW_LIQ_TVL || !(e.swaps24h >= LOW_LIQ_SWAPS));
  const LOW_LIQ_TEXT = 'Low liquidity — APR can change a lot';
  const APR_TITLE = 'Variable, not guaranteed. Based on the last 24h of fees earned by liquidity providers and the current TVL (fees × 365 ÷ TVL). It is an average over all pool liquidity: a position\'s own return depends on its price range and time in range.';

  // ---------- render ----------
  let loaded = false;
  let loading = null;

  function link(params) {
    return 'v3.html?' + new URLSearchParams(params).toString();
  }

  function renderPools(pools, stats) {
    const fresh = stats.status === 'ok' && Date.now() - stats.updatedAt <= STATS_MAX_AGE;
    const delayed = stats.status === 'ok' && !fresh;
    if (fresh) {
      pools.forEach((p) => {
        const published = stats.pools[p.address];
        if (!usePublishedPool(published, TVL_METHOD)) return;
        if (typeof published.tvlUsd === 'number' && Number.isFinite(published.tvlUsd)) p.tvl = published.tvlUsd;
        if (published.ownToken) p.ownToken = published.ownToken;
      });
    }
    const note = $('v3pNote');
    note.classList.toggle('stale', !fresh);
    note.textContent = fresh
      ? `Liquidity and prices are read live from BNB Chain. 24h volume and fee APR updated ${agoText(stats.updatedAt)}.`
      : delayed
        ? `Liquidity and prices are read live from BNB Chain. Figures older than 2 hours are shown as delayed. Last 24h as of ${asOfText(stats.updatedAt)} · delayed, updating. Fee APR is hidden. Fee APR is variable, not guaranteed.`
        : 'Liquidity and prices are read live from BNB Chain. Data unavailable. 24h volume and fee APR are hidden.';

    const body = $('v3pList');
    if (!pools.length) {
      body.innerHTML = '<div class="v3p-empty">No SoneVibe DEX V3 pools with liquidity yet. Be the first to create a position.</div>';
      return;
    }
    body.innerHTML = pools.map((p) => {
      const s = fresh ? stats.pools[p.address] : null;
      const last = delayed ? stats.pools[p.address] : null;
      const vol = s
        ? fmtUsd(s.volume24h.usd)
        : last
          ? `${esc(fmtUsd(last.volume24h.usd))}<br><small>delayed, updating</small>`
          : '—';
      const pair = `${p.base} / ${p.quote}`;
      const params = { in: p.base, out: p.quote, fee: String(p.fee) };
      return `<article class="v3p-row">
        <div class="v3p-head">
          <span class="v3p-icons" aria-hidden="true"><img src="${esc(p.icons[0])}" alt="" width="28" height="28" loading="lazy" onerror="this.src='icons/token.svg'"><img src="${esc(p.icons[1])}" alt="" width="28" height="28" loading="lazy" onerror="this.src='icons/token.svg'"></span>
          <span class="v3p-pair"><b>${esc(pair)}</b><span class="v3p-fee">${feeText(p.fee)} fee tier</span></span>
          <a class="v3p-addr" href="https://bscscan.com/address/${esc(p.address)}" target="_blank" rel="noopener noreferrer" title="View pool contract on BscScan" aria-label="View ${esc(pair)} pool contract on BscScan">↗</a>
        </div>
        <dl class="v3p-stats">
          <div><dt>Price</dt><dd>${fmtNum(p.price)} <small>${esc(p.quote)}</small></dd></div>
          <div><dt>Liquidity</dt><dd>${fmtUsd(p.tvl)}${ownTokenHtml(p)}</dd></div>
          <div><dt>Volume 24h</dt><dd>${vol}</dd></div>
          <div><dt title="${esc(APR_TITLE)}">Fee APR 24h</dt><dd><span title="${esc(APR_TITLE)}">${s ? aprText(s) : '—'}</span>${lowLiq(s) ? `<span class="v3c-low">${LOW_LIQ_TEXT}</span>` : ''}${s ? `<button type="button" class="v3c-btn v3p-calc" data-v3-calc="${esc(p.address)}" aria-label="Estimate fees for ${esc(pair)} ${feeText(p.fee)}">Calculator</button>` : ''}</dd></div>
        </dl>
        <div class="v3p-go">
          <a class="btn-ghost v3p-btn" href="${link(params)}" aria-label="Swap ${esc(pair)} on SoneVibe DEX V3">Swap</a>
          <a class="btn-primary v3p-btn" href="${link({ tab: 'new', ...params })}" aria-label="Add liquidity to ${esc(pair)} ${feeText(p.fee)} on SoneVibe DEX V3">Add liquidity</a>
        </div>
      </article>`;
    }).join('');
  }

  function ownTokenHtml(p) {
    const rows = Array.isArray(p.ownToken) ? p.ownToken : p.ownToken ? [p.ownToken] : [];
    return rows.map((row) => {
      if (!row || typeof row !== 'object') return '';
      const amount = Number(row.amount);
      if (!isFinite(amount)) return '';
      const compact = amount >= 1e6 ? (Math.floor(amount / 1e6 * 100) / 100).toFixed(2) + 'M' : (Math.floor(amount * 100) / 100).toFixed(2);
      const token = (p.tokens || []).find((t) => t.address === String(row.address || '').toLowerCase());
      const symbol = token ? token.symbol : '';
      if (!symbol) return '';
      return `<details><summary>${esc(compact + ' ' + symbol + ' in pool · our own token, not in TVL')}</summary><small>Priced only by this pool. The launch LP position is held by 0x…dEaD and can't be withdrawn. Anyone can still trade against it. Not cash or an independent valuation.</small></details>`;
    }).join('');
  }

  function load() {
    if (loaded || loading) return loading;
    const body = $('v3pList');
    body.innerHTML = '<div class="v3p-empty" role="status">Reading SoneVibe DEX V3 pools from BNB Chain…</div>';
    loading = valuationReady.then(() => Promise.all([scanPools(), loadStats()]))
      .then(([pools, stats]) => { renderPools(pools, stats); loaded = true; })
      .catch((e) => {
        console.warn('[pools] SoneVibe DEX V3 pools unavailable', e);
        body.innerHTML = '<div class="v3p-empty">Couldn’t read the V3 pools right now. <button type="button" class="v3p-retry" id="v3pRetry">Try again</button> or <a href="v3.html?tab=pools">open SoneVibe DEX V3</a>.</div>';
        $('v3pRetry').addEventListener('click', load);
      })
      .finally(() => { loading = null; });
    return loading;
  }

  const SUBTITLE = {
    2: 'Provide liquidity and earn 5/6 of the 0.25% fee on every swap',
    3: 'Concentrated liquidity on SoneVibe DEX V3: choose a price range and a fee tier',
  };

  function setVersion(v, push) {
    const isV3 = v === 3;
    const v2Card = $('plV2Panel');
    if (v2Card) v2Card.hidden = isV3;
    $('v3View').hidden = !isV3;
    ['plV2', 'plV3'].forEach((id) => {
      const on = (id === 'plV3') === isV3;
      $(id).classList.toggle('active', on);
      $(id).setAttribute('aria-selected', String(on));
      $(id).tabIndex = on ? 0 : -1;
    });
    const sub = $('plSubtitle');
    if (sub) sub.textContent = SUBTITLE[isV3 ? 3 : 2];
    if (push) {
      const u = new URL(location.href);
      if (isV3) u.searchParams.set('v', '3'); else u.searchParams.delete('v');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
    if (isV3) load();
  }

  function init() {
    const v2 = $('plV2'), v3 = $('plV3');
    if (!v2 || !v3 || !$('v3View')) return;
    v2.addEventListener('click', () => setVersion(2, true));
    v3.addEventListener('click', () => setVersion(3, true));
    $('plVersion').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const next = document.activeElement === v2 ? v3 : v2;
      next.focus();
      next.click();
    });
    if (new URLSearchParams(location.search).get('v') === '3') setVersion(3, false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
