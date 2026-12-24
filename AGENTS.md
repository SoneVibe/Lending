# AGENTS.md

Guide for AI coding agents and human contributors working in this repository.

## What this repo is

SoneVibe, a DEX on BNB Chain (chainId 56). The site in `docs/` is served by GitHub Pages from `main` at https://sonevibe.github.io/Lending/. Changes to `docs/` on `main` go live, and some pages move real user funds.

## Layout

| Path | Contents |
| --- | --- |
| `docs/` | Static site, no build step. Shared: `css/style.css`, `css/swap-*.css`, `nav.js`, `config.js` |
| `docs/v3.html`, `docs/v3-base.html`, `v3-soneium.html`, `v3-astar.html`, `v3-polkadot.html` | SoneVibe DEX V3 pages, one per network. Each keeps its own `<head>` and texts; `<body data-chain>` picks the network |
| `docs/js/v3/app.js`, `chains.js`, `math.js`, `docs/css/v3.css` | The one V3 app behind the five pages (swap, positions, new position, pools) |
| `scripts/v3-parity/` | Tests for the V3 math and registry, and a headless Chrome comparison of the V3 pages against another git ref |
| `docs/data/v3-stats.json` | Stats written by `scripts/v3-stats` (do not edit by hand) |
| `docs/llms.txt`, `docs/agents.json`, `docs/pools.json`, `docs/abi/`, `docs/deployments/` | Machine-readable data for integrators (`deployments/bsc.json` and `abi/v3/` for V3) |
| `scripts/v3-stats/` | Node 20 indexer and `verify-deployment.mjs` (ethers pinned in `package-lock.json`) |
| `scripts/v3/` | V3 build and bytecode checks used by CI |
| `contracts/`, `test/`, `foundry.toml` | Solidity sources and Foundry tests |
| `archive/` | Historical files, not used by the site |

## Run and test locally

```bash
cd docs && python3 -m http.server 8765     # then open http://127.0.0.1:8765/v3.html
cd scripts/v3-stats && npm ci && npm run build   # rebuild docs/data/v3-stats.json
npm run verify-deployment                        # deployed V3 bytecode == contracts/v3 build
node --test scripts/v3-parity/test/*.test.mjs    # V3 math and network registry, from the repo root
node --test scripts/test-home-stats.mjs scripts/agent-api/*.test.mjs
node scripts/v3-parity/pages.mjs --home              # read-only Home quote, radar and layout
node scripts/v3-parity/pages.mjs --ref origin/main   # what the wallet is asked to sign, old vs new (sends nothing)
forge build && forge test                  # contracts
```

Before opening a PR that touches the V3 page, check in a real browser or headless Chrome:

- Viewports 1440x900 and 375x812.
- Zero console errors and no horizontal overflow.
- A live quote against the USDT/WBNB 0.05% pool `0x4d6d27e419181d384bb56d884e917eda1e5acd6e`.
- If you changed shared files (`style.css`, `nav.js`, `config.js`), smoke-test the other pages too.

Never send real transactions while testing. Use `eth_call` / `staticCall` to simulate new transaction paths.

## Safety rules for code that moves funds

These are non-negotiable:

1. **Exact-amount ERC-20 approvals only.** Never approve unlimited amounts.
2. Every swap and liquidity action enforces a minimum received / maximum spent from the user's slippage (default 0.5%) and a 20-minute deadline.
3. Check the app's target chain before every transaction: BNB `56` (`0x38`), Base `8453` (`0x2105`), Soneium `1868` (`0x74c`), Astar `592` (`0x250`), or Polkadot Hub `420420419` (`0x190f1b43`). Never reuse one network's addresses on another.
4. Keep the on-load contract verification (bytecode present, factory owner, fee tier spacing).
5. Keep the SRI `integrity` attributes on CDN scripts. Do not add new CDNs, trackers, analytics, or private-key / seed-phrase inputs.
6. Show only real data from the chain or from the stats file. Never invent TVL, volume or APR. Label APR "variable, not guaranteed".
7. Do not change contract addresses.
8. User-facing brand is "SoneVibe DEX V3" (short nav label "DEX V3"; URL stays `v3.html`) and UI text is in English.

## V3 networks (BNB Chain, Base, Soneium, Astar, Polkadot Hub)
- One app: anything that differs between networks is a field in `docs/js/v3/chains.js`. `app.js` must not name a network or hold a contract address (`chains.test.mjs` checks it). To add a network: a registry entry, a deployment file, a page with its own `<head>`, and the link in `docs/nav.js`.
- Addresses are read from the deployment file. The page stays closed when it is missing, has another chainId, or names a wrapped token other than the registry's.
- A change to swap, mint, increase, remove or collect needs a `pages.mjs` run on all five networks with zero calldata differences, or each difference explained in the PR.
- Manifests: `docs/deployments/base.json`, `soneium.json`, `astar.json`, `polkadot-hub.json`. Stats files: `docs/data/v3-stats-base.json`, `v3-stats-soneium.json`, `v3-stats-astar.json`, `v3-stats-polkadot-hub.json`, written by the matching `v3-stats-*.yml` workflows. A missing stats file (HTTP 404) or a snapshot with zero pools is left out of home totals. An enabled fee tier need not have a pool. For new positions, check the snapshot block/time before interpreting a missing pool.
- Analytics hashes: `#v3-base`, `#v3-soneium`, `#v3-astar`, `#v3-polkadot`. The default tab is still BNB V3. All of them use `docs/js/analytics-v3-stats.js`. Keep chain/factory checks and chain-specific pool and app links intact.
- Home (`docs/index.html`, `docs/landing.js`) is V3-only. Totals sum each fresh network snapshot once. Do not mix Legacy V2 into those totals, sum APRs, or replace missing/stale metrics with zero. Quotes on Home are read-only `eth_call`s and must reject partial fills. V2 pages stay available and must say Legacy V2.
- `docs/api/v1/` holds the public V3 feeds and `sdk.js`. Rebuild with `node scripts/agent-api/build.mjs`. The local MCP server is `node scripts/agent-api/mcp.mjs` and only reads those feeds or simulates quotes.
- LP performance on each V3 positions tab is read-only. It reports a cost basis only when the mint and later liquidity events reconcile with `positions()`. Otherwise it shows the reason.
- `docs/nav.js` supplies shared sidebar and mobile links for BNB, Base, Soneium, Astar, Polkadot, and Portal. Home and Docs have separate desktop links. Test home sums with `node --test scripts/test-home-stats.mjs` and tabs using `scripts/tests/analytics-tabs.py`. Public agent entry points: `docs/agents.json`, `docs/llms.txt` and `docs/api/v1/`.

## Contract addresses (BNB Chain)

V3:

- Factory `0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0`
- NonfungiblePositionManager `0x15E861a0b6f6AD1646a3002cfA924D59b114663C`
- SwapRouter `0xfb1c199B8C6F906F86961E9b6943edE918Bf454c`
- QuoterV2 `0x923dc2618Ba7ADe88f9e8CF41b9dF8ea581b3F94`
- NonfungibleTokenPositionDescriptor `0xBC18B814b5230a2F25f4D4118E21F343510c83D3` (NFTDescriptor library `0xFA86B4BFc333eB7aCCa21E1099f72628076756C3`)
- WBNB `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`
- Enabled fee tiers: 10, 50, 500, 3000 and 10000.

V2:

- Factory `0x26b13e7e923e964b0514B3167A90901B49DAe205`
- Router `0xa393E76bE079cF1ccf684D0f815795Dde248f157`

Full list: [contracts/README.md](contracts/README.md). V3 details and the machine-readable file: [contracts/v3/DEPLOYMENTS.md](contracts/v3/DEPLOYMENTS.md), `docs/deployments/bsc.json`. The V3 page reads its addresses from that JSON file, so keep the two in sync.

## Licensing

The repo is GPL-3.0-or-later ([LICENSE](LICENSE)) for files without a header. Never change or remove an existing `SPDX-License-Identifier` or upstream license file. Credit new third-party code in [NOTICE.md](NOTICE.md).

## Pull request workflow

1. Branch from `main` with a descriptive name (for example `feature/v3-...` or `fix/...`).
2. Keep changes focused. Page-specific CSS goes in the page's own stylesheet, not in shared files.
3. Fill in the PR template, including the test checklist and screenshots for UI changes.
4. CI (`forge-test`) must pass. A maintainer reviews and merges, and PRs are not self-merged.
