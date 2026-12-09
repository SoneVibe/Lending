# Uniswap V3 local deployer (Base and Ethereum)

This folder is a one-button page that deploys the same six Uniswap V3 contracts as `tools/v3-deployer/`, to Base (chain ID 8453) or Ethereum (chain ID 1). Open it on your own machine. The injected wallet signs every transaction through `window.ethereum`. The page does not take a private key, does not use a hosted RPC, and does not call `enableFeeAmount`, `setFeeProtocol`, `setOwner`, or any other admin function.

It is not part of the docs site. Nothing under `docs/` is involved. The original deployer in `tools/v3-deployer/` is a separate tool and is not modified by this folder.

## Supported chains

| Network | Chain ID | WETH used in constructors | Native currency label |
| --- | --- | --- | --- |
| Base | 8453 | `0x4200000000000000000000000000000000000006` | ETH |
| Ethereum | 1 | `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` | ETH |

The label bytes are `0x455448` followed by 29 zero bytes. Any other chain ID, including BNB Chain (56), is refused. The page calls `eth_chainId` again immediately before every transaction and stops if the wallet is no longer on Base or Ethereum.

Contracts that take a WETH constructor argument (SwapRouter, NonfungibleTokenPositionDescriptor, NonfungiblePositionManager, QuoterV2) receive the WETH address for the connected chain. UniswapV3Factory and the NFTDescriptor library do not take WETH.

## Run it

From the repository root:

```bash
python3 -m http.server 8765 --bind 127.0.0.1 --directory tools/v3-deployer-v2
```

Open http://127.0.0.1:8765/

There is no testnet step. Switch the wallet to Base or Ethereum mainnet only when you intend to deploy for real.

## What you will sign

The six contracts, in order:

1. UniswapV3Factory
2. SwapRouter, with the factory address and this chain's WETH
3. NFTDescriptor library
4. NonfungibleTokenPositionDescriptor, with this chain's WETH and the bytes32 label `ETH`, after the NFTDescriptor link placeholder is replaced with the library address
5. NonfungiblePositionManager, with the factory, this chain's WETH, and the descriptor
6. QuoterV2, with the factory and this chain's WETH

Before every signature the page shows the network name, the chain ID, the contract, the WETH address, the keccak256 of the exact init code that will be sent, and the expected keccak256 beside it. It also shows the creation-bytecode keccak256 beside the value stored in `hashes.json`. **Sign this transaction** stays disabled when any of those pairs differ. Compare the values on the page with `hashes.json` before you sign. Deployments cannot be undone.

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

Expected pins, same creation bytecode as `tools/v3-deployer/deploy.js` on main:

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

Those two files are byte-identical to the copies in `tools/v3-deployer/`. `index.html` loads ethers from this folder with a matching SRI integrity attribute. The page does not load it from a CDN.

## Steps for the owner

1. Check that you are on the commit you mean to use. `git status` should not show edits outside `tools/v3-deployer-v2/`.
2. Confirm the original deployer is untouched: `sha256sum tools/v3-deployer/*` still matches the values recorded for that folder on main. The backup branch `backup/main-before-deployer-v2-2026-12-09` points at `5c0e29a7db486e35a8464c5d7970a3b8ed4f457e` (`5c0e29a`). This folder does not move that branch.
3. Run the hash check in this folder. Stop if any file prints `FAIL`, or if a keccak256 value above is not the value in `hashes.json`.
4. Start the local server and open the page. Read the line that reports the sha256 of `hashes.json`, and compare it with `sha256sum hashes.json`.
5. In the wallet, select Base (8453) or Ethereum (1). Read the WETH address on the page. It must be the address in the table above for that chain.
6. Press **Deploy all**. For each of the six contracts, read the review: network, chain ID, contract, WETH, init-code hash, and expected hash. Press **Sign this transaction** only when the two hashes are the same and the sign button is enabled. Then confirm that same transaction in the wallet.
7. Wait for each receipt. If a step fails, fix the wallet issue and press **Deploy all** again. Do not reset saved progress unless you intend to abandon the saved hashes.
8. Download the JSON when all six rows are listed. Keep it with the transaction hashes. The factory owner is the account you used. This page will not transfer ownership.

## Irreversibility

Each signature creates a contract. There is no undo, no self-destruct in these contracts, and resetting the browser does not remove them. The factory owner can later call admin functions from another tool. This page never sends those calls. Deploy only the chain you selected, and only after the hashes match.

## Local fork test

`test/fork-deploy.mjs` deploys all six contracts through this page's `deploy.js` onto local anvil forks of Base and Ethereum. It uses public RPCs, an anvil dev account, and `eth_sendTransaction` to that unlocked account. It does not contain a private key and it does not deploy to a testnet. Chain 56 and an unknown chain ID are refused. From the repository root, with Foundry on `PATH`:

```bash
node tools/v3-deployer-v2/test/fork-deploy.mjs
```

The script compiles `test/TestToken.sol` in a temporary directory and, if needed, runs `forge build --profile v3` so it can compare runtime bytecode with the compiler artifacts. Those build outputs stay outside this folder.
