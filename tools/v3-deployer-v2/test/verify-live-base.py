"""Read-only. Run: python3 verify-live-base.py <deployer-export.json> [base-block [bsc-block]]
Requires curl and archive RPCs for historical snapshots; set BASE_RPC_URL, BASE_LOG_RPC_URL, BSC_RPC_URL.
"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


def check(ok, message):
    if not ok:
        raise ValueError(message)


def rpc(url, method, *params):
    data = json.dumps(dict(jsonrpc="2.0", id=1, method=method, params=params))
    result = json.loads(subprocess.run(
        ["curl", "-fsS", "--retry", "2", "--max-time", "30", "-H", "Content-Type: application/json",
         "--data-binary", "@-", url], input=data, text=True, capture_output=True, check=True).stdout)
    check("result" in result, f"{method}: {result.get('error')}")
    return result["result"]


def word(value):
    return value.removeprefix("0x").lower().zfill(64)


def digest(data):
    return hashlib.sha256(data).hexdigest()


base = os.getenv("BASE_RPC_URL", "https://mainnet.base.org")
bsc = os.getenv("BSC_RPC_URL", "https://bsc-rpc.publicnode.com")
page = Path(__file__).resolve().parents[1]
bnb = json.loads((page.parents[1] / "docs/deployments/bsc.json").read_text())
export = json.loads(Path(sys.argv[1]).read_text())
artifact = (page.parent / "v3-deployer/bytecode.json").read_bytes()
check(artifact == (page / "bytecode.json").read_bytes(), "deployment artifacts differ")
print("Common creation artifact SHA-256:", digest(artifact))
contracts = json.loads(artifact)["contracts"]
rows = {r["name"]: r for r in export["contracts"]}
check(len(export["contracts"]) == len(rows) == 6 and set(rows) == {c["name"] for c in contracts},
      "unexpected deployment contract list")
A = {n: r["address"].lower() for n, r in rows.items()}
B = {n: a.lower() for n, a in bnb["contracts"].items()}
weth = "0x4200000000000000000000000000000000000006"
usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
factory = A["UniswapV3Factory"]
label = "0x" + b"ETH".hex().ljust(64, "0")
owner = export["deployer"].lower()
check(export["chainId"] == 8453 and export["weth"].lower() == weth and export["nativeCurrencyLabel"] == "ETH"
      and export["nativeCurrencyLabelBytes"] == label and bnb["factoryOwner"].lower() == owner, "manifest metadata")
args = {"factory": [], "nftDescriptor": [], "swapRouter": [factory, weth], "quoterV2": [factory, weth],
        "positionManager": [factory, weth, A["NonfungibleTokenPositionDescriptor"]], "tokenDescriptor": [weth, label]}


def snapshot(url, chain, index):
    check(int(rpc(url, "eth_chainId"), 16) == chain, f"wrong chain {chain}")
    tag = hex(int(sys.argv[index], 0)) if len(sys.argv) > index else "latest"
    block = rpc(url, "eth_getBlockByNumber", tag, False)
    print(f"Chain {chain} snapshot {int(block['number'], 16)} {block['hash']}")
    return block["number"], block["hash"]


base_block, base_hash = snapshot(base, 8453, 2)
bsc_block, bsc_hash = snapshot(bsc, 56, 3)
for c in contracts:
    name = c["name"]
    row = rows[name]
    tx = rpc(base, "eth_getTransactionByHash", row["txHash"])
    rec = rpc(base, "eth_getTransactionReceipt", row["txHash"])
    height = int(rec["blockNumber"], 16)
    canonical = rpc(base, "eth_getBlockByNumber", rec["blockNumber"], False)
    check(tx["hash"] == rec["transactionHash"] == row["txHash"] and canonical["hash"] == tx["blockHash"] == rec["blockHash"]
          and height <= int(base_block, 16) and tx["from"] == rec["from"] == owner
          and tx["to"] is None and rec["to"] is None and rec["status"] == "0x1"
          and rec["contractAddress"] == A[name] and int(tx["value"], 16) == 0, f"{name} creation receipt")
    init = c["bytecode"]
    if c["id"] == "tokenDescriptor":
        check(init.count(c["linkPlaceholder"]) == c["linkPlaceholderCount"] > 0, "descriptor link references")
        init = init.replace(c["linkPlaceholder"], A["NFTDescriptor"][2:])
    init = init.lower() + "".join(word(v) for v in args[c["id"]])
    check(init == tx["input"].lower(), f"{name} creation data")
    code = rpc(base, "eth_getCode", A[name], base_block)
    # Re-execute the exact CREATE at the pre-deployment sender nonce; the
    # constructor sees the real self address, so even library guards match.
    prev = hex(height - 1)
    check(rpc(base, "eth_getTransactionCount", owner, prev) == tx["nonce"], f"{name} replay nonce")
    replay = rpc(base, "eth_call", {"from": owner, "data": init}, prev)
    check(code != "0x" and replay == code, f"{name} Base runtime replay")
    # Compare actual BNB runtime, replacing only known deployment-specific
    # values with the corresponding Base values. No wildcarded bytes.
    reference = rpc(bsc, "eth_getCode", B[name], bsc_block)
    values = [(B[n], A[n]) for n in A] + [(B["WETH9"], weth),
              ("0x" + bnb["nativeCurrencyLabel"].encode().hex().ljust(64, "0"), label)]
    for old, new in values:
        reference = reference.replace(old[2:], new[2:])
    check(reference == code, f"{name} cross-chain runtime")
    print(f"{name}: block {height}; exact init, replay and BNB runtime OK ({(len(code)-2)//2} bytes)")
    if c["id"] == "factory":
        deployment = height


def call(to, selector, *inputs):
    return rpc(base, "eth_call", {"to": to, "data": selector + "".join(word(v) for v in inputs)}, base_block)


def expect(to, selector, expected):
    check(call(to, selector) == "0x" + word(expected), f"{to} {selector} differs from {expected}")


expect(factory, "0x8da5cb5b", owner)  # owner()
for name in ["SwapRouter", "NonfungiblePositionManager", "QuoterV2"]:
    expect(A[name], "0xc45a0155", factory)  # factory()
    expect(A[name], "0x4aa4a4fc", weth)     # WETH9()
expect(A["NonfungibleTokenPositionDescriptor"], "0x4aa4a4fc", weth)
expect(A["NonfungibleTokenPositionDescriptor"], "0xa18246e2", label)  # nativeCurrencyLabelBytes()
expect(weth, "0x313ce567", hex(18))
expect(usdc, "0x313ce567", hex(6))
print(f"Owner {owner}; factory/WETH/descriptor/ETH wiring verified; WETH decimals 18, USDC decimals 6")
for fee in [50, 100, 500, 3000, 10000]:
    spacing = int(call(factory, "0x22afcccb", hex(fee)), 16)  # feeAmountTickSpacing
    pool = call(factory, "0x1698ee82", weth, usdc, hex(fee))[-40:]  # getPool
    print(f"Fee {fee}: tickSpacing={spacing}, WETH/USDC pool=0x{pool}")

topic = "0x783cca1c0412dd0d695e784568c96da2e9c22ff989357a2e8b1d9b2b4e6b7118"
logs_rpc = os.getenv("BASE_LOG_RPC_URL", "https://base-rpc.publicnode.com")
check(rpc(logs_rpc, "eth_getBlockByNumber", base_block, False)["hash"] == base_hash, "log RPC snapshot mismatch")
events = []
for start in range(deployment, int(base_block, 16) + 1, 500):
    events.extend(rpc(logs_rpc, "eth_getLogs", dict(address=factory, topics=[topic], fromBlock=hex(start),
                      toBlock=hex(min(start + 499, int(base_block, 16))))))
print(f"PoolCreated events from factory creation through snapshot: {len(events)}")
for event in events:
    print(json.dumps(event))
for url, tag, expected in [(base, base_block, base_hash), (bsc, bsc_block, bsc_hash)]:
    check(rpc(url, "eth_getBlockByNumber", tag, False)["hash"] == expected, "snapshot reorganized")
