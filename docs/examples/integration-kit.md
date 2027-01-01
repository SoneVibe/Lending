# SoneVibe DEX V3 · Integration Kit

**Goal: first discovery and quote in under five minutes** with a working RPC and Node 20+. Not a promise of pool funding, indexing time, third-party listing or execution. Direct ERC-20 pairs only. No wallet, keys, signing or broadcast.

## One live quote

From the [repository](https://github.com/SoneVibe/Lending) root:

```sh
npm ci --prefix scripts/v3-stats --ignore-scripts --no-fund --no-audit
node scripts/v3-stats/kit/route.mjs
```

The command reuses the indexer's pinned ethers v6 dependency, **not** the indexer. It looks up 1 DAI → USDT on BNB Chain (56) directly in the factory. Check the JSON `block`, `timestamp`, `pool`, `tickSpacing`, `amountOut` and `gasEstimate` (Quoter units, not transaction cost). Both tokens have 18 decimals on this network. To try another HTTPS RPC set `V3_RPC_URL`. Use a trusted endpoint that supports batched calls and recent numbered blocks.

Offline checks after installation: `node --test scripts/v3-stats/kit/router.test.mjs`. The fixtures include a pool and fee absent from the index, a reorg, partial fills and decoded unsigned calls.

| BNB DAI / USDT fee (millionths) | Rate | Tick spacing | Factory pool |
| --- | --- | --- | --- |
| 10 | 0.001% | 1 | [0x0009fcd87f7534f19b7352E0422c7273B2b50b55](https://bscscan.com/address/0x0009fcd87f7534f19b7352E0422c7273B2b50b55) |
| 50 | 0.005% | 1 | [0xAD50044196b6c412Cf73070bD987b71dd2a88b16](https://bscscan.com/address/0xAD50044196b6c412Cf73070bD987b71dd2a88b16) |

Don't filter by a standard fee enum or infer spacing from fee. Use [networks.json](https://sonevibe.github.io/Lending/api/v1/networks.json) for starting tiers and [contracts.json](https://sonevibe.github.io/Lending/api/v1/contracts.json) for per-chain addresses. Match the deployment manifest. The original [SDK and MCP](https://sonevibe.github.io/Lending/examples/v3-agents.md) still quote **indexed** pools only.

## Add a direct edge to a router

Import [router.js](https://sonevibe.github.io/Lending/api/v1/router.js) with ethers v6. In a local checkout, `sdk.js` reads the JSON beside it; update your checkout when onboarding a new network. In a browser on SoneVibe Home:

```js
const { createRouter } = await import('./api/v1/router.js');
const dex = await createRouter(window.ethers, { chainId: 56 });
const edge = {
  tokenIn: '0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3',
  tokenOut: '0x55d398326f99059fF775485246999027B3197955',
  fee: 50, amountIn: '1000000000000000000'
};
console.log(await dex.discover(edge)); // including no pool or uninitialized
console.log(await dex.quote(edge));    // throws if not a full fill
```

Index by chain, factory, sorted addresses **and fee**. Reverse the addresses to quote the other direction. Use positive raw integer strings, not floating point. Each call uses one fresh block (60s max age), rechecks its hash and chain, and checks the factory, owner, wrapper, QuoterV2, `feeAmountTickSpacing`, `getPool`, pool immutables and token decimals. On failure discard the result; never mix blocks or assume an empty response means zero. Compare full outputs after accounting for gas in your own router.

### Prepare only, never sign

Run any [example](https://github.com/SoneVibe/Lending/tree/main/scripts/v3-stats/kit) with `RECIPIENT` set to **your public address**. TypeScript uses the module directly (Node 22.18+); Python 3 and Rust 1.75+ invoke the local Node JSON bridge, so all three use the same validation.

```sh
node scripts/v3-stats/kit/example.mts "$RECIPIENT"
python3 scripts/v3-stats/kit/example.py "$RECIPIENT"
rustc --edition 2021 scripts/v3-stats/kit/example.rs -o /tmp/sonevibe-kit
/tmp/sonevibe-kit "$RECIPIENT"
```

`dex.prepare({ ...edge, recipient, slippageBps: 50 })` discovers and requotes both tokens for the requested tier, verifies the SwapRouter binding, and returns the quote plus unsigned `approval` and `swap` objects (`chainId`, `to`, `value`, `data`). Both examples' tiers are independent samples, not a same-block ranking. Approval is exactly `amountIn` to SwapRouter; omit if allowance suffices. `exactInputSingle` uses a positive minimum (floor after slippage, default 0.5%), deadline block time + 1,200 seconds and no custom price limit. Global price-limit hits are rejected even when output is positive.

The kit does not validate your balance, allowance, token transfer behavior or eventual execution. Reject untrusted, taxed or rebasing tokens. Before **each** transaction verify chain, recipient, spender, addresses and amount. Requote after any approval and simulate the exact call from the actual sender before signing elsewhere. A Quoter simulation cannot guarantee settlement.

## Discover before the next snapshot

For a known pair, call `discover` immediately with any candidate fee, even one not in a feed. For unknown pairs, start at a trusted snapshot's `sources[].block` (or the factory deployment block for a full backfill).

**For BNB `scan`, set `V3_RPC_URL` to an HTTPS RPC that supports `eth_getLogs` for the requested range.** The default BNB dataseed RPC rejects log queries with `limit exceeded`. Some providers also restrict historical data. Direct `discover` and `quote` do not require logs. Example replay of BNB's fee-10 creation:

```sh
V3_RPC_URL=https://bsc.mytokenpocket.vip node scripts/v3-stats/kit/route.mjs scan '{"chainId":56,"fromBlock":140573409}'
```

```js
const scanner = await createRouter(ethers, { chainId: 56, rpcUrl: process.env.V3_RPC_URL }); // Node
let page = await scanner.scan({ fromBlock });
// Process page.events, then persist the page.cursor together with your index.
page = await scanner.scan({ cursor: page.cursor });
```

Each page covers at most 500 blocks. Continue until `cursor.block === page.block`, then poll with that cursor (e.g. every 30s). Do not advance on errors. Deduplicate by chain, factory and event `id` (block hash + log index). Keep recent checkpoints: on a reorg discard orphaned events and resume from the last matching checkpoint, or rebuild from a confirmed anchor. Wait for chain-appropriate finality before relying on a new edge.

`FeeAmountEnabled` adds a tier, **not a market**. `PoolCreated` gives addresses and spacing, **not a price**. Pass `{tokenIn: event.token0, tokenOut: event.token1, fee: event.fee}` to `discover`, and retry after initialization or liquidity changes. LP bots can inspect `tick`, `sqrtPriceX96`, `liquidity` (in-range units, not TVL) and spacing immediately. Quote both sides and sizes; only a full quote admits a route. Join subsequent [liquidity, fees and LP candidates](https://sonevibe.github.io/Lending/examples/v3-agents.md) by network, factory, block and pool. Evaluate range risk, inventory and gas. Fee APR is variable, not guaranteed.

## Don't trust our liquidity. Measure it.

[Run the BNB comparison](https://sonevibe.github.io/Lending/#measure) or call `measure(ethers)` from [measure.js](https://sonevibe.github.io/Lending/api/v1/measure.js). It samples 1, 10, 100, 250, 500 and 1,000 tokens in both directions at the same block, using SoneVibe's published tiers and the following fixed peer samples:

- [Uniswap V3](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-bnb-deployments): 100/500/3000/10000. Factory `0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7`, QuoterV2 `0x78D78E420Da98ad378D7799bE8f4AF69033EB077`.
- [PancakeSwap V3](https://developer.pancake.xyz/contracts/v3/addresses): 100/500/2500/10000. Factory `0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865`, QuoterV2 `0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997`.

Outputs include pool fees, **not gas**. For each size and direction, compare the highest full output per venue using exact raw units. Equal leaders tie. A row needs full quotes from at least two venues to rank. A positive difference means the peer returned more than SoneVibe among the full quotes observed, in units of the output token.

Each row counts failed pool checks, failed or missing quotes and partial fills as excluded tiers. Expand the row to see why. Absent or uninitialized pools were not quoted and do not count as failed attempts. A failed venue check is shown separately. This is not a survey of every tier, multi-hop path, split or execution cost, and never selects an app route.
