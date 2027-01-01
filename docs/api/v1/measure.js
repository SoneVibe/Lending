import { createRouter } from './router.js';

// BNB Chain only. Identify Binance-Peg assets by address, not pool metadata.
export const DAI = '0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3';
export const USDT = '0x55d398326f99059fF775485246999027B3197955';
const peers = [
  { name: 'Uniswap', fees: [100, 500, 3000, 10000],
    factory: '0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7', quoter: '0x78D78E420Da98ad378D7799bE8f4AF69033EB077' },
  { name: 'PancakeSwap', fees: [100, 500, 2500, 10000],
    factory: '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865', quoter: '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997' }
];

function shallow(tier, quote) {
  if (quote?.error === 'Partial fill') return true;
  if (!quote?.amountIn || !tier.liquidity || !tier.sqrtPriceX96) return false;
  // Compare input with 0.5% of the current range's virtual input reserve, in token base units.
  const price = BigInt(tier.sqrtPriceX96), q96 = 1n << 96n;
  const zeroForOne = quote.tokenIn.toLowerCase() === tier.token0.toLowerCase();
  return BigInt(quote.amountIn) * 200n * (zeroForOne ? price : q96) >=
    BigInt(tier.liquidity) * (zeroForOne ? q96 : price);
}

function observe({ block, venues }, name, index) {
  const venue = venues.find(v => v.name === name);
  if (!venue || venue.error) return { block, error: venue?.error || 'Venue missing', details: [] };
  let best = null;
  const details = venue.tiers.map(tier => {
    const quote = tier.quotes?.[index];
    const expected = tier.quotes || tier.status === 'active' || tier.status === 'no active liquidity';
    const failure = tier.error || quote?.error || (expected && !quote?.amountOut ? 'Missing quote' : undefined);
    const amountOut = failure ? undefined : quote?.amountOut;
    const detail = { fee: tier.fee, pool: tier.pool, amountOut, failure, status: failure || tier.status,
      liquidity: tier.liquidity, shallow: shallow(tier, quote) };
    if (amountOut && (!best || BigInt(amountOut) > BigInt(best.amountOut))) best = detail;
    return detail;
  });
  return { block, best, details };
}

function commonStatus(statuses) {
  return statuses.length && statuses.every(s => s === statuses[0]) ? statuses[0] : 'Incomplete comparison';
}

function blockStatus({ error, details }) {
  const reasons = error ? [error] : details.filter(d => d.failure).map(d => d.failure);
  return commonStatus(reasons.map(reason => {
    if (reason === 'Partial fill') return 'Insufficient liquidity';
    if (['Quote failed', 'Pool check failed', 'Venue check failed'].includes(reason)) return 'Quote unavailable';
    return 'Incomplete comparison';
  }));
}

export function summarize(blocks, index) {
  if (blocks.length !== 3 || new Set(blocks.map(b => b.block)).size !== 3) {
    throw new Error('Expected three distinct comparison blocks');
  }
  let excluded = 0;
  const results = ['SoneVibe', ...peers.map(p => p.name)].map(name => {
    const observations = blocks.map(block => observe(block, name, index));
    const failures = observations.flatMap(o => o.details.filter(d => d.failure));
    excluded += new Set(failures.map(d => d.fee)).size;
    const full = observations.filter(o => o.best);
    // Select the best tier independently at each block, then the middle observed integer output.
    full.sort((a, b) => {
      const x = BigInt(a.best.amountOut), y = BigInt(b.best.amountOut);
      return x < y ? -1 : x > y ? 1 : 0;
    });
    const best = full.length === 3 ? { ...full[1].best, block: full[1].block } : null;
    // A failed tier cannot explain a missing median if another tier filled that block.
    const status = best ? null : commonStatus(observations.filter(o => !o.best).map(blockStatus));
    return { name, observations, best, status };
  });
  const own = results[0].best;
  for (const peer of results.slice(1)) {
    if (own && peer.best) peer.delta = String(BigInt(peer.best.amountOut) - BigInt(own.amountOut));
  }
  const eligible = results.filter(r => r.best);
  let verdict;
  if (eligible.length === results.length) {
    const highest = eligible.reduce((max, r) => BigInt(r.best.amountOut) > max ? BigInt(r.best.amountOut) : max, 0n);
    const leaders = eligible.filter(r => BigInt(r.best.amountOut) === highest).map(r => r.name);
    verdict = leaders.length > 1 ? `Tie: ${leaders.join(' / ')}` : `Highest: ${leaders[0]}`;
  } else {
    verdict = `${commonStatus(results.filter(r => !r.best).map(r => r.status))} · not ranked`;
  }
  return { results, verdict, excluded, venueCount: eligible.length };
}

export async function measure(ethers, rpcUrl) {
  const adapter = await createRouter(ethers, { chainId: 56, rpcUrl });
  const samples = [DAI, USDT].flatMap(tokenIn => [1, 10, 100, 250, 500, 1000].map(size => ({
    tokenIn, tokenOut: tokenIn === DAI ? USDT : DAI, amountIn: String(BigInt(size) * 10n ** 18n)
  })));
  const blocks = await adapter.compare(samples, peers);
  if (blocks.some(b => b.venues.some(v => v.tiers.some(t => t.quotes && (t.decimals0 !== 18 || t.decimals1 !== 18))))) {
    throw new Error('Unexpected BNB token decimals');
  }
  return { blocks: blocks.map(({ block, blockHash, timestamp }) => ({ block, blockHash, timestamp })),
    rows: samples.map((sample, i) => ({ ...sample, ...summarize(blocks, i) })) };
}
