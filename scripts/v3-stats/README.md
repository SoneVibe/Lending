# SoneVibe V3 stats

Builds `docs/data/v3-stats.json` (TVL, 24h and 7d volume, fees, fee APR, and `totals.daily7d`) from BNB Chain. There is no third-party indexer. `.github/workflows/v3-stats.yml` runs it on the hourly schedule. The first run after a missing or rejected checkpoint scans from factory deployment block 137120115. Later runs rescan the last 64 blocks plus the blocks since the anchor.

The public JSON is written only when that scan has reached the snapshot block. A partial backfill updates `scripts/v3-stats/checkpoint.json` and leaves the previous JSON in place.

## Base (8453)

Run `V3_STATS_NETWORK=base node index.mjs` from this directory. Base has its own
`v3-stats-base.yml` workflow with the same job shape as BNB `v3-stats.yml`:
hourly cron backup plus a ~45 minute self-relaunch chain (`workflow_dispatch`),
optional `V3_STATS_BASE_RPCS` repository secret, `checkpoint-base.json`, and
`docs/data/v3-stats-base.json`. Without the selector the existing BNB job and
paths are unchanged. For an independent recount, run
`V3_STATS_NETWORK=base node recount.mjs ../../docs/data/v3-stats-base.json`.

The Base scanner starts at factory block `0x4113a3a`. Confirmed `PoolCreated`
and `FeeAmountEnabled` logs discover new pools and tiers without a token/pool
allowlist. The snapshot includes the confirmed block hash, enabled tiers and
their tick spacing. Native USDC and standard-bridge USDT are identified by their Base addresses ([USDT registry](https://github.com/ethereum-optimism/ethereum-optimism.github.io/blob/master/data/USDT/data.json)); swaps and
balances use each ERC-20's own decimals (USDC 6, WETH 18). Volume counts the
stablecoin side once (input only for USDC/USDT), and USD fees use the actual pool tier. WETH and other tokens
are valued for TVL from active pools anchored to USDC or USDT, never a BNB price. When
no pools exist TVL and swap totals are zero and fee APR is null.

## Soneium (1868)

Run `V3_STATS_NETWORK=soneium node index.mjs` from this directory. Soneium has its own
`v3-stats-soneium.yml` workflow with the same job shape as Base `v3-stats-base.yml`:
hourly cron backup plus a ~45 minute self-relaunch chain (`workflow_dispatch`),
optional `V3_STATS_SONEIUM_RPCS` repository secret, `checkpoint-soneium.json`, and
`docs/data/v3-stats-soneium.json`. The scanner starts at factory block `31935876`.
Confirmed `PoolCreated` and `FeeAmountEnabled` logs discover new pools and tiers.
TVL is anchored to Soneium bridged USDC (`0xbA9986D2381edf1DA03B0B9c1f8b00dc4AacC369`, USDC.e, 6 decimals)
and USDT (`0x3A337a6adA9d885b6Ad95ec48F9b75f197b5AE35`, 6 decimals), each treated as $1.
WETH is the OP Stack predeploy `0x4200000000000000000000000000000000000006`.
Those stablecoin addresses are not the Base or BNB lists. When no pools exist, TVL and swap totals are zero and fee APR is null.

## Astar (592)

Run `V3_STATS_NETWORK=astar node index.mjs` from this directory. Astar has its own
`v3-stats-astar.yml` workflow with the same job shape as Base `v3-stats-base.yml`:
hourly cron backup plus a ~45 minute self-relaunch chain (`workflow_dispatch`),
optional `V3_STATS_ASTAR_RPCS` repository secret, `checkpoint-astar.json`, and
`docs/data/v3-stats-astar.json`. The scanner starts at factory block `15857659`.
Confirmed `PoolCreated` and `FeeAmountEnabled` logs discover new pools and tiers.
Public `eth_getLogs` on `https://evm.astar.network` accepts at most 1024 blocks, so the
log window stays 900 and `V3_STATS_STEP` stays 100000.
TVL is anchored to Astar USDC (`0x6a2d262D56735DbA19Dd70682B39F6bE9a931D98`, cBridge, 6 decimals),
cBridge USDT (`0x3795C36e7D12A8c252A20C5a7B455f7c57b60283`, 6 decimals), and Statemint USDT
(`0xfFFfffFF000000000000000000000001000007C0`, 6 decimals), each treated as $1.
WASTR is canonical `0x37795FdD8C165CaB4D6c05771D564d80439CD093`.
Those stablecoin addresses are not the Base or BNB lists. When no pools exist, TVL and swap totals are zero and fee APR is null.

## Polkadot Hub (420420419)

Run `V3_STATS_NETWORK=polkadot-hub node index.mjs` from this directory. Polkadot Hub has its own
`v3-stats-polkadot-hub.yml` workflow with the same job shape as Base `v3-stats-base.yml`:
hourly cron backup plus a ~45 minute self-relaunch chain (`workflow_dispatch`),
optional `V3_STATS_POLKADOT_HUB_RPCS` repository secret, `checkpoint-polkadot-hub.json`, and
`docs/data/v3-stats-polkadot-hub.json`. The scanner starts at factory block `24275693`.
The cron minute is 5, staggered from BNB (41), Base (17), Astar (29), and Soneium (53).

Confirmed `PoolCreated` and `FeeAmountEnabled` logs discover pools and tiers that were
opened by a normal Ethereum transaction. Substrate `Revive.call` emits no `eth_getLogs`,
so those calls are invisible to a log-only scan. After the log scan, the indexer calls
`factory.getPool(tokenA, tokenB, fee)` for every pair among the tokens in
`docs/deployments/polkadot-hub.json` (and the stable anchors and WDOT) at fee tiers
500, 3000, and 10000, and it also reads any pool listed in that file. TVL, in-range
liquidity, and the spot still come from `balanceOf`, `slot0`, and `liquidity` at the
snapshot block. They are not summed from transfer events.

On 2026-12-11 both `https://eth-rpc.polkadot.io` and `https://blockscout.polkadot.io/api/eth-rpc`
accepted `eth_getLogs` spans of 1,000,000 blocks (factory address filter). The log window
stays 10000, inside that cap, and `V3_STATS_STEP` stays 100000. Each chunk is kept only
when those two endpoints agree.

TVL is anchored to Asset Hub native ERC-20 precompiles checked with `symbol()`, `name()`,
`decimals()`, and `totalSupply()` on `https://eth-rpc.polkadot.io`:
USDt (`0x000007c000000000000000000000000001200000`, asset 1984, Tether USD, 6 decimals)
and USDC (`0x0000053900000000000000000000000001200000`, asset 1337, USD Coin, 6 decimals),
each treated as $1. WDOT is `0xaf905e66038EcE89e03D843B35a11D262053B630` (Wrapped DOT, 18 decimals).
Those stablecoin addresses are not the Base, BNB, Soneium, or Astar lists. When no pools exist, TVL and swap totals are zero and fee APR is null.

WDOT emits `Transfer` from `0x0000000000000000000000000000000000000000` to the user alongside `Deposit`, and `Transfer` from the user to that zero address alongside `Withdrawal`. That pair is one mint or one burn. The indexer keeps the zero-address `Transfer` and drops the matching `Deposit` or `Withdrawal`. It does not add either event on top of `balanceOf`, and it does not add them to volume. Volume still comes only from pool `Swap` logs.

## Run locally

```sh
cd scripts/v3-stats
npm ci
npm test
node index.mjs
```

Do not commit a checkpoint produced on a laptop. The first checkpoint has to come from the GitHub Actions rebuild.

| Env var | Default | Meaning |
| --- | --- | --- |
| `V3_STATS_RPCS` | public BNB Chain RPCs | Comma-separated RPC URLs. Two or more are required, because each `eth_getLogs` chunk is kept only when two endpoints agree. Set it as a repository secret to use private endpoints. Do not put an API key in the repo. NodeReal is not used. |
| `V3_STATS_OUT` | `docs/data/v3-stats.json` | Public output. Written atomically, and only for a complete snapshot. |
| `V3_STATS_STATE` | `scripts/v3-stats/checkpoint.json` | Version 2 checkpoint. Not served by GitHub Pages. |
| `V3_STATS_LOG_RANGE` | `5000` | Max blocks per `eth_getLogs` call. Halved on a real range error. |
| `V3_STATS_TO_BLOCK` | head minus 3 | Pin the snapshot block. Must be at least the factory deployment block. |
| `V3_STATS_BLOCK_HASH` | unset | When set, the confirmed hash of the snapshot block must match. |
| `V3_STATS_STEP` | `5000000` | Max new blocks in one invocation. A run that stops short saves the checkpoint and does not publish. |

## Volume, fees, and the ETH/USDT price

- **Volume** is the stablecoin side of each swap, counted once. Stablecoins are recognized by address (USDT, USDC, BUSD, FDUSD, USD1, DAI) and scaled by that token's decimals. Each stablecoin is treated as $1. This is a stablecoin amount, not a claim of literal USD, and it does not use a snapshot or spot price. Past stablecoin volume changes only when the swap set changes. If both tokens are stablecoins, only the input is counted.
- **No stablecoin leg.** Volume and fee USD are omitted together. The swap is counted once in `daily7d[].unpricedSwaps`. The input-token fee is kept (`history.unpricedFeesByToken` maps the token address to that amount in the token's own units) and is not reported as zero USD.
- **ETH/USDT spot** `0x60fD05b76425779c134EF7e2A9A8695D957a102e` is used for TVL only, and only when liquidity and `sqrtPriceX96` are non-zero and USDT per ETH is finite and positive. It is not manipulation-proof. It is not used for historical volume or fees. A different snapshot price changes TVL and does not change those figures.
- **Fees.** The token amount is the input times the pool's `PoolCreated` fee tier, divided by 1,000,000. Fee USD is the stable-leg volume times that same tier, divided by 1,000,000. For 1 ETH in and 1900 USDT out at tier 500, volume is 1900, the fee token is 0.0005 ETH, and fee USD is 0.95. `lpUsd` subtracts the protocol share in `slot0.feeProtocol` at the snapshot.
- **TVL** on BNB Chain uses independent prices only: stablecoins at $1, WBNB/ETH/BTCB from Chainlink BSC feeds, and SPCXB from DefiLlama when confidence is at least 0.9 and the timestamp is at most 1 hour old. SONEVIBE `0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99` is excluded by address. Any other token counts $0 and is listed in `unpricedTokens`. Before this change, WBNB TVL came from the SoneVibe V3 USDT/WBNB pool, or from PancakeSwap V2 when that pool had no liquidity. Displayed token `usd` prices still use that previous on-chain derivation. Other networks keep their previous TVL valuation.
- **Fee APR** = LP fees (24h) × 365 / `aprBasisUsd`. `aprBasisUsd` is the previous TVL basis. Variable, not guaranteed.
- **daily7d** is one row per UTC day in the 7-day window, oldest first: `{ day, volumeUsd, feesUsd, swaps, unpricedSwaps }`. Days with no swaps are zeros. The rows must sum to the 7-day totals or the file is not written.

## Activity coverage

Optional `activity24h` covers the same window as `totals.swaps24h`, including unpriced pool `Swap` events. `swaps` is the event count, `uniqueRecipients` counts distinct `recipient` addresses, `topRecipientSwaps` counts events for the busiest recipient, and `repeatRecipients` counts recipients in at least two distinct transactions. Multiple legs of one transaction can increase the event count without counting as a repeat. Routers and contracts can be recipients. Neither the 24h counts nor the volume and history separate experiments or automation from organic trading.

Recipients are only grouped in memory. On complete runs the indexer re-reads occupied 24h block ranges using the preferred RPC pair, checking log contents and matching each event to the indexed swaps. It stops starting new ranges after a minute. A shorter deployment history, read failure, disagreement or incomplete match yields `null`, never a partial count. Older snapshots omit the field. No checkpoint changes or address lists are needed.

## Checkpoint format (version 3)

`checkpoint.json` is `{ checksum, body }`. `checksum` is the SHA-256 of the canonical JSON body. On load the indexer checks:

- version 2, chain 56, factory, and deploy block 137120115
- the checksum
- `counts.pools` and `counts.swaps`
- every pool address, fee, tick spacing, and created block
- every swap block, pool address, and both amount strings
- the stablecoin legs match those amounts (so an input-only row, with the stablecoin output dropped, is rejected)
- the anchor block number is `cursor - 64` (or the block before deployment) and the anchor hash is 32 bytes
- all-time aggregates: non-negative integer stable-unit strings for volume and fees, swap counts, `unpricedFeesByToken`, and `aggregatedThroughBlock` at or before the anchor so the overlap replay cannot add those swaps again

Any mismatch discards the file and rebuilds from block 137120115. The public JSON is not replaced with a partial window. A version 2 checkpoint, which has no all-time aggregates, is not a seed.

`history` on the public file is the all-time total since factory deployment: `fromBlock` 137120115, `toBlock` the snapshot, `volumeUsd`, `feesUsd`, `swaps`, `unpricedSwaps`, and `unpricedFeesByToken`. Per-swap rows are only the 7-day window plus a margin. Older rows are folded into the checkpoint aggregates once.

The anchor hash is confirmed by two endpoints. If the chain disagrees, that is also a full rebuild. The following run replays the 64 blocks after the anchor, so a shallow reorg does not double-count.

## Manual rebuild

Use this when the checkpoint is missing, rejected, or no longer matches the chain. Run it from GitHub Actions, not from a laptop commit. The workflow already does it: with no valid checkpoint, `node index.mjs` scans from block 137120115 and writes the JSON only after the snapshot block is reached.

To reproduce one block, including the acceptance block 137675285:

```sh
cd scripts/v3-stats
npm ci --ignore-scripts --no-audit --no-fund
npm test
work=$(mktemp -d)
export V3_STATS_STATE="$work/checkpoint.json"
export V3_STATS_OUT="$work/v3-stats.json"
export V3_STATS_TO_BLOCK=137675285
export V3_STATS_BLOCK_HASH=0x162bf26c8337a5dd6beb454abccff913e6a24c24cd2169657b10a04c16ab1316
node index.mjs
node index.mjs
node recount.mjs "$V3_STATS_OUT"
```

The first command is the full rebuild. The second is the incremental run at the same block: it replays the 64-block overlap and must print the same totals. `recount.mjs` reads the logs again, does not open the checkpoint, and checks the counts, the USD figures, and that `daily7d` sums to the 7-day totals.

At block 137675285 the swap counts are 3 pools, 1598 swaps in 7 days, and 312 swaps in 24 hours. $9,588.02 is the previous input-times-spot volume at that block. It is not the target under the stablecoin rule.

If a run stops early (`V3_STATS_STEP`), it prints `BACKFILL` and does not touch the public file. Run it again with the same `V3_STATS_STATE` and no `--rebuild` flag is required: an invalid checkpoint rebuilds by itself. Leave `V3_STATS_TO_BLOCK` unset to follow the chain head.
