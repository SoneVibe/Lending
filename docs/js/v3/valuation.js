// Shared V3 TVL valuation. Pure ESM: no DOM, no ethers, no network calls.
// The indexer fetches prices and passes them in. The browser can import the same module.
//
// A side counts toward TVL only when the token is not excluded by address and the
// price source is independent: "anchor", "chainlink", "defillama", or "defillama-cached".
// "pool-spot", "self", or a missing price contribute $0 and list the token in unpricedTokens.

const INDEPENDENT_SOURCES = new Set(["anchor", "chainlink", "defillama", "defillama-cached"]);

export const TVL_METHOD = "independent-price-v1";

// Compared lowercase. SONEVIBE on BNB Chain is excluded from primary TVL even if a price exists.
export const EXCLUDED_TVL_TOKENS = {
  56: ["0x74d9431c9cd7a1872fcef824348a8475f6e0ef99"]
};

const lc = (value) => String(value || "").toLowerCase();

function excludedSet(chainId) {
  const list = EXCLUDED_TVL_TOKENS[chainId] || EXCLUDED_TVL_TOKENS[Number(chainId)] || [];
  return new Set(list.map(lc));
}

function independentPrice(price, source, token, anchors) {
  if (price == null || !Number.isFinite(price) || price <= 0) return false;
  if (!INDEPENDENT_SOURCES.has(source)) return false;
  if (source === "anchor" && anchors) {
    const allowed = anchors instanceof Set ? anchors : new Set([...anchors].map(lc));
    if (!allowed.has(lc(token))) return false;
  }
  return true;
}

function sideAmount(amount) {
  const n = typeof amount === "bigint" ? Number(amount) : Number(amount);
  return Number.isFinite(n) ? n : 0;
}

// amount0 and amount1 are token units, not raw integers.
// Returns usd for the counted sides only. Excluded own-token balances are reported separately.
export function poolTvl({
  chainId, token0, token1, amount0, amount1,
  price0, price1, source0, source1, poolAddress, anchors
}) {
  void poolAddress;
  const excluded = excludedSet(chainId);
  const excludedOwnToken = [];
  const unpricedTokens = [];
  let usd = 0;
  let complete = true;

  const sides = [
    { token: token0, amount: sideAmount(amount0), price: price0, source: source0 },
    { token: token1, amount: sideAmount(amount1), price: price1, source: source1 }
  ];

  for (const side of sides) {
    if (excluded.has(lc(side.token))) {
      const notionalUsd = side.price != null && Number.isFinite(side.price) ? side.amount * side.price : null;
      excludedOwnToken.push({ address: side.token, amount: side.amount, notionalUsd });
      complete = false;
      continue;
    }
    if (!independentPrice(side.price, side.source, side.token, anchors)) {
      unpricedTokens.push(side.token);
      complete = false;
      continue;
    }
    usd += side.amount * side.price;
  }

  return { usd, complete, excludedOwnToken, unpricedTokens };
}
