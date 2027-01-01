// Local JSON bridge for non-JS clients. Uses the indexer's pinned ethers, not its jobs.
import * as ethers from 'ethers';
import { createRouter } from '../../../docs/api/v1/router.js';
import { DAI, USDT } from '../../../docs/api/v1/measure.js';

const [mode = 'quote', input, recipient] = process.argv.slice(2);
const params = input ? JSON.parse(input) : { chainId: 56, tokenIn: DAI, tokenOut: USDT, fee: 10, amountIn: '1000000000000000000' };
const adapter = await createRouter(ethers, { chainId: params.chainId, rpcUrl: process.env.V3_RPC_URL });
if (!['discover', 'quote', 'prepare', 'scan'].includes(mode)) throw new Error('Use discover, quote, prepare or scan');
const result = await adapter[mode]({ ...params, recipient });
console.log(JSON.stringify(result));
