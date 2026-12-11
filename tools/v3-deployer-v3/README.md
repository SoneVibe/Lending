# Uniswap V3 local deployer (Soneium and Astar)

This folder is a one-button page that deploys the same six Uniswap V3 contracts as `tools/v3-deployer-v2/`, to Soneium (chain ID 1868) or Astar (chain ID 592). Open it on your own machine. The injected wallet signs every transaction through `window.ethereum`. The page does not take a private key, does not use a hosted RPC, and does not call `enableFeeAmount`, `setFeeProtocol`, `setOwner`, or any other admin function.

It is not part of the docs site. Nothing under `docs/` is involved. `tools/v3-deployer/` and `tools/v3-deployer-v2/` are separate tools and are not modified by this folder.

Polkadot Hub (chain ID 420420419) is not in the network selector. Its WETH9 / precompile address is pending confirmation. The page refuses that chain ID and does not name a wrapped-native token for it.

## Supported chains

| Network | Chain ID | Wrapped native used in constructors | Native currency label |
| --- | --- | --- | --- |
| Soneium | 1868 | WETH `0x4200000000000000000000000000000000000006` | ETH |
| Astar | 592 | canonical WASTR `0x37795FdD8C165CaB4D6c05771D564d80439CD093` (not the old ArthSwap WASTR) | ASTR |

`nativeCurrencyLabelBytes` is `ethers.encodeBytes32String` of that chain's label, passed to `NonfungibleTokenPositionDescriptor`. The bytes are not hardcoded to ETH.

| Label | bytes32 |
| --- | --- |
| ETH | `0x4554480000000000000000000000000000000000000000000000000000000000` |
| ASTR | `0x4153545200000000000000000000000000000000000000000000000000000000` |

Any other chain ID, including BNB Chain (56), Base (8453), Ethereum (1), and Polkadot Hub (420420419), is refused. The page calls `eth_chainId` again immediately before every transaction and stops if the wallet is no longer on Soneium or Astar.

Contracts that take a wrapped-native constructor argument (SwapRouter, NonfungibleTokenPositionDescriptor, NonfungiblePositionManager, QuoterV2) receive the address for the connected chain. The descriptor also receives that chain's label bytes. UniswapV3Factory and the NFTDescriptor library do not take a wrapped native.

## Run it

From the repository root:

```bash
python3 -m http.server 8765 --bind 127.0.0.1 --directory tools/v3-deployer-v3
```

Open http://127.0.0.1:8765/

There is no testnet step. Switch the wallet to Soneium or Astar mainnet only when you intend to deploy for real. Polkadot Hub stays refused until its wrapped native address is confirmed.

## What you will sign

The six contracts, in order:

1. UniswapV3Factory
2. SwapRouter, with the factory address and this chain's wrapped native
3. NFTDescriptor library
4. NonfungibleTokenPositionDescriptor, with this chain's wrapped native and the bytes32 label for this chain (`ETH` or `ASTR`), after the NFTDescriptor link placeholder is replaced with the library address
5. NonfungiblePositionManager, with the factory, this chain's wrapped native, and the descriptor
6. QuoterV2, with the factory and this chain's wrapped native

Before every signature the page shows the network name, the chain ID, the contract, the wrapped native address, the keccak256 of the exact init code that will be sent, and the expected keccak256 beside it. For the descriptor it also shows the label and `nativeCurrencyLabelBytes`. **Sign this transaction** stays disabled when any of those pairs differ. Compare the values on the page with `hashes.json` before you sign. Deployments cannot be undone.

The account that deploys the factory becomes its owner. Finished steps are stored in this browser's localStorage, one list per chain. Press **Deploy all** again after a failed run. Finished steps are not deployed again. **Reset saved progress** asks for confirmation, then clears that chain's saved list. Contracts already on the chain stay there.

**Recover tx hash** records a creation transaction that the wallet submitted but this page did not save. It checks the hash on the connected chain. It does not sign a new transaction.

At the end the page lists every address and transaction hash, and offers a JSON download.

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

Expected pins, same creation bytecode as `tools/v3-deployer/` and `tools/v3-deployer-v2/`:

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

Those two files are byte-identical to the copies in `tools/v3-deployer/` and `tools/v3-deployer-v2/`. `index.html` loads ethers from this folder with a matching SRI integrity attribute. The page does not load it from a CDN.

## Irreversibility

Each signature creates a contract. There is no undo, no self-destruct in these contracts, and resetting the browser does not remove them. The factory owner can later call admin functions from another tool. This page never sends those calls. Deploy only the chain you selected, and only after the hashes match.
