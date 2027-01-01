# SoneVibe DEX V3 — read-only integrations

For **new pools not yet indexed**, custom fee tiers, pre-signing checks and unsigned router calldata, see the [Integration Kit](https://sonevibe.github.io/Lending/examples/integration-kit.md). Share [protocol context](https://sonevibe.github.io/Lending/context.md) or [copy the latest snapshot briefing](https://sonevibe.github.io/Lending/#briefing).

No account, API key, wallet, signing or install required. From the browser console
on the site, or in a module script:

```js
const { getPools } = await import('https://sonevibe.github.io/Lending/api/v1/sdk.js');
const pools = await getPools(56);
console.log(pools.filter(p => p.snapshot.fresh && p.active));
```

In Node 20+ from a local checkout, import `./docs/api/v1/sdk.js` instead.
A local checkout reads the JSON files next to the module. A browser import
over HTTP(S) reads the same names beside the hosted module. `getFeed(name, chainId?)` returns the
feed with `sources[].fresh` evaluated at read time. `getPools(chainId?)`
returns the pool rows with their corresponding `snapshot` attached.

## Public GETs

Base: `https://sonevibe.github.io/Lending/api/v1/`. Each JSON document has
`schemaVersion: 1`, `protocol`, `sources` and a row array named after the feed.
No query parameters or server-side filters. `curl -fsS https://sonevibe.github.io/Lending/api/v1/networks.json`
is enough to start.

- [networks.json](../api/v1/networks.json): chain IDs, RPCs, explorers, native assets, pool counts and fee tiers. Discovered tiers override deployment-time lists; a tier need not have a pool.
- [pools.json](../api/v1/pools.json): indexed pairs, addresses, decimals, fees, tick spacing, activity and TVL. `fee` is in millionths of input (500 = 0.05%).
- [liquidity.json](../api/v1/liquidity.json): current-tick active liquidity, sqrtPriceX96, pool balances. Inactive (`liquidity = 0`) is kept; it is not omitted.
- [fees.json](../api/v1/fees.json): 24h/7d fees, LP share and fee APR. APR is variable, not guaranteed. Null means unpriced, not zero.
- [contracts.json](../api/v1/contracts.json): factory, router, position manager, QuoterV2, wrapped native, factory owner, init-code hash, ABI URLs and RPCs.
- [opportunities.json](../api/v1/opportunities.json): pools that were active, priced and had positive LP fees at the snapshot. Historical candidates only.

`sources[]` is the identity and freshness of each network:

| Field | Meaning |
| --- | --- |
| `chainId`, `factory` | Must match the deployment manifest and the other feeds. |
| `status` | `indexed` (one or more pools), `empty` (valid snapshot, zero pools), `missing` (no snapshot file). Missing is not zero. |
| `block`, `updatedAt`, `expiresAt` | Snapshot block and Unix times. `expiresAt = updatedAt + 7200`. |
| `fresh` (SDK only) | `updatedAt <= now < expiresAt`. Stale metrics are still returned so history is not erased; skip them for current decisions. |

`poolCount: null` on a missing snapshot is unknown. Do not add missing TVL or APR as zero, and never sum APRs across pools or chains.

GitHub Pages serves these files. When the Soneium snapshot is absent, that network stays `missing` with no pool rows. An empty Astar snapshot stays `empty`. Regenerating never invents pools.

These feeds are generated only from `docs/deployments/*.json` and `docs/data/v3-stats*.json`. They do not replace on-chain verification before a user signs.

Unversioned `/pools.json`, `/networks.json` and the older viem examples are **legacy V2**. V3 uses the v1 feeds above and a different factory, router and fee schedule.

## Quotes

`quoteExactInputSingle({ chainId, pool, tokenIn, amountIn, rpcUrl? })` uses `eth_call` only. `amountIn` and `amountOut` are **integer strings in token base units**, not display amounts. Apply token decimals yourself.

```js
const { quoteExactInputSingle, getPools } = await import('https://sonevibe.github.io/Lending/api/v1/sdk.js');
const pool = (await getPools(56)).find(p => p.snapshot.fresh && p.fee === 500 &&
  p.address.toLowerCase() === '0x4d6d27e419181d384bb56d884e917eda1e5acd6e');
if (!pool) throw new Error('USDT/WBNB 0.05% not in a fresh BNB snapshot');
const quote = await quoteExactInputSingle({
  chainId: 56,
  pool: pool.address,
  tokenIn: '0x55d398326f99059fF775485246999027B3197955',
  amountIn: '1000000000000000000' // 1 USDT (18 decimals) on BNB Chain
});
console.log(quote.amountOut, quote.block); // raw WBNB; simulate again before any swap
```

The SDK checks `eth_chainId`, then at one block: QuoterV2 `factory()`, factory `getPool`, and QuoterV2 `quoteExactInputSingle`. It rejects the wrong chain, an unknown or unindexed pool, a token not in that pool, and a mismatched factory. It does not send transactions. A quote is not a promise of execution; requote close to use. `rpcUrl` is optional HTTPS override; the default is the deployment RPC.

There is no multi-hop path encoder and no exact-output helper in v1. Aggregators can quote each indexed pool and keep amounts as integers.

### SONEVIBE trading bots

[Run a live quote](../token.html#bots) or [download the Node starter](../token-docs.html#starter-block). For `v3_quote` use the following arguments, also accepted by `quoteExactInputSingle`:

```json
{"chainId":56,"pool":"0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8","tokenIn":"0x55d398326f99059fF775485246999027B3197955","amountIn":"1000000000000000000"}
```

Expect fee `10000` (1%) and output token `0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99`. Both tokens use 18 decimals. For a sell, use that output address as `tokenIn` and choose a new raw amount. The SDK rejects zero output and global price-limit hits: with no custom limit a partial fill can still return positive output. Compare both directions and several sizes; gas is separate. Never sign from a snapshot or cached quote.

## LP providers

Use [opportunities.json](../api/v1/opportunities.json) or `getFeed('opportunities', chainId)` only when `sources[].fresh` is true. Match indexed sources by chain, factory and block. Join pool, liquidity and fee rows by `chainId` and `address`; contracts are per chain. A missing candidate is not a zero fee observation.

[Compare BNB V3 pools](../token.html#activity). In [BNB stats](../data/v3-stats.json), compare `volume24h.usd` to positive `tvlUsd` only for `tvlMethod: independent-price-v1` and `tvlComplete: true`. This is turnover, not yield. Compare `fees24h.lpUsd` separately: it estimates all in-range LPs' fees using the snapshot protocol share. Do not reconstruct fee APR from displayed TVL; BNB uses `aprBasisUsd`. Fee APR is variable, not guaranteed.

Run this read-only screen in Node 20+ or a browser. It keeps each fee tier separate and skips pools without comparable data. Volumes exclude swaps with no priced stablecoin leg.

```js
const response = await fetch('https://sonevibe.github.io/Lending/data/v3-stats.json');
if (!response.ok) throw new Error(`Stats HTTP ${response.status}`);
const s = await response.json();
const age = Math.floor(Date.now() / 1000) - s.updatedAt;
if (s.schemaVersion !== 1 || s.chainId !== 56 ||
    s.factory.toLowerCase() !== '0xe8f28c9702526a309ef7b74c3b9d7579861b5fe0' ||
    !Number.isSafeInteger(s.updatedAt) || age < 0 || age >= 7200 ||
    s.window.seconds !== 86400 || s.window.toTimestamp !== s.updatedAt)
  throw new Error('Stale or unexpected BNB snapshot');
console.log('BNB block', s.window.toBlock, new Date(s.updatedAt * 1000).toISOString());
const rows = [];
for (const p of s.pools) {
  const volume = p.volume24h?.usd, tvl = p.tvlUsd, lpFees = p.fees24h?.lpUsd;
  if (p.tvlMethod !== 'independent-price-v1' || p.tvlComplete !== true ||
      ![volume, tvl, lpFees].every(n => Number.isFinite(n) && n >= 0) || tvl === 0) continue;
  rows.push({ pool: p.address, fee: p.fee, volume, tvl, lpFees, turnover: volume / tvl });
}
console.table(rows.sort((a, b) => b.volume - a.volume));
```

Check both sides with QuoterV2, then evaluate tick spacing, time in range, inventory at the bounds, divergence loss and rebalancing gas. [Simulate a launch-pool bid](../token.html#earn) and [review the LP checklist](../token-docs.html#liquidity). The SDK does not build deposits or manage positions.

Keep signing separate. Before every transaction check the intended chain (56 for BNB), spender and recipient. Use exact-amount approvals, fresh simulations, slippage bounds (default 0.5%) and a 20-minute deadline. Never ask for a private key.

## Local MCP (stdio)

From a checkout of this repository, Node 20+:

```json
{
  "mcpServers": {
    "sonevibe-v3": {
      "command": "node",
      "args": ["/absolute/path/to/sonevibe-v3-unified/scripts/agent-api/mcp.mjs"]
    }
  }
}
```

There is no hosted MCP endpoint. The process speaks newline-delimited JSON-RPC on stdin/stdout.

Tools: `v3_networks`, `v3_pools`, `v3_liquidity`, `v3_fees`, `v3_contracts`, `v3_opportunities` (optional `chainId`) and `v3_quote` (`chainId`, `pool`, `tokenIn`, `amountIn`). Quotes use that network's published RPC, not a URL supplied in the tool call. All tools are read-only.

## Maintenance

`node scripts/agent-api/build.mjs` writes the six feeds. `--check` fails if they are out of date. `node --test scripts/agent-api/*.test.mjs` is the offline suite.

The `agent-api` workflow rebuilds on a 20-minute schedule and manual dispatch, and commits only when the JSON bytes change. It does not modify stats files. Stats workflows that commit with `GITHUB_TOKEN` do not start this workflow by themselves; the schedule picks up new snapshots. If a stats push races a rebuild, the job fetches main again and regenerates.

## Limits

Feeds can be up to a schedule interval behind the latest stats, plus Pages caching. Freshness is 2 hours after the snapshot time, same as V3 analytics. Spot-derived USD prices and APRs can be manipulated and are not guaranteed. The builder checks chain and factory in the checked-in files; the SDK quote path checks the RPC chain and factory registry. Neither path verifies full runtime bytecode (use `scripts/v3-stats` and the V3 page for that). v1 quotes one indexed hop. A pool created after the snapshot is not in the feeds until the indexer publishes it.
