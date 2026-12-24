import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { buildFeeds, loadSources } from './feeds.mjs';

const docs = new URL('../../docs/', import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, docs), 'utf8'));
const now = () => Math.floor(Date.now() / 1000);

test('feeds match deployment manifests and snapshots, deterministically', () => {
  const sources = loadSources();
  const feeds = buildFeeds(sources);
  assert.deepEqual(buildFeeds(sources), feeds);
  const pools = feeds.pools.pools;
  assert.equal(feeds.networks.networks.length, 5);
  assert.ok(pools.length > 0);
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
});

test('wrong chain or factory is rejected', () => {
  const sources = loadSources();
  const bnb = sources.find(s => s.chainId === 56);
  assert.throws(() => buildFeeds([{ ...bnb, chainId: 8453 }]), /chain/);
  assert.throws(() => buildFeeds([{
    ...bnb,
    snapshot: { ...bnb.snapshot, factory: '0x' + '11'.repeat(20) }
  }]), /factory/);
});

test('generated JSON files are byte-identical to a rebuild', () => {
  const feeds = buildFeeds();
  for (const [name, feed] of Object.entries(feeds)) {
    const published = read(`api/v1/${name}.json`);
    assert.deepEqual(published, feed);
    assert.equal(
      readFileSync(new URL(`api/v1/${name}.json`, docs), 'utf8'),
      JSON.stringify(feed, null, 2) + '\n'
    );
  }
});

test('builder refuses a snapshot that invents a fee tier', () => {
  const sources = loadSources();
  const bnb = structuredClone(sources.find(s => s.chainId === 56));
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
  const feed = await sdk.getFeed('pools', 56);
  assert.equal(feed.pools.every(p => p.chainId === 56 && p.factory === feed.sources[0].factory), true);
  assert.equal(feed.sources[0].fresh, sdk.isFresh(feed.sources[0]));
  assert.equal(sdk.isFresh({ updatedAt: now() - 10, expiresAt: now() + 10 }), true);
  assert.equal(sdk.isFresh({ updatedAt: 1, expiresAt: 100 }), false);
  const opps = await sdk.getFeed('opportunities', 56);
  if (!opps.sources[0].fresh) assert.equal(opps.opportunities.length, 0);
});

test('quote uses eth_call and rejects a mismatched RPC chain', async () => {
  const pools = read('api/v1/pools.json');
  const contracts = read('api/v1/contracts.json');
  const pool = pools.pools.find(p => p.chainId === 56 && p.active);
  const info = contracts.contracts.find(c => c.chainId === 56);
  const restore = installFetch(async (url, options) => {
    const body = JSON.parse(options.body);
    const word = value => BigInt(value).toString(16).padStart(64, '0');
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
  const pool = pools.pools.find(p => p.chainId === 56 && p.active);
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
  const missing = buildFeeds([{
    chainId: 1868,
    manifestPath: 'deployments/soneium.json',
    manifest: read('deployments/soneium.json'),
    snapshot: undefined
  }]);
  assert.equal(missing.networks.sources[0].status, 'missing');
  assert.equal(missing.pools.pools.length, 0);
  const empty = buildFeeds([{
    chainId: 592,
    manifestPath: 'deployments/astar.json',
    manifest: read('deployments/astar.json'),
    snapshot: { ...read('data/v3-stats-astar.json'), pools: [] }
  }]);
  assert.equal(empty.networks.sources[0].status, 'empty');
  assert.equal(empty.networks.networks[0].poolCount, 0);
});
