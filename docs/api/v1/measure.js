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
  let incomplete = false;
  const results = venues.map(({ name, tiers, error }) => {
    let best = null;
    const details = tiers.map(tier => {
      const quote = tier.quotes?.[index];
      const failure = tier.error || quote?.error;
      if (failure) incomplete = true;
      if (quote?.amountOut && (!best || BigInt(quote.amountOut) > BigInt(best.amountOut))) {
        best = { fee: tier.fee, amountOut: quote.amountOut };
      }
      return { fee: tier.fee, pool: tier.pool, amountOut: quote?.amountOut, failure, status: failure || tier.status };
    });
    if (error || !best) incomplete = true;
    return { name, best, error, details };
  });
  const own = results[0].best;
  for (const peer of results.slice(1)) {
    if (own && peer.best) peer.delta = String(BigInt(peer.best.amountOut) - BigInt(own.amountOut));
  }
  const higher = own && results.some(r => r.best && BigInt(r.best.amountOut) > BigInt(own.amountOut));
  const tied = own && results.slice(1).some(r => r.best?.amountOut === own.amountOut);
  const verdict = incomplete ? 'Incomplete · not ranked' : higher ? 'SoneVibe lower' : tied ? 'Tied highest' : 'SoneVibe higher';
  return { results, verdict };
}

export async function measure(ethers, rpcUrl) {
  const adapter = await createRouter(ethers, { chainId: 56, rpcUrl });
  const samples = [DAI, USDT].flatMap(tokenIn => [1, 10, 100].map(size => ({
    tokenIn, tokenOut: tokenIn === DAI ? USDT : DAI, amountIn: String(BigInt(size) * 10n ** 18n)
  })));
  const { venues, ...head } = await adapter.compare(samples, peers);
  if (venues.some(v => v.tiers.some(t => t.quotes && (t.decimals0 !== 18 || t.decimals1 !== 18)))) {
    throw new Error('Unexpected BNB token decimals');
  }
  return { ...head, rows: samples.map((sample, i) => ({ ...sample, ...summarize(venues, i) })) };
}
