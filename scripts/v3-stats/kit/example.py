"""Run with a public recipient address. Node performs all RPC and ABI validation."""
import json
from pathlib import Path
import subprocess
import sys

if len(sys.argv) != 2:
    sys.exit("Pass a public recipient address")

route = Path(__file__).with_name("route.mjs")
for fee in (10, 50):
    request = {
        "chainId": 56, "fee": fee, "amountIn": str(10**18),
        "tokenIn": "0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3",
        "tokenOut": "0x55d398326f99059fF775485246999027B3197955",
    }
    output = subprocess.check_output(["node", route, "prepare", json.dumps(request), sys.argv[1]])
    result = json.loads(output)
    print(json.dumps(result))
