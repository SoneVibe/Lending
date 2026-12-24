# SoneVibe V3 deployment (BNB Chain)

Machine-readable copy: [`docs/deployments/bsc.json`](../../docs/deployments/bsc.json), also served at https://sonevibe.github.io/Lending/deployments/bsc.json.

| Contract | Address | Constructor |
| --- | --- | --- |
| UniswapV3Factory | [`0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0`](https://bscscan.com/address/0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0) | none |
| SwapRouter | [`0xfb1c199B8C6F906F86961E9b6943edE918Bf454c`](https://bscscan.com/address/0xfb1c199B8C6F906F86961E9b6943edE918Bf454c) | factory, WBNB |
| QuoterV2 | [`0x923dc2618Ba7ADe88f9e8CF41b9dF8ea581b3F94`](https://bscscan.com/address/0x923dc2618Ba7ADe88f9e8CF41b9dF8ea581b3F94) | factory, WBNB |
| NonfungiblePositionManager | [`0x15E861a0b6f6AD1646a3002cfA924D59b114663C`](https://bscscan.com/address/0x15E861a0b6f6AD1646a3002cfA924D59b114663C) | factory, WBNB, token descriptor |
| NonfungibleTokenPositionDescriptor | [`0xBC18B814b5230a2F25f4D4118E21F343510c83D3`](https://bscscan.com/address/0xBC18B814b5230a2F25f4D4118E21F343510c83D3) | WBNB, `"BNB"` (bytes32); linked to NFTDescriptor |
| NFTDescriptor (library) | [`0xFA86B4BFc333eB7aCCa21E1099f72628076756C3`](https://bscscan.com/address/0xFA86B4BFc333eB7aCCa21E1099f72628076756C3) | none |
| WBNB (WETH9) | [`0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`](https://bscscan.com/address/0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c) | canonical WBNB, not deployed by SoneVibe |

- Factory owner: [`0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE`](https://bscscan.com/address/0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE). The owner can enable fee tiers and set the protocol fee share. It cannot move pool funds.
- Fee tiers: 0.001% (tick spacing 1), 0.005% (1), 0.05% (10), 0.3% (60), 1% (200).
- Pool init code hash: `0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54` (upstream constant).

## Pools

| Pair | Fee | Pool |
| --- | --- | --- |
| USDT / WBNB | 0.05% | [`0x4d6D27e419181d384BB56D884E917eda1E5aCD6E`](https://bscscan.com/address/0x4d6D27e419181d384BB56D884E917eda1E5aCD6E) |

Pools are permissionless, so this list can be incomplete. The V3 page and `scripts/v3-stats` find pools from the factory on chain.

## Sources and verification

The sources are in this directory: core `v1.0.0` and periphery `v1.3.0`, unmodified. See [SOURCE_VERIFICATION.md](SOURCE_VERIFICATION.md).

`scripts/v3-stats/verify-deployment.mjs` checks every contract above with read-only RPC calls. It simulates each creation with `eth_call` using the bytecode in `tools/v3-deployer/bytecode.json` (solc 0.7.6, `istanbul`, `bytecodeHash` `none`) and the real constructor arguments, then compares the runtime code with `eth_getCode`. All six contracts match exactly. It also checks `factory.getPool` for the pools above and `factory.owner()`.

```bash
cd scripts/v3-stats && npm ci && npm run verify-deployment
```

Set `BSC_RPC_URLS` (comma-separated) to use other RPC endpoints.

## ABIs

The subset of each ABI used by the V3 page is in [`docs/abi/v3`](../../docs/abi/v3): `factory.json`, `pool.json`, `swapRouter.json`, `quoterV2.json`, `nonfungiblePositionManager.json`, `wbnb.json`. Full ABIs come from compiling the sources here.
