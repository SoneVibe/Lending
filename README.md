# SoneVibe

[![forge-test](https://github.com/SoneVibe/Lending/actions/workflows/forge-test.yml/badge.svg)](https://github.com/SoneVibe/Lending/actions/workflows/forge-test.yml)
[![v3-stats](https://github.com/SoneVibe/Lending/actions/workflows/v3-stats.yml/badge.svg)](https://github.com/SoneVibe/Lending/actions/workflows/v3-stats.yml)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg)](LICENSE)

SoneVibe is a decentralized exchange. The home page is **SoneVibe DEX V3**: concentrated liquidity on BNB Chain, Ethereum, Base, Soneium, Astar and Polkadot Hub. Legacy V2 remains available and is labeled as V2.

**[Don't trust our liquidity. Measure it.](https://sonevibe.github.io/Lending/#measure)** Compare three-block medians of direct V3 quotes for BNB DAI/USDT. [Integration Kit](docs/examples/integration-kit.md) · [Shareable AI context](https://sonevibe.github.io/Lending/context.md) · [Copy current metrics and fee split](https://sonevibe.github.io/Lending/#briefing)

- **SoneVibe DEX V3**: concentrated-liquidity swaps and positions (Uniswap V3-style core). Enabled fee tiers are listed per network in the deployment files.
- **Legacy V2**: a constant-product DEX with a flat 0.25% swap fee on BNB Chain. It is not the default home experience.

**Live app:** https://sonevibe.github.io/Lending/ · **V3:** https://sonevibe.github.io/Lending/v3.html · **Agent feeds:** https://sonevibe.github.io/Lending/api/v1/networks.json

| Desktop | Mobile |
| --- | --- |
| ![SoneVibe DEX V3 on desktop](.github/assets/v3-desktop.jpg) | ![SoneVibe DEX V3 on mobile](.github/assets/v3-mobile.jpg) |

## Features

- **Swap:** best route across enabled fee tiers and multi-hop paths through WBNB/USDT, exact-input and exact-output modes, live price impact from pool prices, BNB ⇄ WBNB wrap and unwrap.
- **Liquidity:** create positions with a range bar and presets, linked deposit amounts, increase and remove liquidity, collect fees, and receive native BNB.
- **Positions:** read directly from the position manager NFT, with token amounts, range status and uncollected fees. LP performance can compare a reconciled position with holding the deposited tokens. Missing history stays unavailable.
- **Pools and stats:** pools found through the factory, on-chain TVL, plus 24h volume, fees and fee APR from a static file built by a GitHub Actions indexer ([`scripts/v3-stats`](scripts/v3-stats)), and a fee calculator that estimates earnings for a USD amount and price range.
- **Wallets:** MetaMask, Trust Wallet, other EIP-6963 browser wallets, and WalletConnect. Mobile browsers get "Open in app" deep links.
- **Safety:** exact-amount approvals only, minimum-received checks with editable slippage (default 0.5%), a 20-minute deadline, a chain check before every transaction, and contract bytecode verification on page load.

APR and fees are variable, not guaranteed. Network snapshots are built from on-chain events.

## Contracts (BNB Chain)

### SoneVibe DEX V3

| Contract | Address |
| --- | --- |
| Factory | [`0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0`](https://bscscan.com/address/0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0) |
| NonfungiblePositionManager | [`0x15E861a0b6f6AD1646a3002cfA924D59b114663C`](https://bscscan.com/address/0x15E861a0b6f6AD1646a3002cfA924D59b114663C) |
| SwapRouter | [`0xfb1c199B8C6F906F86961E9b6943edE918Bf454c`](https://bscscan.com/address/0xfb1c199B8C6F906F86961E9b6943edE918Bf454c) |
| QuoterV2 | [`0x923dc2618Ba7ADe88f9e8CF41b9dF8ea581b3F94`](https://bscscan.com/address/0x923dc2618Ba7ADe88f9e8CF41b9dF8ea581b3F94) |
| NonfungibleTokenPositionDescriptor | [`0xBC18B814b5230a2F25f4D4118E21F343510c83D3`](https://bscscan.com/address/0xBC18B814b5230a2F25f4D4118E21F343510c83D3) |
| NFTDescriptor (library) | [`0xFA86B4BFc333eB7aCCa21E1099f72628076756C3`](https://bscscan.com/address/0xFA86B4BFc333eB7aCCa21E1099f72628076756C3) |
| WBNB | [`0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`](https://bscscan.com/address/0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c) |

The sources in [`contracts/v3`](contracts/v3) are unmodified Uniswap v3-core `v1.0.0` and v3-periphery `v1.3.0`. The deployed runtime bytecode of all six contracts matches a build of those sources; re-check it with `cd scripts/v3-stats && npm ci && npm run verify-deployment`. Details, pools and ABIs: [contracts/v3/DEPLOYMENTS.md](contracts/v3/DEPLOYMENTS.md). Machine-readable: [`docs/deployments/bsc.json`](docs/deployments/bsc.json).

### SoneVibe V2 (for aggregators)

- Factory: [`0x26b13e7e923e964b0514B3167A90901B49DAe205`](https://bscscan.com/address/0x26b13e7e923e964b0514B3167A90901B49DAe205)
- Router: [`0xa393E76bE079cF1ccf684D0f815795Dde248f157`](https://bscscan.com/address/0xa393E76bE079cF1ccf684D0f815795Dde248f157)
- Init code hash: `0x87b780b5d19df9ad0d4c866dcd6b169f14846fb24232a128b678c5bdb395b012`
- Fee: 0.25% per swap (`amountIn * 9975 / 10000`). With `feeTo` set, liquidity providers receive 0.2083% and the protocol treasury receives 0.0417%.

Pair addresses are CREATE2 from the factory and the init code hash. On BNB Chain one address is both factory `owner` and `feeToSetter`. It controls factory settings and pair creation and cannot move tokens out of pairs. The same address owns the router and can recover tokens or BNB sent to the router. Full details: [contracts/README.md](contracts/README.md).

Arbitrum is maintenance only. Older deployments on other networks are retired and listed as legacy in [contracts/README.md](contracts/README.md).

## Architecture

```
docs/                 Static site served by GitHub Pages (no build step)
  v3.html, v3-*.html  SoneVibe DEX V3, one page per network (ethers v6 from a pinned CDN with SRI)
  js/v3/              The V3 app shared by those pages: app.js, chains.js (networks), math.js
  css/v3.css          V3-only styles on top of the shared css/style.css
  data/v3-stats.json  Stats file written by the indexer workflow
  llms.txt, agents.json, pools.json   Machine-readable indexes for agents
  deployments/bsc.json, abi/v3/       V3 addresses and ABIs
scripts/v3-stats/     Node indexer (PoolCreated + Swap logs -> v3-stats.json) and deployment check
.github/workflows/    forge-test (contracts), network stats indexers and agent feeds
contracts/, test/     Solidity sources and Foundry tests
```

The Integration Kit reads public feeds and network RPCs directly. It needs no hosted API server, wallet or tracking.

## Local development

```bash
# Serve the site
cd docs && python3 -m http.server 8765
# open http://127.0.0.1:8765/v3.html

# Rebuild the stats file, or check the V3 deployment bytecode (Node 20+)
cd scripts/v3-stats && npm ci && npm run build
npm run verify-deployment

# Contracts
forge build && forge test
```

See [AGENTS.md](AGENTS.md) for the test checklist and the safety rules for code that moves funds.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## License

GPL-3.0-or-later for files without their own header; see [LICENSE](LICENSE). Files with an SPDX header keep that license, including the upstream Uniswap V3 sources (GPL-2.0-or-later, and BUSL-1.1 core files whose change date has passed). Third-party credits: [NOTICE.md](NOTICE.md).

## Official links

- Website: https://sonevibe.github.io/Lending/
- X: https://x.com/Sonevibe
- Telegram: https://t.me/SoneVibe
- Discord: https://discord.gg/DV8GYUPDn2

## Security and risk

Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

DeFi carries risk, including smart-contract risk, price impact and impermanent loss. Nothing in this repository is financial advice. The SoneVibe team never sends the first DM and never asks for private keys or seed phrases.
