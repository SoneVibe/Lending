# SoneVibe

[![forge-test](https://github.com/SoneVibe/Lending/actions/workflows/forge-test.yml/badge.svg)](https://github.com/SoneVibe/Lending/actions/workflows/forge-test.yml)
[![v3-stats](https://github.com/SoneVibe/Lending/actions/workflows/v3-stats.yml/badge.svg)](https://github.com/SoneVibe/Lending/actions/workflows/v3-stats.yml)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg)](LICENSE)

SoneVibe is a decentralized exchange with SoneVibe V3 on **BNB Chain** (chainId 56), Base (8453), Soneium (1868), Astar (592) and Polkadot Hub (420420419), and the V2 DEX on BNB Chain and Arbitrum One. It has two parts:

- **SoneVibe DEX V3**: concentrated-liquidity swaps and positions (Uniswap V3-style core, fee tiers 0.05%, 0.3% and 1%) on all five chains.
- **SoneVibe V2**: a constant-product DEX with a flat 0.25% swap fee on BNB Chain and Arbitrum One.

**Live app:** https://sonevibe.github.io/Lending/ · **V3:** [BNB Chain](https://sonevibe.github.io/Lending/v3.html) · [Base](https://sonevibe.github.io/Lending/v3-base.html) · [Soneium](https://sonevibe.github.io/Lending/v3-soneium.html) · [Astar](https://sonevibe.github.io/Lending/v3-astar.html) · [Polkadot Hub](https://sonevibe.github.io/Lending/v3-polkadot.html)

| Desktop | Mobile |
| --- | --- |
| ![SoneVibe DEX V3 on desktop](.github/assets/v3-desktop.jpg) | ![SoneVibe DEX V3 on mobile](.github/assets/v3-mobile.jpg) |

## Features

- **Swap:** best route across enabled fee tiers and multi-hop paths through WBNB/USDT, exact-input and exact-output modes, live price impact from pool prices, BNB ⇄ WBNB wrap and unwrap.
- **Liquidity:** create positions with a range bar and presets, linked deposit amounts, increase and remove liquidity, collect fees, and receive native BNB.
- **Positions:** read directly from the position manager NFT, with token amounts, range status and uncollected fees.
- **Pools and stats:** pools found through the factory, on-chain TVL, plus 24h volume, fees and fee APR from a static file built by a GitHub Actions indexer ([`scripts/v3-stats`](scripts/v3-stats)), and a fee calculator that estimates earnings for a USD amount and price range.
- **Wallets:** MetaMask, Trust Wallet, other EIP-6963 browser wallets, and WalletConnect. Mobile browsers get "Open in app" deep links.
- **Safety:** exact-amount approvals only, minimum-received checks with editable slippage (default 0.5%), a 20-minute deadline, a chain check before every transaction, and contract bytecode verification on page load.

APR and fees are variable, not guaranteed. All numbers come from BNB Chain or from the stats file built from on-chain events.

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

## SoneVibe V3 on other chains

Factory, SwapRouter, NonfungiblePositionManager, and QuoterV2 on Base, Soneium, Astar, and Polkadot Hub. Fee tiers are 0.05%, 0.3%, and 1%. Fee APR is variable, not guaranteed. Addresses are copied from the deployment manifests.

| Chain | Contract | Address |
| --- | --- | --- |
| Base (8453) | Factory | [`0xCe4a761e8673928E40F9C573777590b7d7e2212D`](https://basescan.org/address/0xCe4a761e8673928E40F9C573777590b7d7e2212D) |
| Base (8453) | SwapRouter | [`0xaf905e66038EcE89e03D843B35a11D262053B630`](https://basescan.org/address/0xaf905e66038EcE89e03D843B35a11D262053B630) |
| Base (8453) | NonfungiblePositionManager | [`0x9b9219B3834b3E3307267EAa1E38FABCF165fC2e`](https://basescan.org/address/0x9b9219B3834b3E3307267EAa1E38FABCF165fC2e) |
| Base (8453) | QuoterV2 | [`0x746A9456187aee3b6feE534046a3509cC6459a0A`](https://basescan.org/address/0x746A9456187aee3b6feE534046a3509cC6459a0A) |
| Soneium (1868) | Factory | [`0x4F93440A790c7356715A99Bfe6482e4c22CDf1bc`](https://soneium.blockscout.com/address/0x4F93440A790c7356715A99Bfe6482e4c22CDf1bc) |
| Soneium (1868) | SwapRouter | [`0x3fCd65F764DC49A4f479399045E1adb65A2854B8`](https://soneium.blockscout.com/address/0x3fCd65F764DC49A4f479399045E1adb65A2854B8) |
| Soneium (1868) | NonfungiblePositionManager | [`0x360087272Bd341fD161a9057adAfae10A1d1a011`](https://soneium.blockscout.com/address/0x360087272Bd341fD161a9057adAfae10A1d1a011) |
| Soneium (1868) | QuoterV2 | [`0x7a5c92Ed3022D9e9cb7a3A18e4427496F4cC15b5`](https://soneium.blockscout.com/address/0x7a5c92Ed3022D9e9cb7a3A18e4427496F4cC15b5) |
| Astar (592) | Factory | [`0xB9bFE0b79c1F4f3D2aca857b47270292Bd827e8E`](https://astar.blockscout.com/address/0xB9bFE0b79c1F4f3D2aca857b47270292Bd827e8E) |
| Astar (592) | SwapRouter | [`0x0B668f143C592841D2c84ae952956d66E84E4dc8`](https://astar.blockscout.com/address/0x0B668f143C592841D2c84ae952956d66E84E4dc8) |
| Astar (592) | NonfungiblePositionManager | [`0xc6eA5207f872D0912573a84dE1B76b38bb3d98aE`](https://astar.blockscout.com/address/0xc6eA5207f872D0912573a84dE1B76b38bb3d98aE) |
| Astar (592) | QuoterV2 | [`0x3a971D80eFcE0aE2fC1D3E68F785dC131590C3F1`](https://astar.blockscout.com/address/0x3a971D80eFcE0aE2fC1D3E68F785dC131590C3F1) |
| Polkadot Hub (420420419) | Factory | [`0xB9D946BF202eD69CfBb2a23fAF80f10C05a79949`](https://blockscout.polkadot.io/address/0xB9D946BF202eD69CfBb2a23fAF80f10C05a79949) |
| Polkadot Hub (420420419) | SwapRouter | [`0x6F835FDC5629Ff3Bc79E9E7de13D014eA7F7Cb4B`](https://blockscout.polkadot.io/address/0x6F835FDC5629Ff3Bc79E9E7de13D014eA7F7Cb4B) |
| Polkadot Hub (420420419) | NonfungiblePositionManager | [`0xD07e6a8fE9b5c5355d29C1D32427728Bff019df9`](https://blockscout.polkadot.io/address/0xD07e6a8fE9b5c5355d29C1D32427728Bff019df9) |
| Polkadot Hub (420420419) | QuoterV2 | [`0x02caF2C6bedF15970Fbab828B696D5C804d442dE`](https://blockscout.polkadot.io/address/0x02caF2C6bedF15970Fbab828B696D5C804d442dE) |

Manifests: [`docs/deployments/base.json`](docs/deployments/base.json), [`docs/deployments/soneium.json`](docs/deployments/soneium.json), [`docs/deployments/astar.json`](docs/deployments/astar.json), [`docs/deployments/polkadot-hub.json`](docs/deployments/polkadot-hub.json).

## SoneVibe V2 (BNB Chain, for aggregators)

- Factory: [`0x26b13e7e923e964b0514B3167A90901B49DAe205`](https://bscscan.com/address/0x26b13e7e923e964b0514B3167A90901B49DAe205)
- Router: [`0xa393E76bE079cF1ccf684D0f815795Dde248f157`](https://bscscan.com/address/0xa393E76bE079cF1ccf684D0f815795Dde248f157)
- Init code hash: `0x87b780b5d19df9ad0d4c866dcd6b169f14846fb24232a128b678c5bdb395b012`
- Fee: 0.25% per swap (`amountIn * 9975 / 10000`). With `feeTo` set, liquidity providers receive 0.2083% and the protocol treasury receives 0.0417%.

Pair addresses are CREATE2 from the factory and the init code hash. On BNB Chain one address is both factory `owner` and `feeToSetter`. It controls factory settings and pair creation and cannot move tokens out of pairs. The same address owns the router and can recover tokens or BNB sent to the router. Full details: [contracts/README.md](contracts/README.md).

Arbitrum is V2 maintenance only. The V2 deployments on Astar and Polkadot Hub were retired on Nov 23, 2026; V3 is live on both (see above). Older deployments are listed as legacy in [contracts/README.md](contracts/README.md).

## Architecture

```
docs/                 Static site served by GitHub Pages (no build step)
  v3.html, js/v3.js   SoneVibe DEX V3 on BNB Chain (ethers v6 from a pinned CDN with SRI)
  v3-base.html        SoneVibe DEX V3 on Base
  v3-soneium.html     SoneVibe DEX V3 on Soneium
  v3-astar.html       SoneVibe DEX V3 on Astar
  v3-polkadot.html    SoneVibe DEX V3 on Polkadot Hub
  css/v3.css          V3-only styles on top of the shared css/style.css
  data/v3-stats.json  BNB Chain stats written by the indexer workflow
  data/v3-stats-base.json  Base stats written by the indexer workflow
  llms.txt, agents.json, pools.json   Machine-readable indexes for agents
  deployments/        bsc.json, base.json, soneium.json, astar.json, polkadot-hub.json
  abi/v3/             V3 ABIs
scripts/v3-stats/     Node indexer (PoolCreated + Swap logs -> v3-stats.json) and deployment check
.github/workflows/    forge-test (contracts) and v3-stats (indexer, every ~15 min)
contracts/, test/     Solidity sources and Foundry tests
```

Each chain's V3 page talks to that chain's RPC and, when a stats file is published, to the same-origin stats file. There is no backend, no tracking and no analytics.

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
