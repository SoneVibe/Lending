# SoneVibe V3 analytics

Builds the daily volume file for the Analytics page (V3 tab) from BNB Chain logs. The file is **not** committed to `main`. `.github/workflows/v3-analytics.yml` pushes it, and its confirmed-block cache, only to the orphan branch `data/v3-analytics`.

The page reads:

`https://raw.githubusercontent.com/SoneVibe/Lending/data/v3-analytics/v3-analytics.json`

Headline cards and the pool table on the page still come from `docs/data/v3-stats.json`.

## Run locally

```sh
cd scripts/v3-analytics
npm ci
node index.mjs
```

Output defaults to `scripts/v3-analytics/out/` (gitignored). Nothing is written into `docs/data/`.

| Env var | Default | Meaning |
| --- | --- | --- |
| `V3_ANALYTICS_OUT` | `out/v3-analytics.json` | Daily file. |
| `V3_ANALYTICS_CACHE` | `out/cache.json` | Confirmed blocks already scanned. |
| `V3_ANALYTICS_BUDGET_MS` | `480000` (8 min) | Stop the scan, save the cache, and do not mark the daily file ready. Must stay several minutes under the workflow `timeout-minutes` (15). |
| `V3_ANALYTICS_RPCS` | public keyless BNB Chain RPCs | Comma-separated `https` URLs with no user, password, query string, or key-like path. |
| `V3_ANALYTICS_LOG_RANGE` | `5000` | Max blocks per `eth_getLogs` call. Halved when a node rejects the range. |

`node index.mjs --days <unix-seconds>` prints the UTC day buckets for a 7-day window ending at that timestamp and does not touch the network.

## What a run guarantees

- Each log chunk is kept only when two different RPCs return the same `eth_getLogs` result, deduped on `blockHash`, `transactionHash`, and `logIndex`.
- If a chunk cannot be confirmed, that chunk is not stored and the previous ready file is not replaced.
- If the 8-minute budget runs out (the first run backfills from the factory deploy block), the cache is saved and the daily file is left unpublished, or written with `"ready": false` when no ready file exists. The next run continues from the cache. The page shows "Daily breakdown unavailable" until `"ready": true`.
- Prices follow `scripts/v3-stats`: stablecoins at $1, WBNB from the SoneVibe V3 USDT/WBNB pool (PancakeSwap V2 if that pool has no liquidity), other tokens through a V3 pool against USDT or WBNB. Unpriced pools are left out of the totals.

## JSON shape

`ready: false` (backfill still going):

```json
{
  "schemaVersion": 1,
  "chainId": 56,
  "factory": "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0",
  "updatedAt": 0,
  "ready": false
}
```

`ready: true`:

```json
{
  "schemaVersion": 1,
  "chainId": 56,
  "factory": "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0",
  "updatedAt": 0,
  "updatedAtIso": "2026-12-05T00:00:00.000Z",
  "ready": true,
  "window": {
    "seconds": 604800,
    "fromTimestamp": 0,
    "toTimestamp": 0,
    "fromBlock": 0,
    "toBlock": 0
  },
  "totals": {
    "volume7dUsd": 0,
    "fees7dUsd": 0,
    "swaps7d": 0,
    "daily": [
      { "day": "YYYY-MM-DD", "volumeUsd": 0, "feesUsd": 0, "swaps": 0, "partial": true }
    ]
  },
  "pools": [
    {
      "address": "0x…",
      "fee": 500,
      "token0": { "address": "0x…", "symbol": "USDT", "decimals": 18 },
      "token1": { "address": "0x…", "symbol": "WBNB", "decimals": 18 },
      "priced": true,
      "volume7dUsd": 0,
      "fees7dUsd": 0,
      "swaps7d": 0,
      "daily": [
        { "day": "YYYY-MM-DD", "volumeUsd": 0, "feesUsd": 0, "swaps": 0, "partial": false }
      ]
    }
  ]
}
```

`daily` is oldest first and covers every UTC day that overlaps the last `7 * 86400` seconds (7 days when the window starts at midnight, otherwise 8). Days with no swaps are zeros. `partial: true` means that calendar day is only partly inside the window, which is normal for the first and last day. `volumeUsd` is swap input valued at the snapshot price. `feesUsd` is input amount × the pool fee tier. An unpriced pool has `volumeUsd: null` and `feesUsd: null` (not a guessed zero) and is excluded from `totals`.

## Disable the workflow

GitHub → Actions → **v3-analytics** → **⋯** → **Disable workflow**. Scheduled and manual runs stop. The `data/v3-analytics` branch is not deleted. Enable the workflow again to resume. The cache on that branch is reused, so a long backfill does not start over.
