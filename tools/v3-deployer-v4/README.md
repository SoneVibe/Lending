# Uniswap V3 local deployer (Polkadot Hub)

This folder is a one-button page that deploys the same six Uniswap V3 contracts as `tools/v3-deployer-v3/`, to Polkadot Hub mainnet (chain ID 420420419) or Paseo Hub Testnet (chain ID 420420417). Open it on your own machine. The injected wallet signs every transaction through `window.ethereum`. The page does not take a private key, does not broadcast through a hosted RPC, and does not call `enableFeeAmount`, `setFeeProtocol`, `setOwner`, or any other admin function.

It is not part of the docs site. `tools/v3-deployer/`, `tools/v3-deployer-v2/`, and `tools/v3-deployer-v3/` are separate tools and are not modified by this folder. `docs/deployments/polkadot-hub.json` stays a disabled placeholder, and `.github/workflows/v3-stats-polkadot-hub.yml` stays manual-only, until a reviewed Polkadot Hub mainnet deploy is copied in. This page does not write those files.

Paseo Hub Testnet is the testnet gate. Use a throwaway testnet wallet there. Never use the mainnet deployer key on Paseo.

## Supported chains

| Network | Chain ID | WDOT used in constructors | Native currency label | RPC |
| --- | --- | --- | --- | --- |
| Polkadot Hub | 420420419 | locked WDOT `0xaf905e66038EcE89e03D843B35a11D262053B630` | DOT | `https://eth-rpc.polkadot.io` |
| Paseo Hub Testnet | 420420417 | checksummed address entered on the page | PAS | `https://eth-rpc-testnet.polkadot.io/` |

Paseo explorer: `https://blockscout-testnet.polkadot.io`. Polkadot Hub explorer: `https://blockscout.polkadot.io`.

`nativeCurrencyLabelBytes` is `ethers.encodeBytes32String` of that chain's label, passed to `NonfungibleTokenPositionDescriptor`.

| Label | bytes32 |
| --- | --- |
| DOT | `0x444f540000000000000000000000000000000000000000000000000000000000` |
| PAS | `0x5041530000000000000000000000000000000000000000000000000000000000` |

The Polkadot Hub WDOT field is disabled. The page never reads a different address from it, and it refuses `address(0)`. On Paseo the field accepts one checksummed address. `ethers.isAddress` must be true, the text must already be the checksum form, and the address must not be zero. `eth_getCode` must be non-empty. If the runtime keccak256 differs from the Polkadot Hub value below, Paseo shows a warning and mainnet refuses to start step 1.

Expected Polkadot Hub WDOT runtime keccak256: `0x7b89c60dc2917a55af4499bf906826594d914a3c4bedaee042ae49960a414aa1`.

Any other chain ID, including BNB Chain (56), Base (8453), Soneium (1868), and Astar (592), is refused. The page calls `eth_chainId` again immediately before every transaction. A `chainChanged` event during a run locks the page and sends nothing further. Reload to start again.

## Run it

From the repository root:

```bash
python3 -m http.server 8765 --bind 127.0.0.1 --directory tools/v3-deployer-v4
```

Open http://127.0.0.1:8765/

Run Paseo first, with a throwaway testnet wallet, and read the verification summary before using Polkadot Hub mainnet.

## What you will sign

The six contracts, in order:

1. UniswapV3Factory
2. SwapRouter, with the factory address and this chain's WDOT
3. NFTDescriptor library
4. NonfungibleTokenPositionDescriptor, with this chain's WDOT and the bytes32 label (`DOT` or `PAS`), after the NFTDescriptor link placeholder is replaced with the library address
5. NonfungiblePositionManager, with the factory, this chain's WDOT, and the descriptor
6. QuoterV2, with the factory and this chain's WDOT

Before step 1 the page calls `provider.getCode(weth)`. Empty bytecode (`0x`) refuses the deployment on both chains. On Polkadot Hub it also requires `ethers.keccak256(code)` to equal the hash above.

Before every signature the page shows the network name, the chain ID, the contract, the WDOT address, the keccak256 of the exact init code that will be sent, and the expected keccak256 beside it. For the descriptor it also shows the label and `nativeCurrencyLabelBytes`. **Sign this transaction** stays disabled when any of those pairs differ. Compare the values on the page with `hashes.json` before you sign. Deployments cannot be undone.

After each step, and again after step 6, the page reads:

- `owner()` on UniswapV3Factory
- `factory()` and `WETH9()` on SwapRouter, NonfungiblePositionManager, and QuoterV2
- `WETH9()` and `nativeCurrencyLabel()` on NonfungibleTokenPositionDescriptor

Every `WETH9()` must equal the WDOT used for that chain. Every `factory()` must equal the deployed factory. `owner()` must equal the deployer account. `nativeCurrencyLabel()` must equal `DOT` or `PAS`. The page shows those rows in green or red. The downloaded JSON includes them, plus `deployBlock`, and each contract's `block` and `txHash`.

The account that deploys the factory becomes its owner. Finished steps are stored in this browser's localStorage, one list per chain. Press **Deploy all** again after a failed run. Finished steps are not deployed again. **Reset saved progress** asks for confirmation, then clears that chain's saved list. Contracts already on the chain stay there.

**Recover tx hash** records a creation transaction that the wallet submitted but this page did not save. It checks the hash on the connected chain. It does not sign a new transaction.

At the end the page lists every address and transaction hash, and offers a JSON download shaped like `docs/deployments/base.json` and `docs/deployments/soneium.json`.

## WDOT is not WETH9

Integrators must not treat this token as canonical WETH9.

1. `deposit()` with 0 value reverts.
2. There is no catch-all fallback. An unknown selector reverts.
3. `transferFrom` always requires allowance, even when `from == msg.sender`.

## Polkadot Hub indexer

A future Polkadot Hub indexer has to read on-chain state. It must not rely only on `eth_getLogs`. Substrate `Revive.call` emits no Ethereum logs, so a log-only scan misses those calls.

Treat WDOT `Transfer` from `0x0000000000000000000000000000000000000000` to a user as a mint, and `Transfer` from a user to that zero address as a burn. Do not also count `Deposit` or `Withdrawal` for the same mint or burn.

`docs/deployments/polkadot-hub.json` and `.github/workflows/v3-stats-polkadot-hub.yml` stay pending and manual until that mainnet deploy is reviewed. Do not invent TVL, volume, or APR from the placeholder file.

## How to verify hashes

`hashes.json` is the pin for this folder. It holds the sha256 of each deployer file and the keccak256 of each contract's creation bytecode. The page loads that file and refuses to sign if `index.html`, `deploy.js`, `bytecode.json`, `ethers-6.17.0.umd.min.js`, or `README.md` does not match. It also refuses if the creation bytecode in `bytecode.json` does not match the keccak256 values.

`hashes.json` does not contain its own sha256. The page prints the sha256 it computed for `hashes.json`. Compare that value with the command below before you sign.

From this folder:

```bash
sha256sum index.html deploy.js bytecode.json ethers-6.17.0.umd.min.js README.md hashes.json
python3 - << 'PY'
import hashlib, json
from pathlib import Path
manifest = json.loads(Path("hashes.json").read_text())
for name, expected in manifest["files"].items():
    got = hashlib.sha256(Path(name).read_bytes()).hexdigest()
    print(("OK  " if got == expected else "FAIL ") + name)
print("pool init code hash", manifest["poolInitCodeHash"])
PY
```

Expected pins, same creation bytecode as `tools/v3-deployer-v3/`:

| Contract | keccak256 of creation bytecode |
| --- | --- |
| UniswapV3Factory | `0xa9cb11ffa1b1bf9a9a2b70b66f6a22db3e8328b37ec44e6ce602749081efdb6d` |
| SwapRouter | `0x4ab2bb678b8aa5c9267d00ec2ac6e6603909f2a6c9e8c59daaaf5f4af1ba6710` |
| NFTDescriptor | `0xc1522fac8234bdf6e3ee55d2a8e230159e1886822874dc20f605c5cd36534d78` |
| NonfungibleTokenPositionDescriptor | `0x83dbf4ad2c948076ae22e49703f170f48527ae67e0f360edba0259c64de075ad` |
| NonfungiblePositionManager | `0x6d4a795ab08d4b4737c563d58af66cd9c1fe56a4ff3258fec16fd7c5eeade093` |
| QuoterV2 | `0x807900529037b0db5b299ed312e4b1820210b5e9922b6c4fcd4c23de67ee5f1a` |

The descriptor hash is keccak256 of the UTF-8 text of the unlinked bytecode string, including the `0x` prefix, because the NFTDescriptor placeholder is not hex. The other five hashes are keccak256 of the raw bytecode bytes. The pool init code hash for this bytecode is `0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54`.

`bytecode.json` sha256: `479525f41bf7822e53fdb0e9e101be26e74bfa2e26f95170a6830218f6854ba2`

`ethers-6.17.0.umd.min.js` sha256: `532950515fd29ae9f7a21ceb2b68100815024d7944c3d5a92246d5b900bd703b`

Those two files are byte-identical to the copies in `tools/v3-deployer-v3/`. `index.html` loads ethers from this folder with a matching SRI integrity attribute. The page does not load it from a CDN.

## Tests

From `scripts/v3-stats`:

```bash
npm test
```

`scripts/v3-stats/test/deployer-v4.test.mjs` checks this folder's `hashes.json`, the pinned bytecode and ethers digests, chain ID refusals, the WDOT code-hash guard, and the post-deploy `owner()` / `factory()` / `WETH9()` / `nativeCurrencyLabel()` reads. When Foundry's `anvil` is on `PATH`, that test also deploys the six contracts through this page onto a local anvil.

## Irreversibility

Each signature creates a contract. There is no undo, no self-destruct in these contracts, and resetting the browser does not remove them. The factory owner can later call admin functions from another tool. This page never sends those calls. Deploy only the chain you selected, and only after the hashes match.
