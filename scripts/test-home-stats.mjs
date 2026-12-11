import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../docs/landing.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const start = 1_800_000_000;
const addr = '0x0000000000000000000000000000000000000001';
const factories = {
  56: '0xe8f28c9702526a309ef7b74c3b9d7579861b5fe0',
  8453: '0xce4a761e8673928e40f9c573777590b7d7e2212d',
  1868: '0x4f93440a790c7356715a99bfe6482e4c22cdf1bc',
  592: '0xb9bfe0b79c1f4f3d2aca857b47270292bd827e8e',
  420420419: '0xb9d946bf202ed69cfbb2a23faf80f10c05a79949',
};
const urls = {
  56: 'data/v3-stats.json',
  8453: 'data/v3-stats-base.json',
  1868: 'data/v3-stats-soneium.json',
  592: 'data/v3-stats-astar.json',
  420420419: 'data/v3-stats-polkadot-hub.json',
};

function snapshot(chainId, n) {
  return { chainId, factory: factories[chainId],
    schemaVersion: 1, updatedAt: start, totals: { pools: 1, tvlUsd: n * 10, fees24hUsd: n,
      volume24hUsd: n * 2, swaps24h: n, volume7dUsd: n * 12, swaps7d: n * 6 },
    pools: [{ address: addr, swaps24h: n, volume24h: { usd: n * 2 }, fees24h: { usd: n } }] };
}

function home(cache = {}, configFails = false) {
  const events = {}, stats = {}, files = {}, requests = [];
  let interval, now = start;
  for (const id of ['stTvl', 'stVol', 'stSwaps', 'stPairs', 'stVol7d', 'stSwaps7d', 'v3Vol', 'v3Fees', 'v3']) {
    const children = { '.v': {}, '.s': {} };
    stats[id] = { classList: { toggle() {} }, querySelector: key => children[key] };
  }
  const context = {
    document: { getElementById: id => stats[id], addEventListener: (key, cb) => { events[key] = cb; } },
    window: { loadNetworks: async () => { if (configFails) throw Error('offline'); return {}; } },
    localStorage: { getItem: () => JSON.stringify({ chains: cache }), setItem() {} },
    ethers: { id() {}, Interface: class {}, AbiCoder: { defaultAbiCoder() {} } },
    Date: class extends Date { static now() { return now * 1000; } },
    AbortController, setTimeout, clearTimeout, setInterval: cb => { interval = cb; },
    fetch: async url => {
      if (url === './token-list.json') return { ok: true, json: async () => ({}) };
      requests.push(url);
      const result = await files[url];
      return { ok: !!result, json: async () => structuredClone(result) };
    },
  };
  vm.runInNewContext(script, context);
  return { files, requests, boot: events.DOMContentLoaded, refresh: async () => { interval(); await tick(); },
    clock: t => { now = t; }, val: id => stats[id].querySelector('.v').textContent,
    sub: id => stats[id].querySelector('.s').textContent };
}

function cached(id, tvl, n) {
  return { chainId: id, pairs: [], v3Pools: [], ts: start * 1000, tvl, v3Tvl: id === '56' ? 30 : null,
    pairCount: 1, logsOk: true, logsTried: true, vol24h: n * 3, txs: n, activePools: 1 };
}

test('independent snapshots replace on retry; BNB detail and live TVL are not overwritten', async () => {
  const h = home({ 56: cached('56', 130, 2), 42161: cached('42161', 40, 1) });
  const bnb = snapshot(56, 5), base = snapshot(8453, 7);
  h.files[urls[56]] = bnb;
  let resolveBase;
  h.files[urls[8453]] = new Promise(r => { resolveBase = r; });
  const boot = h.boot();
  await tick();
  assert.equal(h.val('stTvl'), '$170.00');
  assert.equal(h.val('stVol'), '$19.00');
  assert.match(h.sub('stVol'), /Base V3 loading/);
  assert.equal(h.val('v3Vol'), '$10.00');
  resolveBase(base);
  await boot;
  const expected = ['$240.00', '$33.00', '15', '4', '$144.00', '72'];
  const values = () => ['stTvl', 'stVol', 'stSwaps', 'stPairs', 'stVol7d', 'stSwaps7d'].map(h.val);
  assert.deepEqual(values(), expected);
  assert.match(h.sub('stSwaps'), /4 active pools/); // identical addresses on two chains
  assert.equal(h.val('v3Fees'), '$5.00');
  await h.refresh();
  assert.deepEqual(values(), expected);
  h.files[urls[8453]] = undefined;
  await h.refresh();
  assert.deepEqual(values(), ['$170.00', '$19.00', '8', '3', '$60.00', '30']);
  assert.match(h.sub('stVol'), /Base V3 unavailable/);
  h.files[urls[8453]] = base;
  h.clock(start + 7201);
  base.updatedAt += 7201;
  await h.refresh();
  assert.deepEqual(values(), ['$240.00', '$23.00', '10', '3', '$84.00', '42']);
  assert.match(h.sub('stVol'), /BNB V3 out of date/);
  assert.equal(h.val('v3Fees'), '—');
  h.clock(start + 14402);
  await h.refresh();
  assert.deepEqual(values(), ['$170.00', '$9.00', '3', '2', '—', '—']);
});

test('partial and null metrics, honest zero and chain/factory isolation without live V2', async () => {
  const h = home({}, true);
  const base = snapshot(8453, 7);
  Object.assign(base.totals, { tvlUsd: null, volume24hUsd: null, swaps7d: null, volume7dUsd: 0 });
  h.files[urls[56]] = base; // valid file served at the wrong URL
  h.files[urls[8453]] = base;
  await h.boot();
  assert.equal(h.val('stTvl'), '—');
  assert.equal(h.val('stVol'), '—');
  assert.equal(h.val('stSwaps'), '7');
  assert.equal(h.val('stPairs'), '1');
  assert.equal(h.val('stSwaps7d'), '—');
  assert.equal(h.val('stVol7d'), '$0');
  assert.match(h.sub('stSwaps'), /BNB V3 unavailable/);
  base.factory = snapshot(56, 5).factory;
  await h.refresh();
  assert.equal(h.val('stSwaps'), '—');
  const bnb = snapshot(56, 0);
  h.files[urls[56]] = bnb;
  await h.refresh();
  assert.equal(h.val('stSwaps'), '0');
  assert.equal(h.val('stVol'), '$0');
  assert.match(h.sub('stVol'), /Base V3 unavailable/);
});

test('a 404 or a snapshot with no pools leaves BNB and Base totals unchanged', async () => {
  const h = home({ 56: cached('56', 130, 2), 42161: cached('42161', 40, 1) });
  const bnb = snapshot(56, 5), base = snapshot(8453, 7);
  h.files[urls[56]] = bnb;
  h.files[urls[8453]] = base;
  const empty = snapshot(1868, 9);
  empty.pools = [];
  empty.totals.pools = 0;
  h.files[urls[1868]] = empty;
  const wrong = snapshot(8453, 4);
  h.files[urls[592]] = wrong;
  await h.boot();
  const values = () => ['stTvl', 'stVol', 'stSwaps', 'stPairs', 'stVol7d', 'stSwaps7d'].map(h.val);
  assert.deepEqual(values(), ['$240.00', '$33.00', '15', '4', '$144.00', '72']);
  assert.doesNotMatch(h.sub('stVol'), /Soneium/);
  assert.match(h.sub('stVol'), /Astar V3 unavailable/);
  assert.match(h.sub('stVol'), /Polkadot Hub V3 unavailable/);
  h.files[urls[1868]] = snapshot(1868, 3);
  h.files[urls[420420419]] = snapshot(420420419, 1);
  await h.refresh();
  assert.deepEqual(values(), ['$280.00', '$41.00', '19', '6', '$192.00', '96']);
  assert.match(h.sub('stTvl'), /Soneium V3 \$30\.00/);
  assert.match(h.sub('stTvl'), /Polkadot Hub V3 \$10\.00/);
  assert.doesNotMatch(h.sub('stTvl'), /BNB V3 \$50\.00/);
});

test('the checked-in BNB snapshot still supplies the BNB-only breakdown', async () => {
  const bnb = JSON.parse(readFileSync(new URL('../docs/data/v3-stats.json', import.meta.url)));
  const r = cached('56', 130, 2);
  r.ts = bnb.updatedAt * 1000;
  const h = home({ 56: r });
  h.clock(bnb.updatedAt);
  h.files[urls[56]] = bnb;
  await h.boot();
  const before = ['v3Vol', 'v3Fees'].map(h.val);
  const base = snapshot(8453, 7);
  base.updatedAt = bnb.updatedAt;
  h.files[urls[8453]] = base;
  await h.refresh();
  assert.deepEqual(['v3Vol', 'v3Fees'].map(h.val), before);
  assert.equal(h.val('stSwaps'), (2 + bnb.totals.swaps24h + 7).toLocaleString('en-US'));
  assert.equal(h.val('stTvl'), '$200.00'); // live BNB TVL, never the BNB file's TVL
});
