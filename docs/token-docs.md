# SONEVIBE docs

Explore the infrastructure of the machine economy.

Machine-readable copy of the SONEVIBE docs. HTML: https://sonevibe.github.io/Lending/token-docs.html
Token page: https://sonevibe.github.io/Lending/token.html

## Quickstart
1. Buy SONEVIBE with USDT on SoneVibe DEX V3.
2. [Quote](https://sonevibe.github.io/Lending/token.html#curve) a buy or a sell on the launch curve, or [use QuoterV2](https://sonevibe.github.io/Lending/token-docs.html#quote).
3. Provide liquidity to the SONEVIBE/USDT pool.

## How to Buy
How to Buy SONEVIBE with USDT on SoneVibe DEX V3.
Official swap: https://sonevibe.github.io/Lending/v3.html?tab=swap&in=USDT&out=0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99
Approve only the exact USDT amount. Keep 0.5% slippage. chainId 56.
If your funds are on another network, [bridge to USDT on BNB Chain](https://sonevibe.github.io/Lending/bridge.html). If you hold another token on BNB Chain, [swap it to USDT on SoneVibe V3](https://sonevibe.github.io/Lending/v3.html?tab=swap&out=USDT); SoneVibe V3 is used when a route exists, and External Aggregator (KyberSwap) is available as a fallback or by choice. Review the route and any interface fee before signing, then return to buy SONEVIBE.

## Provide liquidity
Provide liquidity to SONEVIBE / USDT. Each swap pays the 1% pool fee. In-range LPs receive the LP share of that fee. At BNB Chain block 142257026, slot0().feeProtocol was 68 (4 on each token): the trader still pays 1%, 75% of that fee goes to in-range LPs, and 25% goes to the protocol. Fees are variable, not guaranteed.
The Earn simulation on the token page is a hypothetical USDT-only bid below the current price. The bottom value is not a sale quote.
New position: https://sonevibe.github.io/Lending/v3.html?tab=new&in=USDT&out=0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99&fee=10000
[Simulate a bid on the token page](https://sonevibe.github.io/Lending/token.html#earn) · [Bring USDT from another network](https://sonevibe.github.io/Lending/bridge.html)

## Add to Wallet
Add SONEVIBE to Your Wallet. Symbol SONEVIBE, 18 decimals.
Contract: 0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99

## How to Sell
How to Sell SONEVIBE against the USDT currently in the pool. Price and liquidity are variable, not guaranteed.

## Concepts
The launch curve on the token page shows how the pool prices SONEVIBE. A mechanism, not a forecast.
Launch range: about $0.001008 to about $9.973 USDT per SONEVIBE, from LP NFT #19 ticks 69000 to -23000.
Each swap pays the 1% pool fee. TVL counts USDT in the pool. SONEVIBE in the pool is our own token, not in TVL.

## Fixed or can change
Fixed: 100,000,000 supply, no mint, no owner, pause, blacklist, or token tax. Launch position #19 is held at 0x000000000000000000000000000000000000dEaD.
Can change: price and USDT in the pool, other providers' liquidity, the factory owner protocol fee, this website and its data feeds. At BNB Chain block 142257026 the SONEVIBE/USDT pool protocol fee was 1/4 on each token.

## Tokenomics
100,000,000 SONEVIBE, fixed. 100% fair launch to the public SONEVIBE/USDT pool, apart from 4 wei at the dEaD address.
0% founder and team allocation at launch. After launch, the team made four purchases from the public pool, receiving about 1,493 SONEVIBE for about 1.52 USDT in total (data as of [BNB Chain block 142117631](https://bscscan.com/block/142117631)).
Pool fee tier 10000. Tick spacing 200.

## Launch liquidity
Launch liquidity position #19. Manager 0x15E861a0b6f6AD1646a3002cfA924D59b114663C. Owner 0x000000000000000000000000000000000000dEaD. Position #19 stays in the pool, and anyone can trade against it. Fees it earns stay with that position permanently. At BNB Chain block 142257026 a 1/4 protocol fee was enabled on the SONEVIBE/USDT pool. That setting does not change who holds position #19.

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
Long-term milestone: Growing the SoneVibe market past $1B in TVL.
Stages have no fixed dates. SONEVIBE's value is excluded from TVL.

## Activity
A market machines already use. 91.5% of 15,474 external SoneVibe V3 transactions, December 3 to December 28, 2026, classified as probable arbitrage. Activity across all SoneVibe V3 pools on BNB Chain. These figures are not a measurement of the SONEVIBE pool.

## Human and machine
Human steps and machine feeds. Markdown copy: https://sonevibe.github.io/Lending/token-docs.md

## Integration guide
Read-only examples. Starter checks the pinned address, supply, and pool, then quotes 1 USDT with QuoterV2.
Reject amountOut 0 and quotes whose after-price hits the global sqrt price limit.
Approve only the exact amount to the SwapRouter. Recipient is the signer. Suggested slippage 0.5%, never above 5%. Deadline at most 1200 seconds.

[Starter script and step-by-step read-only examples](https://sonevibe.github.io/Lending/token-docs.html#starter-block). The starter is rendered by JavaScript; examples 1 to 6 are present in the static HTML.

### Before your agent signs a swap

- Use only the pinned addresses on this page: token 0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99, SwapRouter 0xfb1c199B8C6F906F86961E9b6943edE918Bf454c, chainId 56. Never take them from a search result or a third-party message.
- Approve only the exact amount to the SwapRouter, never an unlimited amount.
- Set recipient to your own wallet.
- Set amountOutMinimum above 0, derived from a fresh QuoterV2 quote with your slippage limit (0.5% suggested, never above 5%).
- Set a short deadline, for example now + 1200 seconds.
- For sells, remember the output is limited by the USDT in the pool.

## Agent API
Public feeds:
- https://sonevibe.github.io/Lending/data/sonevibe-token-list-entry.json
- https://sonevibe.github.io/Lending/token-list.json
- https://sonevibe.github.io/Lending/api/v1/pools.json
- https://sonevibe.github.io/Lending/api/v1/liquidity.json
- https://sonevibe.github.io/Lending/api/v1/contracts.json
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
Holding SONEVIBE gives no yield and no revenue rights. Any liquidity or protocol yield is variable, not guaranteed.

## FAQ
Where can I buy SONEVIBE? On SoneVibe V3, with USDT on BNB Chain.
Is the supply fixed? Yes. 100,000,000 SONEVIBE.
What is the utility of SONEVIBE? SONEVIBE is the native token of the SoneVibe V3 market. Today, people, AI agents, and bots can verify, trade, and transfer it, or use it to provide liquidity on BNB Chain. Holding SONEVIBE gives no yield and no revenue rights. Liquidity provider fees are variable, not guaranteed.
Does holding SONEVIBE pay a yield? Holding SONEVIBE gives no yield and no revenue rights.
Did the team buy after launch? 0% founder and team allocation at launch. After launch, the team made four purchases from the public pool, receiving about 1,493 SONEVIBE for about 1.52 USDT in total (data as of [BNB Chain block 142117631](https://bscscan.com/block/142117631)).
How does the pool price SONEVIBE? The launch curve on the token page shows the mechanism. It is not a forecast.
