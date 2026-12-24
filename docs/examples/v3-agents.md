# SoneVibe DEX V3 — read-only integrations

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
const pool = (await getPools(56)).find(p => p.active && p.token0.symbol === 'USDT' && p.token1.symbol === 'WBNB');
const quote = await quoteExactInputSingle({
  chainId: 56,
  pool: pool.address,
  tokenIn: pool.token0.address,
  amountIn: '1000000000000000000' // 1 USDT (18 decimals) on BNB Chain
});
console.log(quote.amountOut, quote.block); // raw WBNB; simulate again before any swap
```

The SDK checks `eth_chainId`, then at one block: QuoterV2 `factory()`, factory `getPool`, and QuoterV2 `quoteExactInputSingle`. It rejects the wrong chain, an unknown or unindexed pool, a token not in that pool, and a mismatched factory. It does not send transactions. A quote is not a promise of execution; requote close to use. `rpcUrl` is optional HTTPS override; the default is the deployment RPC.

There is no multi-hop path encoder and no exact-output helper in v1. Aggregators can quote each indexed pool and keep amounts as integers.

## LP providers

Use [opportunities.json](../api/v1/opportunities.json) or `getFeed('opportunities', chainId)` only when `sources[].fresh` is true. Join with liquidity and contracts by `chainId` and `address`. Concentrated-liquidity deposits need a tick range, token amounts and NonfungiblePositionManager; this SDK does not build those transactions. Historical 24h LP fees divided by TVL is the snapshot fee APR. Variable, not guaranteed. A candidate can go stale or leave the list after the next snapshot.

When helping a user, keep exact-amount token approvals, slippage bounds and a deadline, and let the user's wallet sign. Never ask for a private key.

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
