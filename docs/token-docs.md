# SONEVIBE docs

SONEVIBE is the native token of SoneVibe on BNB Chain. Verify the launch, check a trade or integrate a bot.

Machine-readable copy of the SONEVIBE docs. HTML: https://sonevibe.github.io/Lending/token-docs.html
Token page: https://sonevibe.github.io/Lending/token.html

## Quickstart
1. [Quote a buy or sell](https://sonevibe.github.io/Lending/token.html#curve). A local estimate is not a confirmed fill. Review the fresh quote in Swap.
2. [Compare BNB V3 pools](https://sonevibe.github.io/Lending/token.html#activity) before picking a fee tier or range.
3. [Run the agent check](https://sonevibe.github.io/Lending/token.html#agents) or [test QuoterV2](https://sonevibe.github.io/Lending/token.html#bots). The SDK and local MCP server do not sign.

## How to Buy
How to Buy SONEVIBE with USDT on SoneVibe DEX V3.
Official swap: https://sonevibe.github.io/Lending/v3.html?tab=swap&in=USDT&out=0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99&fee=10000
Approve only the exact USDT amount. Keep 0.5% slippage. chainId 56.
If your funds are on another network, [bridge to USDT on BNB Chain](https://sonevibe.github.io/Lending/bridge.html). If you hold another token on BNB Chain, [swap it to USDT on SoneVibe V3](https://sonevibe.github.io/Lending/v3.html?tab=swap&out=USDT); SoneVibe V3 is used when a route exists, and External Aggregator (KyberSwap) is available as a fallback or by choice. Review the route and any interface fee before signing, then return to buy SONEVIBE.

## Provide liquidity
Provide liquidity to SONEVIBE / USDT. Each swap pays the 1% pool fee. In-range LPs receive the LP share of that fee. At BNB Chain block 142257026, slot0().feeProtocol was 68 (4 on each token): the trader still pays 1%, 75% of that fee goes to in-range LPs, and 25% goes to the protocol. Fees are variable, not guaranteed.

### Liquidity bot checklist

1. Join pools, liquidity and fees by chainId and pool address. Require the same factory and snapshot block, `status: indexed` and `updatedAt <= now < expiresAt` (Unix seconds). Missing or expired data is not zero.
2. Compare `volume24h.usd`, `tvlUsd` and `fees24h.lpUsd` in the BNB snapshot. Volume counts the stablecoin side once; unpriced swaps are excluded. Estimated LP fees use the snapshot protocol share. Use TVL only with `tvlMethod: independent-price-v1`. Compare turnover only for positive TVL with `tvlComplete: true`. High turnover at a low fee tier may generate fewer fees than lower volume elsewhere. These are pool metrics, not position returns.
3. Read `slot0()`, spacing and active liquidity; simulate increasing trade sizes both ways with QuoterV2. Align launch ticks to multiples of 200. Higher ticks mean less USDT per SONEVIBE. A USDT-only bid below spot starts out of range and earns no fees until in range. Its bottom mark is not a sale quote. Model inventory changes, loss versus holding, gas and rebalancing costs.
4. Simulate deposits first. Check chainId 56 and the position manager before every transaction. Approve exact amounts, set slippage minimums and a 20-minute deadline and review in your wallet.

New position: https://sonevibe.github.io/Lending/v3.html?tab=new&in=USDT&out=0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99&fee=10000
[Simulate a bid](https://sonevibe.github.io/Lending/token.html#earn) · [Manage positions](https://sonevibe.github.io/Lending/v3.html?tab=positions) · [Bring USDT from another network](https://sonevibe.github.io/Lending/bridge.html)

## Add to Wallet
Add SONEVIBE to Your Wallet. Symbol SONEVIBE, 18 decimals.
Contract: 0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99

## How to Sell
[Open the 1% launch pool in Swap](https://sonevibe.github.io/Lending/v3.html?tab=swap&in=0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99&out=USDT&fee=10000).

The pool balance includes unclaimed fees. “Available for sellers” is a full-supply QuoterV2 probe of USDT output that can stop at a price limit, not an executable quote for your amount. Select Sell, quote your size, then review the SONEVIBE to USDT swap. Reduce the amount or cancel if it cannot fill. Price and liquidity are variable, not guaranteed.

## Concepts
The launch curve on the token page shows how the pool prices SONEVIBE. A mechanism, not a forecast.
The ERC-20 has no transfer tax. A swap through the launch pool costs 1% of input (10000 millionths), included in the quote: 0.01 USDT on 1 USDT before rounding. Network gas is separate in BNB; price impact depends on size and liquidity.

The protocol share comes out of that fee, not on top. Read `slot0().feeProtocol` at the quote block. Low four bits apply to USDT input; high four to SONEVIBE. Zero is off; 4 means one quarter. [Check the current split](https://sonevibe.github.io/Lending/token.html#earn).

## Fixed or can change
Fixed: 100,000,000 supply, no further mint, no owner, pause, blacklist, or transfer tax. Launch position #19 is held at 0x000000000000000000000000000000000000dEaD.
Can change: price and USDT in the pool, other providers' liquidity, the factory owner protocol fee, this website and its data feeds. At BNB Chain block 142257026 the SONEVIBE/USDT pool protocol fee was 1/4 on each token.

## Tokenomics
The constructor minted 100,000,000 SONEVIBE to the initial recipient. The public pool received 99,999,999.999999999999999996 SONEVIBE and zero USDT at launch. Four base units went to dEaD.

| Launch transaction | BNB Chain block and receipt |
| --- | --- |
| Deploy and mint | [142061463](https://bscscan.com/tx/0xfaa8b8490525f608dcbee5f0ca719e994b79e5ab7f67437502557fb40cd6ca63) |
| Exact approval to position manager | [142061738](https://bscscan.com/tx/0x51333097d82594aa28dc5ac0aa01a109e43af5452bb757f1daf5cacd2a1ed506) |
| Create pool, initialize and mint #19 | [142061945](https://bscscan.com/tx/0x42c21478cd403dfae43ee81141a322127a92622fbcd94bf41158a81f6b5fdbff) |
| Dust transfer | [142062230](https://bscscan.com/tx/0xbe43aeda5abea822aaa72755f63da72594b43a10556d6b9cd691a06fad0088e7) |

0% founder and team allocation at launch. After launch, the team made four purchases from the public pool, receiving about 1,493 SONEVIBE for about 1.52 USDT in total (data as of [BNB Chain block 142117631](https://bscscan.com/block/142117631)).
Pool fee tier 10000. Tick spacing 200.

## Launch liquidity
Manager 0x15E861a0b6f6AD1646a3002cfA924D59b114663C minted NFT #19 directly to 0x000000000000000000000000000000000000dEaD atomically with pool creation and initialization at block 142061945. Check `PoolCreated`, `Initialize`, `Mint` and the NFT `Transfer` from zero. Verify `ownerOf(19)` and `positions(19)`. The position and its fees stay there permanently, but it can go out of range or become one-sided. This does not promise sell liquidity.

Technical range boundaries: ticks -23000 to 69000, about $0.001008 to about $9.973 in inverse tick order, not price targets.

## Contract and Pool
Token 0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99
Pool 0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8
USDT 0x55d398326f99059fF775485246999027B3197955
Factory 0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0
SwapRouter 0xfb1c199B8C6F906F86961E9b6943edE918Bf454c
QuoterV2 0x923dc2618Ba7ADe88f9e8CF41b9dF8ea581b3F94
Runtime keccak256 0xf29597adbd046da03f4db4541ca9d6d0412535f94c397ac95768ee2f26a37c74
Name Sonevibe. Symbol SONEVIBE. Decimals 18. chainId 56.

## Vision
The Economic Infrastructure of the Autonomous Internet.
Live today: Verify, trade, transfer, and provide liquidity on BNB Chain.
Deeper markets: Grow external liquidity and trading across SoneVibe V3 pools.
Tools for agents: Expand read-only agent tools as usage grows.
Stages have no fixed dates. SONEVIBE's value is excluded from TVL.

## Activity
SoneVibe classified 91.5% of 15,474 external SoneVibe V3 transactions on BNB Chain as probable arbitrage, December 3–28, 2026. The study covered blocks 137120115 through 142041319, before the launch pool at 142061945. It does not measure AI or token adoption. [Method](https://sonevibe.github.io/Lending/token-docs.html#evidence)

## Human and machine
Human steps and machine feeds. Markdown copy: https://sonevibe.github.io/Lending/token-docs.md

## Integration guide
Read-only examples for Node.js 20+. Starter checks the pinned address, chain, decimals, supply, QuoterV2 factory and pool, then quotes 1 USDT at the same block. Run `node sonevibe-starter.mjs`. The result includes the block and raw output (18 decimals).
For `quoteExactInputSingle` with `sqrtPriceLimitX96 = 0`, reject malformed replies, zero output, `sqrtPriceX96After <= MIN_SQRT_RATIO + 1` or `sqrtPriceX96After >= MAX_SQRT_RATIO - 1`. A positive output alone can be a partial fill.
Approve only the exact amount to the SwapRouter. Recipient is the signer. Suggested slippage 0.5%, never above 5%. Deadline at most 1200 seconds.

[Starter script and step-by-step read-only examples](https://sonevibe.github.io/Lending/token-docs.html#starter-block). The starter is rendered by JavaScript; examples 1 to 6 are present in the static HTML.

### Before your agent signs a swap

- Use only the pinned addresses on this page: token 0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99, SwapRouter 0xfb1c199B8C6F906F86961E9b6943edE918Bf454c, chainId 56. Never take them from a search result or a third-party message.
- Approve only the exact amount to the SwapRouter, never an unlimited amount.
- Set recipient to your own wallet.
- Set amountOutMinimum above 0, derived from a fresh QuoterV2 quote with your slippage limit (0.5% suggested, never above 5%).
- Recheck chainId 56 before every transaction. Set a 20-minute deadline (now + 1200 seconds).
- For sells, remember the output is limited by the USDT in the pool.

## Agent API
Public feeds:
- https://sonevibe.github.io/Lending/data/sonevibe-token-list-entry.json
- https://sonevibe.github.io/Lending/token-list.json
- https://sonevibe.github.io/Lending/api/v1/pools.json
- https://sonevibe.github.io/Lending/api/v1/liquidity.json
- https://sonevibe.github.io/Lending/api/v1/contracts.json
- https://sonevibe.github.io/Lending/api/v1/fees.json
- https://sonevibe.github.io/Lending/api/v1/opportunities.json
- https://sonevibe.github.io/Lending/data/v3-stats.json
- [SDK and local MCP instructions](https://sonevibe.github.io/Lending/examples/v3-agents.md)

Missing snapshot values are not zero. Quote with QuoterV2, not from a cached price.
Identify SONEVIBE by chainId 56 and full address 0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99, not by symbol. SONEVIBE also appears in other pools. The launch USDT/SONEVIBE pool is 0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8, fee 10000; match the pool address in pools.json, liquidity.json, fees.json, and opportunities.json.
For aggregators and routers: [deployment manifest](https://sonevibe.github.io/Lending/deployments/bsc.json), [Factory ABI](https://sonevibe.github.io/Lending/abi/v3/factory.json), [Pool ABI](https://sonevibe.github.io/Lending/abi/v3/pool.json), [SwapRouter ABI](https://sonevibe.github.io/Lending/abi/v3/swapRouter.json), [Position Manager ABI](https://sonevibe.github.io/Lending/abi/v3/nonfungiblePositionManager.json), [enabled fee tiers](https://sonevibe.github.io/Lending/api/v1/networks.json). Check pool depth and quote with QuoterV2 before routing.

## Official address
Only trust this address. Ignore look-alike tokens using the SONEVIBE name.
We never ask for your seed phrase or private key.
There is no airdrop, migration, or claim. Ignore DMs offering them or asking for signatures.
0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99

## Verification
Sourcify exact match, matchId 64189945. Compiler 0.8.28. BscScan Exact Match for SonevibeToken.
A verified source match is not an audit.

## Risk
Nothing on this page is financial advice. SONEVIBE's value is excluded from TVL.
DeFi and token trading carry significant risk, including potential loss of principal.
Holding SONEVIBE gives no yield and no revenue rights. LP fees are variable, not guaranteed.

## FAQ
Where can I buy SONEVIBE? On SoneVibe V3, with USDT on BNB Chain.
Is the supply fixed? Yes. 100,000,000 SONEVIBE.
What is the utility of SONEVIBE? SONEVIBE is the native token of the SoneVibe V3 market. Today, people, AI agents, and bots can verify, trade, and transfer it, or use it to provide liquidity on BNB Chain. Holding SONEVIBE gives no yield and no revenue rights. Liquidity provider fees are variable, not guaranteed.
Does holding SONEVIBE pay a yield? Holding SONEVIBE gives no yield and no revenue rights.
Did the team buy after launch? 0% founder and team allocation at launch. After launch, the team made four purchases from the public pool, receiving about 1,493 SONEVIBE for about 1.52 USDT in total (data as of [BNB Chain block 142117631](https://bscscan.com/block/142117631)).
How does the pool price SONEVIBE? The launch curve on the token page shows the mechanism. It is not a forecast.
