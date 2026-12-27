import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const docs = new URL('../../docs/', import.meta.url);
const site = 'https://sonevibe.github.io/Lending/';
const deployments = [
  [56, 'bsc'], [8453, 'base'], [1868, 'soneium'], [592, 'astar'], [420420419, 'polkadot-hub'], [1, 'ethereum']
];
const address = /^0x[0-9a-f]{40}$/i;
const maxAge = 2 * 60 * 60; // Same freshness window as V3 Analytics, in seconds.

function json(path) {
  return JSON.parse(readFileSync(new URL(path, docs), 'utf8'));
}

export function loadSources() {
  return deployments.map(([chainId, slug]) => {
    const manifestPath = `deployments/${slug}.json`;
    const manifest = json(manifestPath);
    const stats = `data/v3-stats${slug === 'bsc' ? '' : '-' + slug}.json`;
    assert.equal(manifest.stats, stats);
    let snapshot;
    try {
      snapshot = json(stats);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return { chainId, manifestPath, manifest, snapshot };
  });
}

function validate(chainId, manifest, snapshot) {
  assert.equal(manifest.chainId, chainId, 'Wrong deployment chain');
  for (const key of ['UniswapV3Factory', 'SwapRouter', 'NonfungiblePositionManager', 'QuoterV2', 'WETH9']) {
    assert.match(manifest.contracts[key], address);
  }
  const tiers = snapshot?.discovery?.feeTiers ?? manifest.feeTiers;
  if (snapshot !== undefined) {
    assert.equal(snapshot.schemaVersion, 1);
    assert.equal(snapshot.chainId, chainId, 'Wrong stats chain');
    assert.equal(snapshot.factory.toLowerCase(), manifest.contracts.UniswapV3Factory.toLowerCase(), 'Wrong stats factory');
    assert(Number.isSafeInteger(snapshot.updatedAt) && snapshot.updatedAt > 0);
    assert.equal(snapshot.window.toTimestamp, snapshot.updatedAt);
    assert(Number.isSafeInteger(snapshot.window.toBlock) && snapshot.window.toBlock > 0);
    assert.equal(snapshot.discovery.scannedToBlock, snapshot.window.toBlock);
    assert(Array.isArray(snapshot.pools));
    const seen = new Set();
    for (const pool of snapshot.pools) {
      for (const value of [pool.address, pool.token0.address, pool.token1.address]) assert.match(value, address);
      assert(!seen.has(pool.address.toLowerCase()), 'Duplicate pool');
      seen.add(pool.address.toLowerCase());
      assert(BigInt(pool.token0.address) < BigInt(pool.token1.address), 'Invalid token order');
      assert(tiers.some(t => t.fee === pool.fee && t.tickSpacing === pool.tickSpacing), 'Unknown fee tier');
      assert.match(pool.liquidity, /^\d+$/);
      assert.match(pool.sqrtPriceX96, /^\d+$/);
    }
  }
  return tiers.map(({ fee, tickSpacing }) => ({ fee, tickSpacing }));
}

export function buildFeeds(inputs = loadSources()) {
  const sources = [];
  const data = { networks: [], pools: [], liquidity: [], fees: [], contracts: [], opportunities: [] };
  for (const { chainId, manifestPath, manifest, snapshot } of inputs) {
    const feeTiers = validate(chainId, manifest, snapshot);
    const { network, rpcUrls, explorer, nativeCurrency, contracts, factoryOwner, poolInitCodeHash, abi } = manifest;
    const identity = { chainId, factory: contracts.UniswapV3Factory };
    sources.push({
      ...identity, manifest: site + manifestPath, stats: site + manifest.stats,
      status: !snapshot ? 'missing' : snapshot.pools.length ? 'indexed' : 'empty',
      block: snapshot?.window.toBlock ?? null,
      updatedAt: snapshot?.updatedAt ?? null,
      expiresAt: snapshot ? snapshot.updatedAt + maxAge : null
    });
    data.networks.push({
      ...identity, network, rpcUrls, explorer, nativeCurrency, wrappedNative: contracts.WETH9,
      feeTiers, poolCount: snapshot?.pools.length ?? null
    });
    data.contracts.push({ ...identity, addresses: contracts, factoryOwner, poolInitCodeHash, abi, rpcUrls });
    for (const pool of snapshot?.pools ?? []) {
      const { address, token0, token1, fee, tickSpacing, createdBlock, tick, sqrtPriceX96, liquidity, balances } = pool;
      const id = { ...identity, address, fee };
      const tvlUsd = pool.tvlUsd ?? null;
      const fees = {
        fees24hUsd: pool.fees24h?.usd ?? null, lpFees24hUsd: pool.fees24h?.lpUsd ?? null,
        fees7dUsd: pool.fees7d?.usd ?? null, lpFees7dUsd: pool.fees7d?.lpUsd ?? null,
        feeApr: pool.feeApr ?? null
      };
      const activity = {
        volume24hUsd: pool.volume24h?.usd ?? null, swaps24h: pool.swaps24h ?? null,
        volume7dUsd: pool.volume7d?.usd ?? null, swaps7d: pool.swaps7d ?? null
      };
      const active = BigInt(liquidity) > 0n && BigInt(sqrtPriceX96) > 0n;
      data.pools.push({ ...id, token0, token1, tickSpacing, createdBlock, active, tvlUsd, ...activity });
      data.liquidity.push({ ...id, active, tick, sqrtPriceX96, liquidity, balances, tvlUsd });
      data.fees.push({ ...id, feeProtocol: pool.feeProtocol, ...fees });
      if (active && tvlUsd > 0 && fees.lpFees24hUsd > 0 && fees.feeApr > 0) {
        data.opportunities.push({
          ...id, token0, token1, tvlUsd, ...activity, ...fees, expiresAt: snapshot.updatedAt + maxAge
        });
      }
    }
  }
  // Source block times, never build time: identical inputs must produce identical bytes.
  const meta = { schemaVersion: 1, protocol: 'SoneVibe DEX V3', sources };
  return Object.fromEntries(Object.entries(data).map(([name, rows]) => [name, {
    ...meta,
    ...(['fees', 'opportunities'].includes(name) ? { disclaimer: 'Fee APR is variable, not guaranteed.' } : {}),
    [name]: rows
  }]));
}
