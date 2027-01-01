import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as ethers from 'ethers';
import { createRouter } from '../../../docs/api/v1/router.js';
import { getPools, quoteExactInputSingle } from '../../../docs/api/v1/sdk.js';
import { DAI, USDT, measure, summarize } from '../../../docs/api/v1/measure.js';

const read = path => JSON.parse(readFileSync(new URL('../../../docs/' + path, import.meta.url)));
const manifest = read('deployments/bsc.json');
const { UniswapV3Factory: factory, SwapRouter: router, WETH9 } = manifest.contracts;
const pool = '0x1111111111111111111111111111111111111111';
const input = { tokenIn: USDT, tokenOut: DAI, amountIn: '1000', fee: 37, recipient: WETH9 };
const hash = ethers.id('block');
const coder = ethers.AbiCoder.defaultAbiCoder();
const selector = name => ethers.id(name).slice(0, 10);

function fixture(overrides = {}) {
  const state = {
    chainId: 56, head: 1200, timestamp: Math.floor(Date.now() / 1000), pool, spacing: 2, fee: input.fee,
    liquidity: 100, price: 1n << 96n, out: 999, after: 1n << 96n, logs: [], ...overrides
  };
  const calls = [];
  class Provider {
    async send(method, params) {
      calls.push([method, ...params]);
      if (method === 'eth_chainId') return ethers.toQuantity(state.chainId);
      if (method === 'eth_getBlockByNumber') {
        const latest = params[0] === 'latest';
        return { number: latest ? ethers.toQuantity(state.head) : params[0],
          timestamp: ethers.toQuantity(state.timestamp), hash: latest ? hash : state.changedHash ?? hash };
      }
      if (method === 'eth_getLogs') return state.logs;
      assert.equal(method, 'eth_call');
      assert.equal(params[1], ethers.toQuantity(state.head));
      const { to, data } = params[0];
      const one = (type, value) => coder.encode([type], [value]);
      switch (data.slice(0, 10)) {
        case selector('factory()'): return one('address', state.wrongBinding === to ? pool : factory);
        case selector('owner()'): return one('address', manifest.factoryOwner);
        case selector('WETH9()'): return one('address', WETH9);
        case selector('getPool(address,address,uint24)'): return one('address', state.pool);
        case selector('feeAmountTickSpacing(uint24)'): return one('int24', state.spacing);
        case selector('token0()'): return one('address', state.token0 ?? DAI);
        case selector('token1()'): return one('address', USDT);
        case selector('fee()'): return one('uint24', state.fee);
        case selector('tickSpacing()'): return one('int24', state.poolSpacing ?? 2);
        case selector('decimals()'): return one('uint8', 18);
        case selector('liquidity()'): return one('uint128', state.liquidity);
        case selector('slot0()'): return coder.encode(['uint160', 'int24'], [state.price, -1]);
        case selector('quoteExactInputSingle((address,address,uint256,uint24,uint160))'):
          if (state.sample) return state.sample(coder.decode(['address','address','uint256','uint24','uint160'], '0x' + data.slice(10)));
          assert.deepEqual([...coder.decode(['address','address','uint256','uint24','uint160'], '0x' + data.slice(10))],
            [USDT, DAI, 1000n, 37n, 0n]);
          return coder.encode(['uint256','uint160','uint32','uint256'], [state.out, state.after, 1, 75000]);
        default: assert.fail(`Unexpected selector ${data}`);
      }
    }
  }
  const library = { ...ethers, JsonRpcProvider: Provider };
  return { state, calls, library, connect: () => createRouter(library, { chainId: 56 }) };
}

test('new unindexed tier: discovery, quote and exact unsigned calls use one pinned block', async () => {
  assert.ok(!(await getPools(56)).some(p => p.address === pool));
  await assert.rejects(quoteExactInputSingle({ ...input, chainId: 56, pool }), /not indexed/);
  const { connect, state } = fixture({ price: 0, liquidity: 0 });
  const dex = await connect();
  assert.equal((await dex.discover(input)).status, 'uninitialized');
  await assert.rejects(dex.quote(input), /uninitialized/);
  state.price = 1n << 96n;
  assert.equal((await dex.discover(input)).status, 'no active liquidity');
  state.liquidity = 100;
  const result = await dex.prepare(input);
  assert.equal(result.pool, pool);
  assert.equal(result.block, state.head);
  assert.equal(result.tickSpacing, 2);
  assert.equal(result.amountOut, '999');
  assert.equal(result.swap.to, router);
  assert.equal(result.approval.to, USDT);
  assert.equal(result.approval.data, '0x095ea7b3' + coder.encode(['address', 'uint256'], [router, 1000]).slice(2));
  const iface = new ethers.Interface(read('abi/v3/swapRouter.json'));
  const [args] = iface.decodeFunctionData('exactInputSingle', result.swap.data);
  assert.deepEqual([...args], [USDT, DAI, 37n, WETH9, BigInt(state.timestamp + 1200), 1000n, 994n, 0n]);
  state.out = 1500;
  assert.equal((await dex.prepare({ ...input, slippageBps: 100 })).amountOutMinimum, '1485');
});

test('preparation fails closed on identity, stale, incomplete and invalid inputs', async () => {
  for (const [overrides, expected] of [
    [{ chainId: 1 }, /Wrong RPC chain/], [{ timestamp: 1 }, /Stale/],
    [{ changedHash: ethers.id('fork') }, /Block changed/], [{ pool: ethers.ZeroAddress }, /no pool/],
    [{ spacing: 0 }, /spacing/], [{ token0: WETH9 }, /identity/], [{ fee: 50 }, /identity/],
    [{ wrongBinding: router }, /SwapRouter/], [{ wrongBinding: manifest.contracts.QuoterV2 }, /QuoterV2/],
    [{ after: 4295128740n }, /Partial/], [{ after: 1461446703485210103287273052203988822378723970341n }, /Partial/],
    [{ out: 0 }, /Zero output/], [{ out: 1 }, /Zero minimum/]
  ]) {
    const dex = await fixture(overrides).connect();
    await assert.rejects(dex.prepare(input), expected);
  }
  const dex = await fixture().connect();
  for (const bad of [{ recipient: ethers.ZeroAddress }, { slippageBps: -1 }, { slippageBps: 10000 },
    { amountIn: '0' }, { amountIn: 1 }, { amountIn: String(2n ** 255n) }, { tokenIn: DAI }]) {
    await assert.rejects(dex.prepare({ ...input, ...bad }));
  }
});

test('bounded discovery orders, deduplicates and verifies new tiers and pools; reorg stops continuation', async () => {
  const log = { address: factory, blockNumber: '0x65', blockHash: hash, logIndex: '0x1' };
  const word = n => ethers.zeroPadValue(ethers.toBeHex(n), 32);
  const created = { ...log, topics: [ethers.id('PoolCreated(address,address,uint24,int24,address)'), word(DAI), word(USDT), word(37)],
    data: coder.encode(['int24', 'address'], [2, pool]) };
  const enabled = { ...log, logIndex: '0x0', topics: [ethers.id('FeeAmountEnabled(uint24,int24)'), word(37), word(2)], data: '0x' };
  const { connect, calls, state } = fixture({ logs: [created, created, enabled] });
  const dex = await connect();
  const { events, cursor } = await dex.scan({ fromBlock: 100 });
  assert.deepEqual(events.map(e => e.name), ['FeeAmountEnabled', 'PoolCreated']);
  assert.equal(events[1].pool, pool);
  assert.equal(cursor.block, 599);
  state.logs = [];
  await dex.scan({ cursor });
  assert.deepEqual(calls.filter(([m]) => m === 'eth_getLogs').map(([, f]) => [Number(f.fromBlock), Number(f.toBlock)]),
    [[100, 599], [600, 1099]]);
  state.logs = [{ ...created, removed: true }];
  await assert.rejects(dex.scan({ fromBlock: 100 }), /removed/);
  state.changedHash = ethers.id('reorg');
  await assert.rejects(dex.scan({ cursor }), /rewind/);
});

test('rank only observed full fills, preserve exact ties and count excluded tiers per size', () => {
  const own = { name: 'SoneVibe', tiers: [
    { fee: 10, quotes: [{ amountOut: '1000000000000000002' }, { error: 'Partial fill', amountOut: '9999999999999999999' }] },
    { fee: 50, quotes: [{ amountOut: '1000000000000000000' }, { amountOut: '1000000000000000000' }] },
    { fee: 500, status: 'no pool' }
  ] };
  const peer = { name: 'Uniswap', tiers: [
    { fee: 100, quotes: [{ amountOut: '1000000000000000001' }, { amountOut: '1000000000000000001' }] }
  ] };
  const third = { name: 'PancakeSwap', tiers: [
    { fee: 10000, quotes: [{ error: 'Quote failed' }, { amountOut: '1000000000000000001' }] }
  ] };
  const first = summarize([own, peer, third], 0);
  assert.equal(first.verdict, 'Highest: SoneVibe');
  assert.equal(first.venueCount, 2);
  assert.equal(first.excluded, 1);
  assert.equal(first.results[2].details[0].failure, 'Quote failed');
  const second = summarize([own, peer, third], 1);
  assert.equal(second.verdict, 'Tie: Uniswap / PancakeSwap');
  assert.equal(second.excluded, 1);
  assert.equal(second.results[0].best.fee, 50);
  assert.equal(second.results[1].delta, '1');
  assert.equal(summarize([own, peer], 1).verdict, 'Highest: Uniswap');
  const alone = summarize([own, { name: 'Uniswap', tiers: [{ fee: 500, error: 'Pool check failed' }] }, third], 0);
  assert.equal(alone.excluded, 2);
  assert.equal(alone.venueCount, 1);
  assert.equal(alone.verdict, 'Not enough venues to rank');
  assert.equal(summarize([{ name: 'SoneVibe', tiers: [] }, peer, third], 1).verdict, 'Tie: Uniswap / PancakeSwap');
});

test('a partial fill or revert affects only that size and direction; mismatched venues stay excluded', async () => {
  const { library } = fixture({ fee: 10, spacing: 1, poolSpacing: 1, sample: ([token, , amount]) => {
    if (token === USDT) throw new Error('Simulation reverted');
    const after = amount > 10n ** 18n ? 4295128740n : 1n << 96n;
    return coder.encode(['uint256','uint160','uint32','uint256'], [amount, after, 1, 75000]);
  } });
  const { rows } = await measure(library);
  assert.equal(rows.length, 12);
  for (const tokenIn of [DAI, USDT]) {
    assert.deepEqual(rows.filter(r => r.tokenIn === tokenIn).map(r => r.amountIn),
      [1n, 10n, 100n, 250n, 500n, 1000n].map(n => String(n * 10n ** 18n)));
  }
  assert.ok(rows.every(row => row.results.slice(1).every(r => r.error && !r.best)));
  assert.ok(rows.every(row => row.verdict === 'Not enough venues to rank'));
  assert.equal(rows[0].results[0].best.amountOut, String(10n ** 18n));
  assert.equal(rows[1].results[0].details.find(d => d.fee === 10).failure, 'Partial fill');
  assert.equal(rows[6].results[0].details.find(d => d.fee === 10).failure, 'Quote failed');
});
