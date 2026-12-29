import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { buildFeeds } from './feeds.mjs';

const docs = new URL('../../docs/', import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, docs), 'utf8'));

const FIXTURE_UPDATED_AT = 1_800_000_000;
const FIXTURE_BLOCK = 1000;
const USDT = { symbol: 'USDT', address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 };
const WBNB = { symbol: 'WBNB', address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', decimals: 18 };
const BNB_POOL = '0x4d6D27e419181d384BB56D884E917eda1E5aCD6E';
const BNB_POOL_B = '0x15D80A4B0c808C9B96cB157cb85372Ac8aE953cC';
const NVDAB = { symbol: 'NVDAB', address: '0x02Fca66C1D1aFB4E2A7884261eB00F63598a7436', decimals: 18 };

function fixturePool({ address, token0, token1, fee, tickSpacing, liquidity, tvlUsd, lpFees24hUsd, feeApr }) {
  return {
    address, token0, token1, fee, tickSpacing, createdBlock: 1, tick: 0,
    sqrtPriceX96: liquidity === '0' ? '0' : '1',
    liquidity, feeProtocol: 0,
    balances: { token0: '1', token1: '1' },
    tvlUsd,
    volume24h: { usd: 10 }, swaps24h: 2,
    volume7d: { usd: 20 }, swaps7d: 4,
    fees24h: { usd: lpFees24hUsd, lpUsd: lpFees24hUsd },
    fees7d: { usd: lpFees24hUsd, lpUsd: lpFees24hUsd },
    feeApr
  };
}

function fixtureSnapshot(manifest, pools) {
  return {
    schemaVersion: 1,
    chainId: manifest.chainId,
    factory: manifest.contracts.UniswapV3Factory,
    updatedAt: FIXTURE_UPDATED_AT,
    window: { toBlock: FIXTURE_BLOCK, toTimestamp: FIXTURE_UPDATED_AT },
    discovery: { scannedToBlock: FIXTURE_BLOCK, feeTiers: manifest.feeTiers },
    pools
  };
}

function fixtureSources() {
  const deployments = [
    [56, 'bsc'], [8453, 'base'], [1868, 'soneium'], [592, 'astar'], [420420419, 'polkadot-hub'], [1, 'ethereum']
  ];
  return deployments.map(([chainId, slug]) => {
    const manifestPath = `deployments/${slug}.json`;
    const manifest = read(manifestPath);
    let snapshot;
    if (chainId === 56) {
      snapshot = fixtureSnapshot(manifest, [
        fixturePool({
          address: BNB_POOL, token0: USDT, token1: WBNB, fee: 500, tickSpacing: 10,
          liquidity: '1', tvlUsd: 400, lpFees24hUsd: 0.5, feeApr: 45.625
        }),
        fixturePool({
          address: BNB_POOL_B, token0: NVDAB, token1: USDT, fee: 500, tickSpacing: 10,
          liquidity: '0', tvlUsd: 0, lpFees24hUsd: 0, feeApr: null
        })
      ]);
    } else if (chainId === 592) {
      snapshot = fixtureSnapshot(manifest, []);
    }
    return { chainId, manifestPath, manifest, snapshot };
  });
}

test('feeds match deployment manifests and snapshots, deterministically', () => {
  const sources = fixtureSources();
  const feeds = buildFeeds(sources);
  assert.deepEqual(buildFeeds(sources), feeds);
  const pools = feeds.pools.pools;
  assert.equal(feeds.networks.networks.length, 6);
  assert.equal(pools.length, 2);
  for (const source of sources) {
    const { chainId, manifest, snapshot } = source;
    const network = feeds.networks.networks.find(n => n.chainId === chainId);
    assert.equal(network.factory, manifest.contracts.UniswapV3Factory);
    const status = feeds.networks.sources.find(s => s.chainId === chainId);
    if (!snapshot) {
      assert.equal(status.status, 'missing');
      assert.equal(network.poolCount, null);
      continue;
    }
    assert.equal(status.status, snapshot.pools.length ? 'indexed' : 'empty');
    assert.equal(status.updatedAt, snapshot.updatedAt);
    assert.equal(status.expiresAt, snapshot.updatedAt + 7200);
    const indexed = pools.filter(p => p.chainId === chainId);
    assert.equal(indexed.length, snapshot.pools.length);
    for (const pool of indexed) {
      const raw = snapshot.pools.find(p => p.address === pool.address);
      assert.equal(pool.factory, snapshot.factory);
      assert.equal(pool.tvlUsd, raw.tvlUsd ?? null);
      assert.equal(pool.fee, raw.fee);
    }
  }
  for (const row of feeds.opportunities.opportunities) {
    assert.ok(row.feeApr > 0 && row.lpFees24hUsd > 0);
  }
  assert.equal(feeds.opportunities.opportunities.length, 1);
  assert.equal(feeds.opportunities.opportunities[0].address, BNB_POOL);
});

test('wrong chain or factory is rejected', () => {
  const sources = fixtureSources();
  const bnb = sources.find(s => s.chainId === 56);
  assert.throws(() => buildFeeds([{ ...bnb, chainId: 8453 }]), /chain/);
  assert.throws(() => buildFeeds([{
    ...bnb,
    snapshot: { ...bnb.snapshot, factory: '0x' + '11'.repeat(20) }
  }]), /factory/);
});

test('fixture feeds rebuild to identical bytes', () => {
  const feeds = buildFeeds(fixtureSources());
  const again = buildFeeds(fixtureSources());
  for (const [name, feed] of Object.entries(feeds)) {
    assert.deepEqual(again[name], feed);
    assert.equal(JSON.stringify(feed, null, 2) + '\n', JSON.stringify(again[name], null, 2) + '\n');
  }
});

test('builder refuses a snapshot that invents a fee tier', () => {
  const bnb = structuredClone(fixtureSources().find(s => s.chainId === 56));
  bnb.snapshot.pools[0].fee = 123;
  assert.throws(() => buildFeeds([bnb]), /fee tier/);
});

const sdk = await import('../../docs/api/v1/sdk.js');

function installFetch(handler) {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = previous; };
}

test('getFeed marks freshness and drops stale opportunities', async () => {
  const now = FIXTURE_UPDATED_AT + 10;
  assert.equal(sdk.isFresh({ updatedAt: now - 10, expiresAt: now + 10 }, now), true);
  assert.equal(sdk.isFresh({ updatedAt: 1, expiresAt: 100 }, now), false);
  assert.equal(sdk.isFresh({
    updatedAt: FIXTURE_UPDATED_AT,
    expiresAt: FIXTURE_UPDATED_AT + 7200
  }, FIXTURE_UPDATED_AT + 7200), false);

  const feed = await sdk.getFeed('pools', 56);
  assert.equal(feed.pools.every(p => p.chainId === 56 && p.factory === feed.sources[0].factory), true);
  assert.equal(feed.sources[0].fresh, sdk.isFresh(feed.sources[0]));
  const opps = await sdk.getFeed('opportunities', 56);
  if (!opps.sources[0].fresh) assert.equal(opps.opportunities.length, 0);
});

test('quote uses eth_call and rejects a mismatched RPC chain', async () => {
  const pools = read('api/v1/pools.json');
  const contracts = read('api/v1/contracts.json');
  const pool = pools.pools.find(p => p.chainId === 56);
  const info = contracts.contracts.find(c => c.chainId === 56);
  const restore = installFetch(async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.method === 'eth_chainId') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0x1' }));
    }
    throw new Error('unexpected ' + body.method);
  });
  try {
    await assert.rejects(() => sdk.quoteExactInputSingle({
      chainId: 56, pool: pool.address, tokenIn: pool.token0.address, amountIn: '1000',
      rpcUrl: info.rpcUrls[0]
    }), /Wrong RPC chain/);
  } finally {
    restore();
  }
});

test('quote returns raw amounts from a single-block simulation', async () => {
  const pools = read('api/v1/pools.json');
  const contracts = read('api/v1/contracts.json');
  const pool = pools.pools.find(p => p.chainId === 56);
  const info = contracts.contracts.find(c => c.chainId === 56);
  const word = value => BigInt(value).toString(16).padStart(64, '0');
  const calls = [];
  const restore = installFetch(async (url, options = {}) => {
    const body = JSON.parse(options.body);
    calls.push(body.method);
    const ok = result => new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    if (body.method === 'eth_chainId') return ok('0x38');
    if (body.method === 'eth_blockNumber') return ok('0x10');
    if (body.method === 'eth_call') {
      assert.equal(body.params[1], '0x10');
      const data = body.params[0].data;
      if (data.startsWith('0xc45a0155')) return ok('0x' + word(info.addresses.UniswapV3Factory));
      if (data.startsWith('0x1698ee82')) return ok('0x' + word(pool.address));
      if (data.startsWith('0xc6a5026a')) {
        return ok('0x' + [12345n, 1n << 96n, 2n, 80000n].map(word).join(''));
      }
    }
    throw new Error('unexpected RPC');
  });
  try {
    const quote = await sdk.quoteExactInputSingle({
      chainId: 56, pool: pool.address, tokenIn: pool.token0.address, amountIn: '1000'
    });
    assert.equal(quote.amountOut, '12345');
    assert.equal(quote.block, '0x10');
    assert.equal(quote.tokenOut.toLowerCase(), pool.token1.address.toLowerCase());
    assert.deepEqual(calls.filter(m => m === 'eth_sendTransaction' || m === 'eth_sendRawTransaction'), []);
  } finally {
    restore();
  }
});

test('MCP lists read-only tools and serves feeds without a network quote', async () => {
  const child = spawn(process.execPath, [new URL('./mcp.mjs', import.meta.url).pathname], {
    stdio: ['pipe', 'pipe', 'inherit']
  });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  lines.on('line', line => {
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  const rpc = (id, method, params) => new Promise(resolve => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const init = await rpc(1, 'initialize', { protocolVersion: '2025-03-26' });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    const listed = await rpc(2, 'tools/list', {});
    assert.deepEqual(listed.result.tools.map(t => t.name).sort(), [
      'v3_contracts', 'v3_fees', 'v3_liquidity', 'v3_networks', 'v3_opportunities', 'v3_pools', 'v3_quote'
    ]);
    assert.ok(listed.result.tools.every(t => t.annotations.readOnlyHint));
    const called = await rpc(3, 'tools/call', { name: 'v3_networks', arguments: { chainId: 56 } });
    const payload = JSON.parse(called.result.content[0].text);
    assert.equal(payload.networks[0].chainId, 56);
    assert.equal(payload.sources[0].factory, payload.networks[0].factory);
  } finally {
    child.kill();
  }
});

test('missing snapshot stays distinct from an empty one in a fixture copy', () => {
  const sources = fixtureSources();
  const soneium = sources.find(s => s.chainId === 1868);
  const missing = buildFeeds([{ ...soneium, snapshot: undefined }]);
  assert.equal(missing.networks.sources[0].status, 'missing');
  assert.equal(missing.pools.pools.length, 0);
  const astar = sources.find(s => s.chainId === 592);
  const empty = buildFeeds([{ ...astar, snapshot: { ...astar.snapshot, pools: [] } }]);
  assert.equal(empty.networks.sources[0].status, 'empty');
  assert.equal(empty.networks.networks[0].poolCount, 0);
});

