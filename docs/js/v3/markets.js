// Shared model for Home. A snapshot is a network-local observation, not a live quote.
const address = value => typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value);
const same = (a, b) => address(a) && address(b) && a.toLowerCase() === b.toLowerCase();
const roles = ["UniswapV3Factory", "SwapRouter", "QuoterV2", "NonfungiblePositionManager", "WETH9"];
// Match reviewed disclosures by network AND contract, never by a ticker from pool metadata.
const exposures = new Map([
  ["56:0x02fca66c1d1afb4e2a7884261eb00f63598a7436", {
    issuer: "BTech Holdings Ltd", underlying: "NVIDIA (NVDA)",
    terms: "https://www.binance.com/en/support/faq/detail/f0c03cd6509a4085b4cce1636f16be38",
    prospectus: "https://www.adgm.com/globalassets/market-disclosure/content/prospectus/btech-holdings-prospectus----11-june---nvidia-bstocks_06_11_2026_16-44-54.pdf"
  }],
  ["56:0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1", {
    issuer: "BTech Holdings Ltd", underlying: "SpaceX (SPCX)",
    terms: "https://www.binance.com/en/support/faq/detail/f0c03cd6509a4085b4cce1636f16be38",
    prospectus: "https://www.adgm.com/globalassets/market-disclosure/content/prospectus/btech-holdings-prospectus---12-june-2026---spacex-bstocks_06_12_2026_17-32-11.pdf"
  }]
]);
export const metric = n => Number.isFinite(n) && n >= 0;
export const active = p => Number(p.liquidity) > 0 && Number(p.sqrtPriceX96) > 0;
export const fresh = (s, now = Date.now()) => !!s && now - s.updatedAt * 1000 <= 7200000 && s.updatedAt * 1000 <= now + 600000;
export const keyOf = (chain, p) => `${chain.chainId}:${p.address.toLowerCase()}`;
export const exposureOf = (chainId, address) => exposures.get(`${chainId}:${String(address || "").toLowerCase()}`) || null;
export const pairOf = (chain, p) => `${chain.chainId}:${[p.token0, p.token1].map(t => t.address.toLowerCase()).sort().join(":")}`;

// Use published totals before Home revalues older pool balances. Recheck age on copy.
export function briefing(networks, now = Math.floor(Date.now() / 1000)) {
  const time = seconds => new Date(seconds * 1000).toISOString();
  const money = n => metric(n) ? `$${n}` : "unavailable";
  const lines = [`Checked ${time(now)} · TVL at block; volume and estimated fees over 24h`];
  for (const {chain, deployment, published: s} of networks) {
    const name = `${chain.name} (${chain.chainId})`;
    if (!validSnapshot(chain, deployment, s, now * 1000) || s.window?.seconds !== 86400 ||
        s.window.toTimestamp !== s.updatedAt || !Number.isSafeInteger(s.window.toBlock) ||
        s.window.toBlock <= 0 || s.window.toBlock !== s.discovery?.scannedToBlock) {
      lines.push(`${name} · snapshot unavailable`);
      continue;
    }
    const expires = s.updatedAt + 7200;
    const status = now < s.updatedAt ? "future" : now >= expires ? "stale" : "fresh";
    const source = `${name} · block ${s.window.toBlock} · ${time(s.updatedAt)} · ${status} · expiry ${time(expires)}`;
    if (status !== "fresh" || !s.pools.length) {
      lines.push(`${source} · ${s.pools.length ? "metrics unavailable" : "no indexed pools"}`);
      continue;
    }
    const {tvlUsd, volume24hUsd, fees24hUsd: total, lpFees24hUsd: lp} = s.totals;
    const protocol = metric(total) && metric(lp) && lp <= total ? Number((total - lp).toFixed(4)) : null;
    lines.push(`${source}\nTVL ${money(tvlUsd)} · volume ${money(volume24hUsd)} · fees ${money(total)} · LP ${money(lp)} · protocol ${money(protocol)}`);
  }
  return lines.join("\n\n");
}

export function validManifest(chain, d) {
  return d?.chainId === chain.chainId && d.status !== "pre-deploy" && d.stats === chain.stats &&
    roles.every(key => address(d.contracts?.[key])) && same(d.contracts.WETH9, chain.wrapped.address);
}

export function validSnapshot(chain, deployment, s, now = Date.now()) {
  if (!validManifest(chain, deployment) || s?.schemaVersion !== 1 || s.chainId !== chain.chainId ||
      !same(s.factory, deployment.contracts.UniswapV3Factory) || !Number.isSafeInteger(s.updatedAt) ||
      s.updatedAt <= 0 || s.updatedAt * 1000 > now + 600000 || !Array.isArray(s.pools) ||
      !s.totals || s.totals.pools !== s.pools.length) return false;
  const seen = new Set();
  return s.pools.every(p => {
    if (!address(p?.address) || seen.has(keyOf(chain, p))) return false;
    seen.add(keyOf(chain, p));
    return Number.isInteger(p.fee) && p.fee > 0 && p.fee < 1e6 &&
      [p.token0, p.token1].every(t => address(t?.address) && Number.isInteger(t.decimals) &&
        t.decimals >= 0 && t.decimals <= 255) && !same(p.token0.address, p.token1.address);
  });
}

// Null is not zero. Only sum known metrics, and disclose coverage for each.
export function totals(networks, now = Date.now()) {
  const byChain = new Map();
  for (const {snapshot: s} of networks) {
    if (fresh(s, now) && s.pools.length) byChain.set(s.chainId, s);
  }
  const observations = [...byChain.values()];
  const fields = ["tvlUsd", "volume24hUsd", "volume7dUsd", "lpFees24hUsd", "swaps24h", "activePools"];
  const result = {count: observations.length};
  for (const field of fields) {
    const values = observations.map(s => field === "activePools"
      ? s.pools.filter(active).length : s.totals[field]).filter(metric);
    result[field] = {value: values.length ? values.reduce((a, b) => a + b) : null, count: values.length};
  }
  return result;
}

export function listedPools(chain, snapshot, tokens) {
  // Never send an arbitrary token from a pool log to the trading UI.
  const listed = tokens.filter(t => t.chainId === chain.chainId);
  const token = raw => {
    const match = listed.find(t => same(t.address, raw.address) && t.decimals === raw.decimals);
    return match && {...raw, symbol: match.symbol, logoURI: match.logoURI, exposure: exposures.get(keyOf(chain,raw))};
  };
  return (snapshot?.pools || []).map(p => ({...p, token0: token(p.token0), token1: token(p.token1)}))
    .filter(p => p.token0 && p.token1);
}

export function link(chain, tab, a, b, {fee, amount} = {}) {
  const query = new URLSearchParams({tab});
  if (a && b) {
    query.set("in", a.address);
    query.set("out", b.address);
    if (fee) query.set("fee", String(fee));
    if (amount && tab === "swap") query.set("amount", amount);
  }
  return `${chain.page}?${query}`;
}

export function spot(p) {
  const rate = (Number(p.sqrtPriceX96) / 2 ** 96) ** 2 * 10 ** (p.token0.decimals - p.token1.decimals);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

export function stablePair(chain, p) {
  return [p.token0, p.token1].every(t => chain.stables.some(s => same(t.address, s.address)));
}

export function trend(p) {
  const day = p.volume24h?.usd, week = p.volume7d?.usd;
  return metric(day) && metric(week) ? day - Math.max(0, week - day) / 6 : -Infinity;
}

export function eligible(p) {
  return active(p) && metric(p.tvlUsd) && p.tvlUsd > 0 && metric(p.fees24h?.lpUsd) &&
    metric(p.fees7d?.lpUsd) && p.swaps7d > 0;
}

export function scenarios(p, amount, range, estimate) {
  if (!eligible(p) || !metric(amount) || !amount || amount > 1e9) return null;
  // Compare the same stake under two independently measured fee windows.
  const past = {...p, fees24h: {lpUsd: p.fees7d.lpUsd / 7}};
  const today = estimate(p, amount, range)?.perDay;
  const week = estimate(past, amount, range)?.perDay;
  return metric(today) && metric(week) ? {today, week} : null;
}
