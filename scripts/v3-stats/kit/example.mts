import * as ethers from 'ethers';
import { createRouter } from '../../../docs/api/v1/router.js';
import { DAI, USDT } from '../../../docs/api/v1/measure.js';

const recipient = process.argv[2];
if (!recipient) throw new Error('Pass a public recipient address');
const adapter = await createRouter(ethers, { chainId: 56, rpcUrl: process.env.V3_RPC_URL });
const fees: number[] = [10, 50];
for (const fee of fees) {
  // prepare performs fresh discovery and quoting, not an encoding of an earlier price.
  const result = await adapter.prepare({
    tokenIn: DAI, tokenOut: USDT, fee, amountIn: ethers.parseUnits('1', 18).toString(), recipient
  });
  console.log(JSON.stringify(result));
}
