// Dependency-free ES module for browsers and Node 20+. No wallet/provider required.
const base = new URL('./', import.meta.url);
export const feeds = Object.freeze(['networks', 'pools', 'liquidity', 'fees', 'contracts', 'opportunities']);

async function request(url, options) {
  const response = await fetch(url, {
    ...options, redirect: 'error', signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function loadJson(name) {
  const url = new URL(`${name}.json`, base);
  if (url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    return JSON.parse(await readFile(fileURLToPath(url), 'utf8'));
  }
  return request(url);
}

export async function getListedTokenAddresses(chainId) {
  const { tokens } = await loadJson('../../token-list');
  if (!Array.isArray(tokens)) throw new Error('Invalid token list');
  return new Set(tokens.filter(t => t.chainId === chainId).map(t => address(t.address)));
}

export function isFresh(source, now = Math.floor(Date.now() / 1000)) {
  return Number.isSafeInteger(source.updatedAt) && Number.isSafeInteger(source.expiresAt)
    && source.updatedAt <= now && now < source.expiresAt;
}

export async function getFeed(name, chainId) {
  if (!feeds.includes(name)) throw new Error('Unknown V3 feed');
  const data = await loadJson(name);
  if (data.schemaVersion !== 1 || data.protocol !== 'SoneVibe DEX V3'
      || !Array.isArray(data.sources) || !Array.isArray(data[name])) throw new Error('Invalid V3 feed');
  const matches = row => chainId === undefined || row.chainId === chainId;
  const sources = data.sources.filter(matches).map(s => ({ ...s, fresh: isFresh(s) }));
  if (!sources.length) throw new Error('Unsupported chainId');
  const rows = data[name].filter(matches).filter(row => {
    const source = sources.find(s => s.chainId === row.chainId);
    if (!source || source.factory !== row.factory) throw new Error('Feed chain/factory mismatch');
    return name !== 'opportunities' || (source.fresh && row.expiresAt === source.expiresAt);
  });
  return { ...data, sources, [name]: rows };
}

export async function getPools(chainId) {
  const { sources, pools } = await getFeed('pools', chainId);
  return pools.map(pool => ({ ...pool, snapshot: sources.find(s => s.chainId === pool.chainId) }));
}

function address(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{40}$/i.test(value) || BigInt(value) === 0n) {
    throw new Error('Invalid address');
  }
  return value.toLowerCase();
}

const word = value => BigInt(value).toString(16).padStart(64, '0');

// Single-hop exact input. All amounts are integer strings in base units.
export async function quoteExactInputSingle({ chainId, pool, tokenIn, amountIn, rpcUrl }) {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error('Invalid chainId');
  const target = address(pool);
  const input = address(tokenIn);
  if (typeof amountIn !== 'string' || !/^[1-9]\d{0,77}$/.test(amountIn) || BigInt(amountIn) >= 2n ** 255n) {
    throw new Error('Invalid amountIn: use a positive integer string in base units');
  }
  const [pools, { contracts }] = await Promise.all([getPools(chainId), getFeed('contracts', chainId)]);
  const row = pools.find(p => address(p.address) === target);
  if (!row) throw new Error('Pool not indexed on this chain');
  const [a, b] = [address(row.token0.address), address(row.token1.address)];
  if (input !== a && input !== b) throw new Error('Token not in pool');
  const tokenOut = input === a ? b : a;
  const { addresses, rpcUrls } = contracts[0];
  const factory = address(addresses.UniswapV3Factory);
  const quoter = address(addresses.QuoterV2);
  if (factory !== address(row.factory) || factory !== address(contracts[0].factory)) throw new Error('Factory mismatch');
  if (!Number.isInteger(row.fee) || row.fee < 0 || row.fee >= 1_000_000) throw new Error('Invalid fee');

  const url = new URL(rpcUrl ?? rpcUrls[0]);
  if (url.protocol !== 'https:') throw new Error('HTTPS RPC required');
  let nextId = 0;
  async function rpc(method, params = []) {
    const id = ++nextId;
    const reply = await request(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
    });
    if (reply.id !== id || reply.error || !/^0x[\da-f]+$/i.test(reply.result)) {
      throw new Error(`RPC failed: ${method}`);
    }
    return reply.result;
  }
  if (BigInt(await rpc('eth_chainId')) !== BigInt(chainId)) throw new Error('Wrong RPC chain');
  const block = await rpc('eth_blockNumber');
  const call = (to, data) => rpc('eth_call', [{ to, data }, block]);
  // factory() and getPool(address,address,uint24) at the same block as the quote.
  const [boundFactory, registeredPool] = await Promise.all([
    call(quoter, '0xc45a0155'),
    call(factory, '0x1698ee82' + word(a) + word(b) + word(row.fee))
  ]);
  if (boundFactory.toLowerCase() !== '0x' + word(factory)) throw new Error('Wrong QuoterV2 factory');
  if (registeredPool.toLowerCase() !== '0x' + word(target)) throw new Error('Wrong factory pool');
  // quoteExactInputSingle((address,address,uint256,uint24,uint160)), no price limit.
  const data = '0xc6a5026a' + [input, tokenOut, amountIn, row.fee, 0].map(word).join('');
  const result = await call(quoter, data);
  if (result.length !== 258) throw new Error('Invalid quote response');
  const [amountOut, sqrtPriceX96After, ticks, gasEstimate] = result.slice(2).match(/.{64}/g)
    .map(hex => BigInt('0x' + hex).toString());
  // With no price limit, V3 can stop at the global bound after a partial fill.
  // QuoterV2 still returns a positive amountOut, so reject that boundary.
  const after = BigInt(sqrtPriceX96After);
  const minSqrt = 4295128739n, maxSqrt = 1461446703485210103287273052203988822378723970342n;
  if (amountOut === '0' || after >= 2n ** 160n || Number(ticks) >= 2 ** 32) {
    throw new Error('Invalid or zero quote');
  }
  if (after <= minSqrt + 1n || after >= maxSqrt - 1n) {
    throw new Error('Insufficient liquidity for the full amount');
  }
  return {
    chainId, block, pool: target, fee: row.fee, tokenIn: input, tokenOut,
    amountIn, amountOut, sqrtPriceX96After, initializedTicksCrossed: Number(ticks), gasEstimate
  };
}
