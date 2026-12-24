#!/usr/bin/env python3
"""Build docs/js/v3/math.js from the pure functions inside docs/js/v3.js.

  python3 scripts/v3-parity/extract-math.py           rewrite docs/js/v3/math.js
  python3 scripts/v3-parity/extract-math.py --check   fail if math.js no longer matches v3.js

The functions are copied verbatim, so until v3.js imports the module the two cannot drift apart.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "docs" / "js" / "v3.js"
TARGET = ROOT / "docs" / "js" / "v3" / "math.js"

CONSTANTS = ["MIN_TICK", "MAX_TICK", "MIN_SQRT_RATIO", "MAX_SQRT_RATIO", "Q96", "MAX_UINT256"]
SECTIONS = [
    ("Tick math. Port of Uniswap v3-core 1.0.0 TickMath. Integer only, so the ticks we send match the contracts.",
     ["getSqrtRatioAtTick", "floorLog2", "getTickAtSqrtRatio"]),
    ("Prices typed by the user.",
     ["isqrt", "parsePositiveDecimal", "sqrtPriceFromHuman", "priceKey", "preferLabeledTick", "usableTicks",
      "roundTicks", "alignTick", "clampRange"]),
    ("Price display.",
     ["formatRatio", "priceRatio", "formatSig", "formatPrice", "formatPriceInput", "formatHumanPrice",
      "priceFloat", "tickFloat", "fmtFloat", "fmtPrice"]),
    ("Liquidity amounts. v3-periphery LiquidityAmounts, plus the rounded-up variants the pool charges on mint.",
     ["mulDiv", "divUp", "amount0ForLiquidityUp", "amount1ForLiquidityUp", "ceilSig", "getAmount0ForLiquidity",
      "getAmount1ForLiquidity", "getLiquidityForAmount0", "getLiquidityForAmount1", "liquidityForAmounts",
      "amountsForLiquidity", "applySlippage"]),
]
HEADER = """\
/* SoneVibe DEX V3: price, tick and liquidity math shared by every network.
   Pure functions: no DOM, no RPC, no chain settings.
   Generated from docs/js/v3.js by scripts/v3-parity/extract-math.py. No page loads this file yet. */
"""


def dedent(block):
    return "\n".join(line[2:] if line.startswith("  ") else line for line in block)


def constant(lines, name):
    for line in lines:
        if re.match(r"  const " + name + r" = .*;$", line):
            return "export " + line.strip()
    raise SystemExit("constant not found in v3.js: " + name)


def function(lines, name):
    starts = [i for i, line in enumerate(lines) if re.match(r"  function " + name + r"\(", line)]
    if len(starts) != 1:
        raise SystemExit("expected exactly one top-level function %s, found %d" % (name, len(starts)))
    start = starts[0]
    end = next(i for i in range(start, len(lines)) if lines[i] == "  }")
    first = start
    while re.match(r"  // (?!-{10})", lines[first - 1]) and "Port of Uniswap" not in lines[first - 1]:
        first -= 1
    # The tick-math banner comment is replaced by the section title.
    if name == "getSqrtRatioAtTick":
        first = start
    comment = lines[first:start]
    return dedent(comment + ["  export " + lines[start].strip()] + lines[start + 1:end + 1])


def build():
    lines = SOURCE.read_text(encoding="utf-8").split("\n")
    parts = [HEADER, "\n".join(constant(lines, name) for name in CONSTANTS)]
    for title, names in SECTIONS:
        rule = "// " + "-" * 75
        parts.append("\n%s\n// %s\n%s" % (rule, title, rule))
        parts.append("\n\n".join(function(lines, name) for name in names))
    return "\n".join(parts) + "\n"


def main():
    text = build()
    if "--check" in sys.argv:
        if not TARGET.exists() or TARGET.read_text(encoding="utf-8") != text:
            print("docs/js/v3/math.js does not match docs/js/v3.js. Run python3 scripts/v3-parity/extract-math.py", file=sys.stderr)
            return 1
        print("math.js matches v3.js.")
        return 0
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(text, encoding="utf-8")
    print("wrote " + str(TARGET.relative_to(ROOT)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
