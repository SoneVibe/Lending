# Notice and third-party code

Files without their own license header are licensed under the GNU General Public License v3.0 or later. See [LICENSE](LICENSE).

Files that carry an `SPDX-License-Identifier` header keep that license. Third-party files keep their upstream headers and license files, and nothing here relicenses them.

## Third-party code in this repository

| Path | Upstream | License |
| --- | --- | --- |
| `contracts/v3/core` | [Uniswap/v3-core](https://github.com/Uniswap/v3-core) tag `v1.0.0`, unmodified | BUSL-1.1 with Change License GPL-2.0-or-later after the 2023-04-01 change date (see `contracts/v3/core/LICENSE`); some files GPL-2.0-or-later or MIT |
| `contracts/v3/periphery` | [Uniswap/v3-periphery](https://github.com/Uniswap/v3-periphery) tag `v1.3.0`, unmodified | GPL-2.0-or-later, some files MIT (see `contracts/v3/periphery/LICENSE`) |
| `contracts/v3/dependencies/@uniswap/v2-core`, `@uniswap/lib` | Uniswap | See the `LICENSE` file in each directory |
| `contracts/v3/dependencies/@openzeppelin` | [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) | MIT |
| `contracts/v3/dependencies/base64-sol` | [Brecht Devos, base64](https://github.com/Brechtpd/base64) | MIT |
| `contracts/v3/flattened`, `contracts/v3/remix` | Flattened copies of the Uniswap V3 sources above | Headers of the original files |
| `contracts/DrainFree_VibeSwapCore.sol`, `contracts/VibeSwapRouter.sol`, `contracts/VibeSwapCore.sol` | Derived from [Uniswap V2](https://github.com/Uniswap/v2-core); differences in `contracts/UNISWAP_V2_DIFF.md` | Header in each file |
| `contracts/V_*.sol` | Lending contracts modelled on the Compound cToken / Comptroller (Unitroller) design | MIT (header in each file) |
| `lib/forge-std` | [foundry-rs/forge-std](https://github.com/foundry-rs/forge-std) (git submodule) | MIT or Apache-2.0 |
| `tools/v3-deployer/ethers-6.17.0.umd.min.js` | [ethers.js](https://github.com/ethers-io/ethers.js) | MIT |
| `docs/icons/base-usdt.png` | [ethereum-optimism/ethereum-optimism.github.io](https://github.com/ethereum-optimism/ethereum-optimism.github.io/blob/c0334ff024f850e963e7c2f0539628860d5d0407/data/USDT/logo.png) Superchain USDT logo (commit `c0334ff`) | See upstream repository |
| `docs/icons/bridge/chains/56.png`, `1.png`, `8453.png`, `42161.png`, `docs/icons/bridge/tokens/*.png` | Official PancakeSwap chain and token logos from `assets.pancakeswap.finance` and `tokens.pancakeswap.finance` | PancakeSwap brand assets; used only as local Bridge UI icons |
| `docs/icons/bridge/chains/1868.png` | Official Soneium chain logo from `https://assets.relay.link/icons/1868/light.png` | Soneium brand asset; used only as a local Bridge UI icon |
| `docs/icons/bridge/providers/relay.png` | Official Relay logo from `https://relay.link/apple-touch-icon.png` | Relay brand asset; used only as a local Bridge UI icon |
| `docs/icons/bridge/providers/lifi.png` | Official LI.FI logo from `https://icons.llamao.fi/icons/protocols/li.fi?w=128&h=128`, converted from WebP to PNG | LI.FI brand asset; used only as a local Bridge UI icon |
| `docs/icons/bridge/providers/across.png` | Official Across logo from `https://icons.llamao.fi/icons/protocols/across?w=128&h=128`, converted from WebP to PNG | Across brand asset; used only as a local Bridge UI icon |

## Loaded at runtime, not stored in this repository

The site loads these scripts from a CDN with Subresource Integrity:

- [ethers.js](https://github.com/ethers-io/ethers.js) (MIT)
- [Lightweight Charts](https://github.com/tradingview/lightweight-charts) by TradingView (Apache-2.0)

Uniswap is a trademark of Uniswap Labs. SoneVibe is not affiliated with Uniswap Labs.
