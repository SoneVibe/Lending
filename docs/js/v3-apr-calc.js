/*
 * SoneVibe DEX V3 fee calculator (shared by Home, Liquidity Pools and the V3 page).
 *
 * Opens from any element with data-v3-calc="<pool address>". The script tag names the network with
 * data-manifest="deployments/<network>.json" (default BNB Chain). That file gives the factory and the
 * stats file; a stats file for another chain or factory is rejected. No estimate is shown when either
 * file is missing or invalid, or when the stats are older than 2 hours.
 *
 * Models (all use the last 24h of fees earned by liquidity providers):
 *  - Pool average: fees × deposit ÷ (pool TVL + deposit). Your share of everything the pool holds.
 *  - Price range:  fees × L_you ÷ (L_active + L_you). L_you is the liquidity your deposit buys in the
 *    chosen range at the current price; L_active is the pool's in-range liquidity (slot0 snapshot).
 *    Assumes the price stays inside your range and active liquidity stays as now.
 */
(function () {
  'use strict';

  const DEPLOYMENT_URL = (document.currentScript && document.currentScript.dataset.manifest) || 'deployments/bsc.json';
  const MAX_AGE = 2 * 3600e3;
  const MAX_DEPOSIT = 1e9;
  const MAX_TICK = 887272;
  const RANGES = [
    { id: 'avg', label: 'Pool average' },
    { id: 'full', label: 'Full range' },
    { id: '0.5', label: '±50%' },
    { id: '0.2', label: '±20%' },
    { id: '0.1', label: '±10%' },
  ];

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  const isAddr = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a);

  function fmtUsd(v) {
    if (!num(v)) return '—';
    if (v === 0) return '$0.00';
    if (v < 0.0001) return '<$0.0001';
    if (v < 1) return '$' + v.toLocaleString('en-US', { maximumSignificantDigits: 2 });
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtApr(pct) {
    if (!num(pct)) return '—';
    if (pct > 9999) return '>9,999%';
    return pct.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
  }
  function agoText(ts) {
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 3600) return `${Math.max(1, Math.floor(s / 60))} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
  }

  // ---------- stats file ----------
  let statsPromise = null;
  const REQUIRED = ['UniswapV3Factory', 'SwapRouter', 'NonfungiblePositionManager', 'QuoterV2', 'WETH9'];
  function deploymentSpec(j) {
    const contracts = (j && j.contracts) || {};
    if (!j || j.status === 'pre-deploy' || !Number.isInteger(j.chainId)) return null;
    if (!REQUIRED.every((k) => isAddr(contracts[k]) && !/^0x0{40}$/i.test(contracts[k]))) return null;
    if (!/^data\/v3-stats[a-z-]*\.json$/.test(String(j.stats))) return null;
    return { factory: contracts.UniswapV3Factory, statsUrl: j.stats, chainId: j.chainId };
  }
  function loadStats() {
    if (!statsPromise) {
      statsPromise = fetch(DEPLOYMENT_URL, { cache: 'no-cache' })
        .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(async (deploy) => {
          const spec = deploymentSpec(deploy);
          if (!spec) return { status: 'missing' };
          const catalog = await fetch('api/v1/networks.json', { cache: 'no-cache' })
            .then((r) => r.ok ? r.json() : null).catch(() => null);
          const sources = catalog && catalog.sources;
          if (Array.isArray(sources) && sources.length) {
            const row = sources.find((entry) => entry.chainId === spec.chainId);
            if (!row || row.status === 'missing') return { status: 'missing' };
          }
          const res = await fetch(spec.statsUrl, { cache: 'no-cache' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return parseStats(await res.json(), spec);
        })
        .catch(() => ({ status: 'missing' }));
    }
    return statsPromise;
  }
  function parseStats(j, spec) {
    const at = Number(j && j.updatedAt) * 1000;
    if (!j || j.schemaVersion !== 1 || j.chainId !== spec.chainId || String(j.factory || '').toLowerCase() !== spec.factory.toLowerCase()
      || !Number.isFinite(at) || at <= 0 || at > Date.now() + 600e3 || !Array.isArray(j.pools)) return { status: 'invalid' };
    const pools = j.pools.filter((p) => p && isAddr(p.address) && num(p.tvlUsd) && p.tvlUsd > 0 && p.fees24h && num(p.fees24h.lpUsd)
      && p.fees24h.lpUsd >= 0 && Number.isInteger(p.swaps24h) && p.token0 && p.token1);
    return { status: 'ok', updatedAt: at, pools };
  }

  // ---------- math ----------
  // USD value of one unit of liquidity in [sa, sb] at the current sqrt price (all as plain floats).
  function usdPerLiquidity(p, sp, sa, sb) {
    const s = Math.min(Math.max(sp, sa), sb);
    const a0 = (sb - s) / (s * sb);
    const a1 = s - sa;
    return a0 / 10 ** p.token0.decimals * p.token0.usd + a1 / 10 ** p.token1.decimals * p.token1.usd;
  }
  function rangeInputs(p) {
    const sp = Number(p.sqrtPriceX96) / 2 ** 96;
    const L = Number(p.liquidity);
    const ok = num(sp) && sp > 0 && num(L) && L > 0 && Number.isInteger(p.tickSpacing) && p.tickSpacing > 0
      && num(p.token0.usd) && p.token0.usd > 0 && num(p.token1.usd) && p.token1.usd > 0
      && Number.isInteger(p.token0.decimals) && Number.isInteger(p.token1.decimals);
    return ok ? { sp, L } : null;
  }
  function estimate(p, deposit, rangeId) {
    const fees = p.fees24h.lpUsd;
    if (rangeId === 'avg') {
      const perDay = fees * deposit / (p.tvlUsd + deposit);
      return { perDay, factor: null };
    }
    const r = rangeInputs(p);
    if (!r) return null;
    const maxTick = Math.floor(MAX_TICK / p.tickSpacing) * p.tickSpacing;
    const fullA = Math.sqrt(1.0001 ** -maxTick);
    const fullB = 1 / fullA;
    const full = usdPerLiquidity(p, r.sp, fullA, fullB);
    let per = full;
    if (rangeId !== 'full') {
      const x = Number(rangeId);
      per = usdPerLiquidity(p, r.sp, r.sp * Math.sqrt(1 - x), r.sp * Math.sqrt(1 + x));
    }
    if (!num(per) || per <= 0 || !num(full) || full <= 0) return null;
    const mine = deposit / per;
    return { perDay: fees * mine / (r.L + mine), factor: full / per };
  }

  // ---------- modal ----------
  let modal = null;
  let lastFocus = null;
  const st = { pools: [], addr: null, range: 'avg', stats: null };

  function build() {
    modal = document.createElement('div');
    modal.id = 'v3CalcModal';
    modal.className = 'modal-overlay v3c-overlay';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'v3cTitle');
    modal.innerHTML = `
      <div class="modal-card v3c-card">
        <div class="modal-header">
          <h2 class="modal-title" id="v3cTitle">V3 fee calculator</h2>
          <button type="button" class="btn-close" data-v3c-close aria-label="Close">×</button>
        </div>
        <div id="v3cBody"></div>
      </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal || e.target.closest('[data-v3c-close]')) close();
      const r = e.target.closest('[data-v3c-range]');
      if (r && !r.disabled) { st.range = r.getAttribute('data-v3c-range'); update(); }
    });
    modal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'Tab') {
        const f = [...modal.querySelectorAll('button:not([disabled]), input, select, a[href]')].filter((x) => x.offsetParent);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    });
  }

  function poolName(p) {
    return `${p.token0.symbol} / ${p.token1.symbol} · ${(p.fee / 10000).toLocaleString('en-US', { maximumFractionDigits: 3 })}%`;
  }

  function renderForm() {
    const body = modal.querySelector('#v3cBody');
    const s = st.stats;
    if (!s || s.status !== 'ok' || Date.now() - s.updatedAt > MAX_AGE || !st.pools.length) {
      body.innerHTML = `<p class="v3c-off" role="status">${s && s.status === 'ok' && st.pools.length
        ? `Pool stats were last updated ${esc(agoText(s.updatedAt))}. Estimates are shown only while they are less than 2 hours old.`
        : 'Pool stats are unavailable right now, so no estimate can be shown.'}</p>`;
      return;
    }
    body.innerHTML = `
      <label class="v3c-label" for="v3cPool">Pool</label>
      <div class="v3c-selwrap"><select id="v3cPool" class="v3c-select">${st.pools.map((p) => `<option value="${esc(p.address.toLowerCase())}">${esc(poolName(p))}</option>`).join('')}</select></div>
      <label class="v3c-label" for="v3cAmount">Deposit (USD)</label>
      <div class="v3c-field"><span aria-hidden="true">$</span><input id="v3cAmount" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" value="1000" aria-describedby="v3cErr"></div>
      <div class="v3c-err" id="v3cErr" role="alert"></div>
      <div class="v3c-label" id="v3cRangeLbl">Price range</div>
      <div class="v3c-seg" role="group" aria-labelledby="v3cRangeLbl">${RANGES.map((r) => `<button type="button" data-v3c-range="${r.id}">${r.label}</button>`).join('')}</div>
      <div class="v3c-hint" id="v3cHint"></div>
      <div class="v3c-result" aria-live="polite">
        <div class="v3c-grid">
          <div><span>Per day</span><b id="v3cDay">—</b></div>
          <div><span>Per month</span><b id="v3cMonth">—</b></div>
          <div><span>Per year</span><b id="v3cYear">—</b></div>
        </div>
        <div class="v3c-apr">Estimated fee APR <b id="v3cApr">—</b></div>
      </div>
      <p class="v3c-note">Estimate based on the last 24h. Variable, not guaranteed. Does not include impermanent loss. <span id="v3cAge"></span></p>`;
    const sel = body.querySelector('#v3cPool');
    sel.value = st.addr;
    sel.addEventListener('change', () => { st.addr = sel.value; update(); });
    body.querySelector('#v3cAmount').addEventListener('input', update);
  }

  function parseAmount(raw) {
    const v = String(raw || '').replace(/[,\s$]/g, '');
    if (!v) return { err: 'Enter an amount in USD.' };
    if (!/^\d*\.?\d*$/.test(v) || v === '.') return { err: 'Enter a valid number.' };
    const n = Number(v);
    if (!(n > 0)) return { err: 'Enter an amount greater than $0.' };
    if (n > MAX_DEPOSIT) return { err: 'Enter an amount up to $1,000,000,000.' };
    return { n };
  }

  function update() {
    const body = modal.querySelector('#v3cBody');
    const sel = body.querySelector('#v3cPool');
    if (!sel) return;
    const p = st.pools.find((x) => x.address.toLowerCase() === st.addr) || st.pools[0];
    st.addr = p.address.toLowerCase();
    sel.value = st.addr;
    const canRange = !!rangeInputs(p);
    if (!canRange && st.range !== 'avg') st.range = 'avg';
    body.querySelectorAll('[data-v3c-range]').forEach((b) => {
      const id = b.getAttribute('data-v3c-range');
      b.disabled = id !== 'avg' && !canRange;
      b.setAttribute('aria-pressed', String(id === st.range));
    });
    const amount = parseAmount(body.querySelector('#v3cAmount').value);
    body.querySelector('#v3cErr').textContent = amount.err || '';
    const est = amount.err ? null : estimate(p, amount.n, st.range);
    const hint = body.querySelector('#v3cHint');
    if (st.range === 'avg') {
      hint.textContent = `Your share of the whole pool ($${p.tvlUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })} TVL + your deposit). A position's own return depends on its price range and time in range.`;
    } else if (est) {
      hint.textContent = (st.range === 'full'
        ? 'Full range spreads your deposit over every price, so it earns a small share of fees but never goes out of range.'
        : `This range puts ${est.factor.toLocaleString('en-US', { maximumFractionDigits: 1 })}× more liquidity at the current price than full range. Assumes the price stays inside the range all day; outside it the position earns nothing.`)
        + ' Compared with the pool\'s current in-range liquidity.';
    } else {
      hint.textContent = '';
    }
    if (!canRange) hint.textContent += ' Price-range estimates are unavailable for this pool.';
    const set = (id, t) => { body.querySelector(id).textContent = t; };
    if (!est) {
      ['#v3cDay', '#v3cMonth', '#v3cYear', '#v3cApr'].forEach((id) => set(id, '—'));
    } else {
      set('#v3cDay', fmtUsd(est.perDay));
      set('#v3cMonth', fmtUsd(est.perDay * 30));
      set('#v3cYear', fmtUsd(est.perDay * 365));
      set('#v3cApr', fmtApr(est.perDay * 365 / amount.n * 100));
    }
    set('#v3cAge', `Stats updated ${agoText(st.stats.updatedAt)} · ${p.swaps24h} swap${p.swaps24h === 1 ? '' : 's'} in 24h.`);
  }

  async function open(addr, trigger) {
    if (!modal) build();
    lastFocus = trigger || document.activeElement;
    st.stats = await loadStats();
    st.pools = st.stats.status === 'ok' ? st.stats.pools.slice().sort((a, b) => b.tvlUsd - a.tvlUsd) : [];
    const want = String(addr || '').toLowerCase();
    st.addr = st.pools.some((p) => p.address.toLowerCase() === want) ? want : (st.pools[0] && st.pools[0].address.toLowerCase());
    st.range = 'avg';
    renderForm();
    update();
    modal.classList.add('open');
    document.body.classList.add('v3c-lock');
    setTimeout(() => (modal.querySelector('#v3cAmount') || modal.querySelector('.btn-close')).focus(), 30);
  }

  function close() {
    if (!modal) return;
    modal.classList.remove('open');
    document.body.classList.remove('v3c-lock');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  document.addEventListener('click', (e) => {
    const t = e.target.closest && e.target.closest('[data-v3-calc]');
    if (!t) return;
    e.preventDefault();
    open(t.getAttribute('data-v3-calc'), t);
  });

  window.SVV3Calc = { open, estimate };
})();
