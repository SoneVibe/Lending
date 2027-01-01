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

export function summarize(venues, index) {
  let excluded = 0;
  const results = venues.map(({ name, tiers, error }) => {
    let best = null;
    const details = tiers.map(tier => {
      const quote = tier.quotes?.[index];
      const failure = tier.error || quote?.error || (tier.quotes && !quote?.amountOut ? 'Missing quote' : undefined);
      if (failure) excluded++;
      const amountOut = failure || error ? undefined : quote?.amountOut;
      if (amountOut && (!best || BigInt(amountOut) > BigInt(best.amountOut))) {
        best = { fee: tier.fee, amountOut };
      }
      return { fee: tier.fee, pool: tier.pool, amountOut, failure, status: failure || tier.status };
    });
    return { name, best, error, details };
  });
  const own = results[0].best;
  for (const peer of results.slice(1)) {
    if (own && peer.best) peer.delta = String(BigInt(peer.best.amountOut) - BigInt(own.amountOut));
  }
  const eligible = results.filter(r => r.best);
  let verdict = 'Not enough venues to rank';
  if (eligible.length >= 2) {
    const highest = eligible.reduce((max, r) => BigInt(r.best.amountOut) > max ? BigInt(r.best.amountOut) : max, 0n);
    const leaders = eligible.filter(r => BigInt(r.best.amountOut) === highest).map(r => r.name);
    verdict = leaders.length > 1 ? `Tie: ${leaders.join(' / ')}` : `Highest: ${leaders[0]}`;
  }
  return { results, verdict, excluded, venueCount: eligible.length };
}

export async function measure(ethers, rpcUrl) {
  const adapter = await createRouter(ethers, { chainId: 56, rpcUrl });
  const samples = [DAI, USDT].flatMap(tokenIn => [1, 10, 100, 250, 500, 1000].map(size => ({
    tokenIn, tokenOut: tokenIn === DAI ? USDT : DAI, amountIn: String(BigInt(size) * 10n ** 18n)
  })));
  const { venues, ...head } = await adapter.compare(samples, peers);
  if (venues.some(v => v.tiers.some(t => t.quotes && (t.decimals0 !== 18 || t.decimals1 !== 18)))) {
    throw new Error('Unexpected BNB token decimals');
  }
  return { ...head, rows: samples.map((sample, i) => ({ ...sample, ...summarize(venues, i) })) };
}
