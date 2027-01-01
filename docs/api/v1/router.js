// Read-only V3 adapter. Pass ethers v6 (no signer); the indexed SDK remains independent.
import { getFeed, getListedTokenAddresses } from './sdk.js';

const abi = [
  'function factory() view returns (address)',
  'function owner() view returns (address)',
  'function WETH9() view returns (address)',
  'function feeAmountTickSpacing(uint24) view returns (int24)',
  'function getPool(address,address,uint24) view returns (address)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function fee() view returns (uint24)',
  'function tickSpacing() view returns (int24)',
  'function liquidity() view returns (uint128)',
  // PancakeSwap has a wider feeProtocol field. Only decode the common prefix.
  'function slot0() view returns (uint160,int24)',
  'function decimals() view returns (uint8)',
  'function quoteExactInputSingle((address,address,uint256,uint24,uint160)) returns (uint256,uint160,uint32,uint256)',
  'function exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160)) payable returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'event PoolCreated(address indexed token0,address indexed token1,uint24 indexed fee,int24 tickSpacing,address pool)',
  'event FeeAmountEnabled(uint24 indexed fee,int24 indexed tickSpacing)'
];

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function recent(timestamp) {
  const age = Math.floor(Date.now() / 1000) - timestamp;
  check(Number.isSafeInteger(timestamp) && age >= -10 && age <= 60, 'Stale block or incorrect clock');
}

function validFee(fee) {
  check(Number.isInteger(fee) && fee >= 0 && fee < 1_000_000, 'Invalid fee');
}

export async function createRouter(ethers, { chainId, rpcUrl }) {
  check(Number.isSafeInteger(chainId) && chainId > 0, 'Invalid chainId');
  const [{ contracts: [deployment] }, { networks: [network] }, listed] = await Promise.all([
    getFeed('contracts', chainId), getFeed('networks', chainId),
    getListedTokenAddresses(chainId).catch(() => null)
  ]);
  function tokenFlags(token0, token1) {
    return {
      token0Verified: listed?.has(token0.toLowerCase()) ?? false,
      token1Verified: listed?.has(token1.toLowerCase()) ?? false,
      ...(!listed && { tokenListError: 'Token list unavailable; neither address verified' })
    };
  }
  const address = value => {
    check(typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) && BigInt(value) !== 0n, 'Invalid address');
    return ethers.getAddress(value);
  };
  const { UniswapV3Factory, QuoterV2, SwapRouter, WETH9 } = deployment.addresses;
  const factory = address(UniswapV3Factory), quoter = address(QuoterV2), router = address(SwapRouter);
  check(factory === address(deployment.factory) && factory === address(network.factory) &&
    address(network.wrappedNative) === address(WETH9), 'Deployment mismatch');
  const url = new URL(rpcUrl ?? deployment.rpcUrls[0]);
  check(url.protocol === 'https:', 'HTTPS RPC required');
  const request = new ethers.FetchRequest(url.href);
  request.timeout = 12000;
  const provider = new ethers.JsonRpcProvider(request, chainId, { staticNetwork: true, batchMaxCount: 8 });
  const rpc = (method, ...params) => provider.send(method, params);
  const iface = new ethers.Interface(abi);
  const blockAt = tag => rpc('eth_getBlockByNumber', tag, false);
  async function checkChain() {
    check(Number(await rpc('eth_chainId')) === chainId, 'Wrong RPC chain');
  }

  async function atBlock(run, target = 'latest') {
    await checkChain();
    const head = await blockAt(target);
    const tag = head?.number, block = Number(tag), timestamp = Number(head?.timestamp);
    check(Number.isSafeInteger(block) && block > 0 && ethers.isHexString(head.hash, 32) &&
      (target === 'latest' || target === tag), 'Invalid block');
    recent(timestamp);
    async function call(to, name, ...args) {
      const data = iface.encodeFunctionData(name, args);
      const result = await rpc('eth_call', { to, data }, tag);
      const decoded = iface.decodeFunctionResult(name, result);
      return decoded.length === 1 ? decoded[0] : decoded;
    }
    const result = await run(call, { timestamp, block, parentHash: head.parentHash });
    const [confirmed] = await Promise.all([blockAt(tag), checkChain()]);
    check(confirmed?.hash === head.hash && confirmed.number === tag, 'Block changed; retry');
    recent(timestamp);
    return { chainId, block, blockHash: head.hash, timestamp, ...result };
  }

  async function verify(call, venue, swap = false) {
    check(await call(venue.quoter, 'factory') === venue.factory, 'Wrong QuoterV2 factory');
    if (venue.factory !== factory) return;
    const [owner, wrapped, bound, routerWrapped] = await Promise.all([
      call(factory, 'owner'), call(quoter, 'WETH9'),
      swap && call(router, 'factory'), swap && call(router, 'WETH9')
    ]);
    check(owner === address(deployment.factoryOwner) && wrapped === address(WETH9), 'Wrong factory owner or wrapper');
    check(!swap || (bound === factory && routerWrapped === wrapped), 'Wrong SwapRouter deployment');
  }

  async function inspect(call, venue, tokenIn, tokenOut, fee) {
    validFee(fee);
    const [a, b] = [address(tokenIn), address(tokenOut)].sort((x, y) => BigInt(x) < BigInt(y) ? -1 : 1);
    check(a !== b, 'Identical tokens');
    const [spacing, pool] = await Promise.all([
      call(venue.factory, 'feeAmountTickSpacing', fee), call(venue.factory, 'getPool', a, b, fee)
    ]);
    const tickSpacing = Number(spacing);
    const pair = { token0: a, token1: b, ...tokenFlags(a, b) };
    if (pool === ethers.ZeroAddress) return { ...pair, fee, tickSpacing, status: spacing ? 'no pool' : 'disabled' };
    const [bound, first, second, tier, step, [price, tick], liquidity, decimals0, decimals1] = await Promise.all([
      call(pool, 'factory'), call(pool, 'token0'), call(pool, 'token1'), call(pool, 'fee'),
      call(pool, 'tickSpacing'), call(pool, 'slot0'), call(pool, 'liquidity'),
      call(a, 'decimals'), call(b, 'decimals')
    ]);
    const known = venue.factory === factory && network.feeTiers.find(t => t.fee === fee);
    check(bound === venue.factory && first === a && second === b && tier === BigInt(fee) &&
      spacing > 0n && spacing === step && (!known || known.tickSpacing === tickSpacing), 'Pool identity or spacing mismatch');
    return {
      pool, fee, tickSpacing, ...pair, decimals0: Number(decimals0), decimals1: Number(decimals1),
      tick: Number(tick), sqrtPriceX96: String(price), liquidity: String(liquidity),
      status: !price ? 'uninitialized' : liquidity ? 'active' : 'no active liquidity'
    };
  }

  async function simulate(call, target, tokenIn, tokenOut, fee, amountIn) {
    check(typeof amountIn === 'string' && /^[1-9]\d{0,76}$/.test(amountIn) &&
      BigInt(amountIn) < 2n ** 255n, 'Invalid raw input');
    const [out, after, ticks, gas] = await call(target, 'quoteExactInputSingle', [tokenIn, tokenOut, amountIn, fee, 0]);
    // No price limit: the global bounds are the only early stops for exact input.
    check(after > 4295128740n && after < 1461446703485210103287273052203988822378723970341n, 'Partial fill');
    check(out > 0n, 'Zero output');
    return { tokenIn, tokenOut, amountIn, amountOut: String(out), sqrtPriceX96After: String(after),
      initializedTicksCrossed: Number(ticks), gasEstimate: String(gas) };
  }

  const own = { name: 'SoneVibe', factory, quoter, fees: network.feeTiers.map(t => t.fee) };
  function lookup({ tokenIn, tokenOut, fee, amountIn, recipient, slippageBps = 50 }, mode) {
    return atBlock(async (call, { timestamp }) => {
      const swap = mode === 'prepare';
      const [, state] = await Promise.all([
        verify(call, own, swap), inspect(call, own, tokenIn, tokenOut, fee)
      ]);
      if (mode === 'discover') return state;
      check(state.pool && state.status !== 'uninitialized', state.status);
      const quote = await simulate(call, quoter, tokenIn, tokenOut, fee, amountIn);
      if (!swap) return { ...state, ...quote };
      const receiver = address(recipient);
      check(Number.isInteger(slippageBps) && slippageBps >= 0 && slippageBps < 10000, 'Invalid slippage');
      const minimum = BigInt(quote.amountOut) * BigInt(10000 - slippageBps) / 10000n;
      check(minimum > 0n, 'Zero minimum');
      const deadline = timestamp + 1200;
      const unsigned = (to, name, args) => ({ chainId, to, value: '0', data: iface.encodeFunctionData(name, args) });
      return {
        ...state, ...quote, recipient: receiver, deadline, amountOutMinimum: String(minimum),
        approval: unsigned(tokenIn, 'approve', [router, amountIn]),
        swap: unsigned(router, 'exactInputSingle', [[tokenIn, tokenOut, fee, receiver, deadline, amountIn, minimum, 0]])
      };
    });
  }

  // One bounded page per poll. Persist its anchor with the derived index, not just a height.
  async function scan({ fromBlock, cursor }) {
    return atBlock(async (call, { block: head }) => {
      check(await call(factory, 'owner') === address(deployment.factoryOwner), 'Wrong factory owner');
      if (cursor) {
        check(cursor.chainId === chainId && cursor.factory === factory && Number.isSafeInteger(cursor.block) &&
          cursor.block > 0 && ethers.isHexString(cursor.hash, 32),
          'Wrong cursor');
        check((await blockAt(ethers.toQuantity(cursor.block)))?.hash === cursor.hash, 'Reorg: rewind cursor');
        fromBlock = cursor.block + 1;
      }
      check(Number.isSafeInteger(fromBlock) && fromBlock > 0 && fromBlock <= head + 1, 'Invalid start block');
      const end = Math.min(fromBlock + 499, head);
      const anchor = await blockAt(ethers.toQuantity(end));
      check(ethers.isHexString(anchor?.hash, 32) && Number(anchor.number) === end, 'Missing page anchor');
      const topics = ['PoolCreated', 'FeeAmountEnabled'].map(name => iface.getEvent(name).topicHash);
      const logs = fromBlock > end ? [] : await rpc('eth_getLogs', {
        address: factory, topics: [topics], fromBlock: ethers.toQuantity(fromBlock), toBlock: ethers.toQuantity(end)
      });
      const events = [], seen = new Set();
      for (const log of logs) {
        const block = Number(log.blockNumber), index = Number(log.logIndex);
        check(!log.removed && address(log.address) === factory && Number.isSafeInteger(index) && index >= 0 &&
          Number.isSafeInteger(block) && block >= fromBlock && block <= end &&
          ethers.isHexString(log.blockHash, 32) && (await blockAt(log.blockNumber))?.hash === log.blockHash,
          'Invalid or removed factory log');
        const id = `${log.blockHash}:${index}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const { name, args } = iface.parseLog(log);
        const fee = Number(args.fee), tickSpacing = Number(args.tickSpacing);
        validFee(fee);
        check(tickSpacing > 0 && await call(factory, 'feeAmountTickSpacing', fee) === args.tickSpacing, 'Wrong event spacing');
        const event = { id, name, block, index, fee, tickSpacing };
        if (name === 'PoolCreated') {
          const { token0, token1, pool } = args;
          check(BigInt(token0) < BigInt(token1) && address(pool) === await call(factory, 'getPool', token0, token1, fee),
            'Wrong event pool');
          Object.assign(event, { token0, token1, pool, ...tokenFlags(token0, token1) });
        }
        events.push(event);
      }
      check((await blockAt(anchor.number))?.hash === anchor.hash, 'Reorg: retry page');
      return { cursor: { chainId, factory, block: end, hash: anchor.hash },
        events: events.sort((a, b) => a.block - b.block || a.index - b.index) };
    });
  }

  // Comparison venues can only supply read targets, never transaction destinations.
  async function compare(samples, peers) {
    const { tokenIn: a, tokenOut: b } = samples[0];
    check(samples.every(s => (s.tokenIn === a && s.tokenOut === b) || (s.tokenIn === b && s.tokenOut === a)),
      'Expected one token pair');
    async function sampleBlock(call, { parentHash }) {
      const venues = [];
      for (const venue of [own, ...peers]) {
        try {
          await verify(call, venue);
        } catch {
          venues.push({ name: venue.name, tiers: [], error: 'Venue check failed' });
          continue;
        }
        const tiers = [];
        for (const fee of venue.fees) {
          try {
            const state = await inspect(call, venue, a, b, fee);
            if (!state.pool || state.status === 'uninitialized') {
              tiers.push(state);
              continue;
            }
            const quotes = await Promise.all(samples.map(async ({ tokenIn, tokenOut, amountIn }) => {
              try {
                return await simulate(call, venue.quoter, tokenIn, tokenOut, fee, amountIn);
              } catch (error) {
                return { error: error.message === 'Partial fill' ? 'Partial fill' : 'Quote failed' };
              }
            }));
            tiers.push({ ...state, quotes });
          } catch {
            tiers.push({ fee, error: 'Pool check failed' });
          }
        }
        venues.push({ name: venue.name, tiers });
      }
      return { venues, parentHash };
    }

    // Only the read-only comparison samples history. Never substitute latest for a missing parent.
    const latest = await atBlock(sampleBlock);
    const blocks = [latest];
    for (let offset = 1; offset <= 2; offset++) {
      const previous = await atBlock(sampleBlock, ethers.toQuantity(latest.block - offset));
      check(previous.blockHash === blocks[0].parentHash && !blocks.some(b => b.blockHash === previous.blockHash),
        'Comparison blocks changed; retry');
      blocks.unshift(previous);
    }
    check((await blockAt(ethers.toQuantity(latest.block)))?.hash === latest.blockHash, 'Comparison reorg; retry');
    recent(blocks[0].timestamp);
    return blocks;
  }

  return { discover: input => lookup(input, 'discover'), quote: input => lookup(input, 'quote'),
    prepare: input => lookup(input, 'prepare'), scan, compare };
}
