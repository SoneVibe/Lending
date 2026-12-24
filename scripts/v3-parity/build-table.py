#!/usr/bin/env python3
"""Classify every line that differs between docs/js/v3.js and its four per-chain forks.

  python3 scripts/v3-parity/build-table.py            rewrite scripts/v3-parity/PARITY.md
  python3 scripts/v3-parity/build-table.py --check    fail if PARITY.md is stale or a line is unclassified
  python3 scripts/v3-parity/build-table.py --csv F    also write one row per differing line to F

Two passes:
  1. Chain names, symbols, explorers and ids are replaced by placeholders on both sides. A line that
     differs only by those names is a "name": the registry supplies the string.
  2. Whatever still differs is attributed to its enclosing declaration and looked up in RULES.
     A declaration without a rule is an error, so a new divergence cannot slip in unnoticed.
"""
import collections
import csv
import difflib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
JS = ROOT / "docs" / "js"
OUT = Path(__file__).resolve().parent / "PARITY.md"

BASE = "bnb"
FORKS = ["base", "soneium", "astar", "polkadot"]
FILES = {
    "bnb": "v3.js",
    "base": "v3-base.js",
    "soneium": "v3-soneium.js",
    "astar": "v3-astar.js",
    "polkadot": "v3-polkadot.js",
}
# Order matters: longer names first.
NAMES = {
    "bnb": [("BNB Smart Chain", "{CHAIN}"), ("BNB Chain", "{CHAIN}"), ("BscScan", "{EXPLORER}"),
            ("switchToBnb", "{SWITCH}"), ("WBNB", "{WRAPPED}"), ("chain id 56", "chain id {ID}"),
            (r"\bBNB\b", "{NATIVE}")],
    "base": [("Basescan", "{EXPLORER}"), ("switchToBnb", "{SWITCH}"), ("chain id 8453", "chain id {ID}"),
             (r"\bBase\b", "{CHAIN}"), (r"\bWETH\b", "{WRAPPED}"), (r"\bETH\b", "{NATIVE}")],
    "soneium": [("Blockscout", "{EXPLORER}"), ("switchToSoneium", "{SWITCH}"), ("chain id 1868", "chain id {ID}"),
                ("Soneium", "{CHAIN}"), (r"\bWETH\b", "{WRAPPED}"), (r"\bETH\b", "{NATIVE}")],
    "astar": [("Blockscout", "{EXPLORER}"), ("switchToAstar", "{SWITCH}"), ("chain id 592", "chain id {ID}"),
              (r"\bAstar\b", "{CHAIN}"), ("WASTR", "{WRAPPED}"), (r"\bASTR\b", "{NATIVE}")],
    "polkadot": [("Blockscout", "{EXPLORER}"), ("switchToPolkadotHub", "{SWITCH}"),
                 ("chain id 420420419", "chain id {ID}"), ("Polkadot Hub", "{CHAIN}"),
                 ("WDOT", "{WRAPPED}"), (r"\bDOT\b", "{NATIVE}")],
}

CATEGORIES = {
    "name": "Only a chain name, symbol, explorer or id differs. Supplied by the registry.",
    "field": "A value the registry holds per chain.",
    "hook": "Chain-specific behaviour. Becomes a named hook, only on the chains that need it.",
    "fork-ahead": "The fork is stricter or better than BNB. The shared code takes the fork's version.",
    "bnb-ahead": "BNB has a fix the fork never received. The shared code takes BNB's version.",
    "text": "Comments, blank lines and wording with no effect on behaviour.",
}

NOREF = (r"noreferrer|rel = \"noopener\"|rel=\"noopener\"|\"noopener\"\)", "fork-ahead")
REL_NOTE = "External links also send `noreferrer`."

# declaration -> (default category, note, [(regex, category), ...] tried first)
RULES = {
    # --- registry fields -----------------------------------------------------------------------
    "V3_CONFIG": ("field", "Identity, RPC, explorer. BNB hardcodes addresses; forks start empty and fill from the manifest. BNB moves to the manifest."),
    "FEE_CANDIDATES": ("field", "Tiers to probe. BNB also probes 0.001% (fee 10); Base and the rest probe 0.01% (fee 100). Labels come from `feeLabel`."),
    "STABLE_SYMBOLS": ("field", "Quote symbols."),
    "MAJOR_SYMBOLS": ("field", "Second-rank quote symbols."),
    "REFERENCE_PAIR": ("field", "Pair for the price chip. BNB pins fee 500; forks pick the most liquid tier."),
    "GAS_RESERVE_WEI": ("field", "Native amount kept back by Max: 0.003 BNB, 0.0002 ETH, 0.0002 ASTR, 0.02 DOT."),
    "STABLE_ADDRESSES": ("field", "Stablecoins by address and decimals. 18 decimals on BNB, 6 elsewhere: decimals must be stored per token."),
    "ROUTE_BASES": ("field", "Intermediate tokens for two-hop routes."),
    "SETTINGS_KEY": ("field", "localStorage key. BNB keeps its unprefixed key so existing users keep their data."),
    "IMPORTED_KEY": ("field", "localStorage key, same rule."),
    "RECENT_KEY": ("field", "localStorage key, same rule."),
    "KIND_KEY": ("field", "localStorage key, same rule."),
    "BASE_USDT": ("field", "Token address."),
    "WETH_ADDRESS": ("field", "Token address."),
    "USDCE_ADDRESS": ("field", "Token address."),
    "USDT_ADDRESS": ("field", "Token address."),
    "USDC_ADDRESS": ("field", "Token address."),
    "DOTUSD_ADDRESS": ("field", "Token address."),
    "WUD_ADDRESS": ("field", "Token address."),
    "CANONICAL_WASTR": ("field", "`canonicalWrapped`: the only WETH9 accepted."),
    "CANONICAL_WDOT": ("field", "`canonicalWrapped`: the only WETH9 accepted."),
    "REJECTED_WASTR": ("field", "Old ArthSwap WASTR. Already excluded by the canonical check; kept as an explicit denylist entry."),
    "QUOTE_USDC": ("field", "Token address."),
    "XC20_USDC": ("field", "Token address."),
    "CBRIDGE_USDT": ("field", "Token address."),
    "XC20_USDT": ("field", "Token address."),
    "CBRIDGE_WETH": ("field", "Token address."),
    "XC20_DOT": ("field", "Token address."),
    "KNOWN_STABLES": ("field", "Stablecoins by address and decimals."),
    "DEFAULT_TOKEN_SPECS": ("field", "`seedTokens`: listed even when the manifest has no entry."),
    "RESERVED_SYMBOLS": ("field", "Symbols another token may not reuse on Polkadot Hub."),
    "NATIVE": ("field", "Native token symbol, name and logo."),
    "state": ("field", "Initial pair. Forks start empty and fill it after the manifest loads. Adds `closedReason`."),
    "COMMON_SYMBOLS": ("field", "Quick-pick tokens. By symbol on BNB, by address elsewhere. Unified by address."),
    "COMMON_TOKENS": ("field", "Quick-pick tokens by address."),
    "commonChipLabel": ("field", "`chipLabels`: Astar has two USDC and two USDT, so the chip names the bridge."),
    "renderCommonTokens": ("field", "Reads the quick-pick list and chip labels."),
    "CONTRACT_NAMES": ("field", "Wrapped-native label."),
    "STATS_URL": ("field", "Stats file. Constant on BNB, from the manifest elsewhere."),
    "tokenKey": ("field", "Key for the native token in the balance cache."),
    "displaySymbol": ("field", "`wrappedReadsAsNative`: true on BNB only."),
    "displayToken": ("field", "`wrappedReadsAsNative`: pool shortcuts trade native on BNB, the ERC-20 elsewhere."),
    "deepLinks": ("field", "Trust Wallet coin id."),
    "switchChain": ("field", "`nativeCurrency` for wallet_addEthereumChain."),
    "tokenUsd": ("field", "Stablecoin decimals and the full stable list instead of one hardcoded 18-decimal USDT."),
    "preferredNewPositionFee": ("field", "`defaultMintFee`: 3000 on BNB, Soneium and Astar, 500 on Polkadot Hub, first enabled tier on Base."),
    "findListedToken": ("field", "`deepLinkBySymbol`: BNB and Base links carry symbols (`in=BNB&out=USDT`); the others only addresses. Both must keep working."),
    "tokenParam": ("field", "`deepLinkBySymbol`, writing side."),
    "seedListedDot": ("field", "`seedTokens` on Astar."),
    "seedDefaultTokens": ("field", "`seedTokens` on Polkadot Hub."),
    "listedByAddress": ("field", "Lookup used for the default pair."),
    "knownSpec": ("field", "Lookup in `seedTokens`."),
    "quotePriority": ("field", "`quoteByAddress`: Polkadot Hub ranks quote tokens by address, the rest by symbol. Affects display direction only."),
    "syncTokenRow": ("field", ""),
    "openWallet": ("fork-ahead", REL_NOTE, [NOREF]),

    # --- hooks ---------------------------------------------------------------------------------
    "PCS_V2_FACTORY": ("hook", "`priceFallback` on BNB only: PancakeSwap V2 reserves when the reference pool is empty."),
    "V2_FACTORY_ABI": ("hook", "`priceFallback` on BNB only."),
    "V2_PAIR_ABI": ("hook", "`priceFallback` on BNB only."),
    "v2WbnbUsd": ("hook", "`priceFallback` on BNB only."),
    "NATIVE_VALUE_BUFFER": ("hook", "`nativeBuffer`: 1 gwei on Astar and Polkadot Hub, 0 elsewhere."),
    "nativeMsgValue": ("hook", "`nativeBuffer`: msg.value is the exact amount plus the buffer."),
    "nativeWalletNeed": ("hook", "`nativeBuffer`: balance needed includes buffer and gas reserve."),
    "nativeBalanceShort": ("hook", "`nativeBuffer`."),
    "mintSideShort": ("hook", "`nativeBuffer` in the balance check of a new position."),
    "swapButtonState": ("hook", "`nativeBuffer` in the balance check, and exact output compares the slippage maximum."),
    "buildSwapCalls": ("hook", "**Calldata.** `nativeBuffer` changes msg.value; refundETH is appended when value > 0. Polkadot Hub asserts the bundle."),
    "onSwapClick": ("hook", "`nativeBuffer` in the balance check; wrap and unwrap go through the hook on Polkadot Hub."),
    "fillMint": ("hook", "`nativeBuffer` in Max."),
    "fillFraction": ("hook", "`nativeBuffer` in Max. Wrapping does not need it."),
    "planIncrease": ("hook", "`nativeBuffer` in the balance check."),
    "bindIncreaseForm": ("hook", "`nativeBuffer` in Max."),
    "incButtonState": ("hook", "`nativeBuffer` in the balance check."),
    "incCalls": ("hook", "**Calldata.** `nativeBuffer` in increaseLiquidity + refundETH."),
    "incSteps": ("hook", "`nativeBuffer` in the wallet-prompt text."),
    "explainIncrease": ("hook", "`nativeBuffer` in the insufficient-funds text."),
    "onMintClick": ("hook", "**Calldata.** `nativeBuffer` in mint + refundETH, and in the balance check."),
    "requirePositiveValue": ("hook", "`wrap` on Polkadot Hub: WDOT has no fallback and rejects zero."),
    "depositWdot": ("hook", "`wrap` on Polkadot Hub."),
    "withdrawWdot": ("hook", "`unwrap` on Polkadot Hub."),
    "assertNativeDotBundle": ("hook", "`assertBundle` on Polkadot Hub: native value never leaves without refundETH in the same multicall. Safe to run on every chain."),
    "WUD_FAILURE_HINT": ("hook", "`tokenWarning` on Polkadot Hub."),
    "tokenIsWud": ("hook", "`tokenWarning` on Polkadot Hub."),
    "actionIncludesWud": ("hook", "`tokenWarning` on Polkadot Hub."),
    "explainWud": ("hook", "`tokenWarning` on Polkadot Hub: adds the 0.001 WUD minimum to opaque reverts."),
    "syncWudHints": ("hook", "`tokenWarning` on Polkadot Hub."),
    "renderTokenButtons": ("hook", "`tokenWarning` on Polkadot Hub."),
    "tokenRow": ("hook", "`tokenWarning` on Polkadot Hub."),
    "increasePosition": ("hook", "`tokenWarning` on Polkadot Hub."),
    "onPositionAction": ("hook", "`tokenWarning` on Polkadot Hub."),
    "api": ("hook", "Extra read-only helpers exposed on `window.V3_PAGE` for tests."),

    # --- the fork is stricter ------------------------------------------------------------------
    "PERIPHERY_BIND_ABI": ("fork-ahead", "See `verifyPeripheryBindings`."),
    "PERIPHERY_BIND_KEYS": ("fork-ahead", "See `verifyPeripheryBindings`."),
    "verifyPeripheryBindings": ("fork-ahead", "Router, position manager and quoter must report the expected factory() and WETH9(). **Missing on BNB and Base.**"),
    "verifyContracts": ("fork-ahead", "Calls `verifyPeripheryBindings`."),
    "connectRpc": ("fork-ahead", "No RPC at all while the deployment is closed."),
    "loadFees": ("fork-ahead", "One batched read, and a failed read is reported. BNB reads tiers one by one and silently hides a tier whose read failed. Default tier is `defaultMintFee`.",
                 [(r"preferred|two-hop routes through|Auto checks every tier", "field")]),
    "poolStates": ("fork-ahead", "A failed pool read throws. **On BNB it is silently treated as a pool that does not exist.**"),
    "scanMintTiers": ("fork-ahead", "A tier that could not be read is left unmarked. **BNB labels it \"Not created\".**"),
    "paintMintFees": ("text", "\"Not created\" or \"Not initialized\"."),
    "findRoute": ("fork-ahead", "Tells \"could not check every tier\" and \"quoter failed\" apart from \"no route\"."),
    "runMintPreview": ("bnb-ahead", "Spacing-1 tick notes come from BNB. Clearing the old pool when a read fails comes from the forks.",
                       [(r"mintPool = null|mintIsNewPool = false|initBox\.hidden = true|clearMintDetails\(\)|syncButtons\(\)", "fork-ahead"),
                        (r"mintSideShort|balances\.mint", "hook")]),
    "loadPools": ("fork-ahead", "Refreshes tiers on retry and refuses to list pools from a partial read. Closed-deployment message."),
    "poolCard": ("field", "New position from a pool card starts with the native token; `wrappedReadsAsNative` already gives that on BNB.",
                 [NOREF, (r"valued ", "text")]),
    "loadOverview": ("field", "Reference price: best tier across all stables on the forks, fixed pool plus `priceFallback` on BNB.",
                     [NOREF, (r"v2WbnbUsd|PancakeSwap", "hook")]),
    "loadStats": ("fork-ahead", "No fetch without a stats path."),
    "renderHero": ("fork-ahead", "Handles a snapshot with zero pools; shows the hero only when a deployment is open.", [(r"[Vv]alued", "text")]),
    "renderWeekHero": ("text", "Tooltip wording. BNB and the forks value volume differently, so the tooltip stays a registry string."),
    "loadPositions": ("fork-ahead", "Closed-deployment message."),
    "syncButtons": ("fork-ahead", "Buttons stay off while the deployment is closed."),
    "renderBanners": ("fork-ahead", "Banner per closed reason: pre-deploy, wrong wrapped token, incomplete."),
    "renderVerifiedStat": ("fork-ahead", "Says exactly what was verified."),
    "renderContractLinks": ("fork-ahead", "Contract list while the deployment is closed.", [NOREF]),
    "boot": ("fork-ahead", "Loads the manifest first and stops before any RPC call if it is closed."),
    "loadDeployment": ("fork-ahead", "Manifest loader with fail-closed rules. The strictest version (Polkadot Hub) is the one to share."),
    "applyManifestEndpoints": ("fork-ahead", "RPC and explorer from the manifest, https only."),
    "httpsUrl": ("fork-ahead", "URL validation for manifest endpoints."),
    "closeDeployment": ("fork-ahead", "Single exit for a rejected manifest."),
    "closedMessage": ("fork-ahead", "Message per closed reason."),
    "preDeployment": ("fork-ahead", "Pre-deploy state."),
    "configuredAddress": ("fork-ahead", "Checksum helper for manifest addresses."),
    "validDecimals": ("fork-ahead", "Decimals check for manifest tokens."),
    "normalizeAddress": ("fork-ahead", "Address comparison by checksum."),
    "deploymentTokenByAddress": ("fork-ahead", "Manifest lookup by address."),
    "addDeploymentTokens": ("fork-ahead", "Adds manifest tokens. Polkadot Hub also skips known and reserved tokens."),
    "safeStatsPath": ("fork-ahead", "Astar and Polkadot Hub accept only their own stats file. Shared version: exact match with the registry path."),
    "loadTokenList": ("fork-ahead", "Manifest tokens win over the shared list and duplicates are dropped. The default pair is resolved by address."),
    "showPriceChip": ("fork-ahead", "Hides the price chip when there is no price."),
    "toast": ("fork-ahead", REL_NOTE, [NOREF]),
    "setStatus": ("fork-ahead", REL_NOTE, [NOREF]),
    "previewImport": ("fork-ahead", REL_NOTE, [NOREF]),
    "routeNodes": ("fork-ahead", REL_NOTE, [NOREF]),
    "renderRecent": ("fork-ahead", REL_NOTE, [NOREF]),
    "bind": ("fork-ahead", REL_NOTE, [NOREF]),

    # --- BNB is ahead --------------------------------------------------------------------------
    "priceKey": ("bnb-ahead", "Spacing-1 tick fix. **Missing on all four forks.**"),
    "preferLabeledTick": ("bnb-ahead", "Spacing-1 tick fix."),
    "roundTicks": ("bnb-ahead", "Spacing-1 tick fix."),
    "commitPriceInput": ("bnb-ahead", "Spacing-1 tick fix: a typed price no longer lands one tick low."),
    "fmtPrice": ("bnb-ahead", "Shows enough decimals near 1.00 to tell neighbouring ticks apart."),
    "displayPrice": ("bnb-ahead", "Uses `fmtPrice`."),
    "renderRangeBar": ("bnb-ahead", "Uses `fmtPrice`."),
    "renderRange": ("bnb-ahead", "Uses `fmtPrice`; shows tick numbers at spacing 1."),
    "incPriceText": ("bnb-ahead", "Uses `fmtPrice`."),
    "paintIncrease": ("bnb-ahead", "Uses `fmtPrice`."),
    "checkTickMath": ("bnb-ahead", "Self-check covers the spacing-1 cases."),
    "feeLabel": ("bnb-ahead", "Same output on both sides (tested). The computed form is kept."),
    "renderPoolInfo": ("bnb-ahead", "Shows the current tick at spacing 1.", [NOREF, (r"pool exists yet|initialized|starting price", "text")]),
    "positionCard": ("bnb-ahead", "`fmtPrice` and spacing-1 tick notes come from BNB. Refusing to act when the tick spacing is unknown comes from the forks; BNB guesses 1. The NFT link path is a field.",
                     [NOREF, (r"nftUrl =", "field"),
                      (r"state\.spacing\[position\.fee\]|if \(!spacing\)|Could not verify this position|return card;", "fork-ahead")]),
}
RULES["decreasePosition"] = ("text", "Comment only.")
del RULES["syncTokenRow"]

DECL = re.compile(r"^(?:  |    )(?:(?:async )?function (\w+)|(?:const|let) (\w+))\b")
COMMENT = re.compile(r"^\s*(//|/\*|\*/|\*)")


def owners(lines):
    """Name of the top-level declaration each line belongs to. Leading comments go with what follows."""
    own = [None] * len(lines)
    header_end = next((i for i, line in enumerate(lines) if "*/" in line), -1)
    current, pending, indent = None, [], ""
    for i, line in enumerate(lines):
        if i <= header_end:
            own[i] = "(header)"
            continue
        match = DECL.match(line)
        # Four-space declarations count only when nothing is open (two forks mis-indent a few functions).
        if match and (current is None and not (line.startswith("    ") and "function" not in line)):
            current = match.group(1) or match.group(2)
            if current.startswith("switchTo"):
                current = "switchChain"
            for p in pending:
                own[p] = current
            pending = []
            own[i] = current
            if re.search(r";\s*(//.*)?$", line) or line.rstrip().endswith("}") and "{" in line:
                current = None
            continue
        if current is None:
            pending.append(i)
            continue
        own[i] = current
        if line in ("  }", "  };", "  ];", "  });"):
            current = None
    for p in pending:
        own[p] = "(footer)"
    return own


def load(key):
    raw = (JS / FILES[key]).read_text(encoding="utf-8").split("\n")
    norm = []
    for line in raw:
        for pattern, token in NAMES[key]:
            line = re.sub(pattern, token, line)
        norm.append(line.rstrip())
    return raw, norm, owners(raw)


def classify(owner, line):
    if not line.strip() or COMMENT.match(line) or owner in ("(header)", "(footer)"):
        return "text"
    rule = RULES.get(owner)
    if rule is None:
        # A lone closing brace is where the diff aligned around an inserted function, not a change.
        return "text" if line.strip() == "}" else None
    for pattern, category in (rule[2] if len(rule) > 2 else []):
        if re.search(pattern, line):
            return category
    return rule[0]


def changed(a, b):
    """Changed line indexes on each side."""
    left, right = set(), set()
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if op != "equal":
            left.update(range(i1, i2))
            right.update(range(j1, j2))
    return left, right


def build():
    b_raw, b_norm, b_own = load(BASE)
    rows, unknown = [], []
    for fork in FORKS:
        f_raw, f_norm, f_own = load(fork)
        raw_l, raw_r = changed(b_raw, f_raw)
        norm_l, norm_r = changed(b_norm, f_norm)
        # A line can differ in either pass (the two alignments are independent): cover the union.
        for side, raw, own, in_raw, in_norm in (
            (BASE, b_raw, b_own, raw_l, norm_l), (fork, f_raw, f_own, raw_r, norm_r),
        ):
            for i in sorted(in_raw | in_norm):
                category = classify(own[i], raw[i]) if i in in_norm else "name"
                if category is None:
                    unknown.append((fork, side, i + 1, own[i], raw[i].strip()))
                rows.append((fork, side, i + 1, own[i], category, raw[i].strip()))
    return rows, unknown


def render(rows):
    per_fork = collections.Counter((r[0], r[4]) for r in rows)
    by_decl = collections.defaultdict(lambda: collections.Counter())
    for fork, _side, _line, owner, category, _text in rows:
        if category not in ("name", "text"):
            by_decl[(category, owner)][fork] += 1
    out = [
        "# V3 fork parity table",
        "",
        "Generated by `python3 scripts/v3-parity/build-table.py`. Do not edit by hand.",
        "",
        "Every line that differs between `docs/js/v3.js` (BNB) and each per-chain fork has exactly one category.",
        "`--check` fails when a line has none. `--csv FILE` writes one row per line.",
        "",
        "## Totals",
        "",
        "Lines counted on both sides of each diff.",
        "",
        "| Category | Base | Soneium | Astar | Polkadot Hub | Meaning |",
        "| --- | ---: | ---: | ---: | ---: | --- |",
    ]
    for category, meaning in CATEGORIES.items():
        cells = " | ".join(str(per_fork[(fork, category)]) for fork in FORKS)
        out.append(f"| {category} | {cells} | {meaning} |")
    totals = " | ".join(str(sum(v for (f, _c), v in per_fork.items() if f == fork)) for fork in FORKS)
    out.append(f"| **total** | {totals} | |")
    for category in ("hook", "field", "fork-ahead", "bnb-ahead"):
        out += ["", f"## {category}", "", CATEGORIES[category], "",
                "| Declaration | Base | Soneium | Astar | Polkadot Hub | Decision |",
                "| --- | ---: | ---: | ---: | ---: | --- |"]
        for (cat, owner), counts in sorted(by_decl.items(), key=lambda kv: kv[0][1].lower()):
            if cat != category:
                continue
            cells = " | ".join(str(counts[fork] or "·") for fork in FORKS)
            out.append(f"| `{owner}` | {cells} | {RULES[owner][1]} |")
    out += ["", PREREQUISITES.strip()]
    return "\n".join(out) + "\n"


# Read on 23 Dec 2026 with eth_call against each chain's public RPC.
PREREQUISITES = """
## Before BNB can read its manifest

`docs/deployments/bsc.json` is older than the other four manifests. The shared loader needs these first:

- `rpcUrls`, `tokens`, `stats` and `nativeCurrency` are missing.
- `feeTiers` lists 500, 3000 and 10000. The factory also has 10 and 50 enabled, both with tick spacing 1.

`base.json` has the same gap for 50 and 100, both with tick spacing 1. Base is therefore the only fork where
the missing spacing-1 fix can show: typing 1.0004 to 1.0014 gives ticks 3 to 13 there and 4 to 14 on BNB.

On all five chains the router, position manager and quoter report the manifest's factory() and WETH9(), so
adding `verifyPeripheryBindings` to BNB and Base does not lock anyone out.
"""


def main():
    rows, unknown = build()
    if unknown:
        for item in unknown:
            print("unclassified: %s %s:%d [%s] %s" % item, file=sys.stderr)
        return 1
    if "--csv" in sys.argv:
        with open(sys.argv[sys.argv.index("--csv") + 1], "w", newline="", encoding="utf-8") as handle:
            writer = csv.writer(handle)
            writer.writerow(["fork", "file", "line", "declaration", "category", "text"])
            writer.writerows((f, FILES[s], n, o, c, t) for f, s, n, o, c, t in rows)
    text = render(rows)
    if "--check" in sys.argv:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            print("PARITY.md is stale. Run python3 scripts/v3-parity/build-table.py", file=sys.stderr)
            return 1
        print("PARITY.md is current: %d lines, all classified." % len(rows))
        return 0
    OUT.write_text(text, encoding="utf-8")
    print("wrote %s: %d lines, all classified." % (OUT.relative_to(ROOT), len(rows)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
