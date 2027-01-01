# SoneVibe DEX V3

SoneVibe is a decentralized exchange for concentrated-liquidity swaps and NFT liquidity positions. Each network has an independent V3 factory, router, position manager, QuoterV2 and liquidity. BNB Chain is the primary deployment. Legacy V2 has different contracts and fees: exclude it from V3 totals and routes. SoneVibe Portal is separate from a swap.

**SONEVIBE** is the project's token on BNB Chain, not the exchange, its TVL or the network's gas currency. Contract: `0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99`. Holding it confers no yield or revenue rights. Verify at https://sonevibe.github.io/Lending/token.html and https://sonevibe.github.io/Lending/token-docs.html.

## Executive summary

SoneVibe DEX V3 is concentrated-liquidity infrastructure for traders, liquidity providers and autonomous agents. The vision is to put capital to work on markets anyone can inspect: quotes, depth and NFT positions read from the chain, on a non-custodial exchange.

Each network runs its own V3 factory, router, position manager, QuoterV2 and liquidity. BNB Chain is the primary deployment, with independent V3 markets on Ethereum, Base, Soneium, Astar and Polkadot Hub. Legacy V2 stays a separate venue, outside V3 totals and routes.

The differentiator is verifiable public data. Live metrics are published as snapshots and fetched at reading time; missing or stale figures are unavailable, not zero. Anyone can measure BNB DAI/USDT quotes, verify contracts and fee tiers, and integrate from the public feeds, SDK and local read-only MCP. The source is open.

In-range liquidity providers receive the LP share of swap fees. Fee APR is variable, not guaranteed. Holding SONEVIBE confers no yield or revenue rights. Current figures are in the snapshots below.

## Current figures — fetch at reading time

Use the following public V3 snapshots (no JavaScript or key). For a non-browsing chat, paste **Copy context + metrics** from https://sonevibe.github.io/Lending/#briefing.

- BNB Chain (56, gas BNB): https://sonevibe.github.io/Lending/data/v3-stats.json
- Ethereum (1, ETH): https://sonevibe.github.io/Lending/data/v3-stats-ethereum.json
- Base (8453, ETH): https://sonevibe.github.io/Lending/data/v3-stats-base.json
- Soneium (1868, ETH): https://sonevibe.github.io/Lending/data/v3-stats-soneium.json
- Astar (592, ASTR): https://sonevibe.github.io/Lending/data/v3-stats-astar.json
- Polkadot Hub (420420419, DOT): https://sonevibe.github.io/Lending/data/v3-stats-polkadot-hub.json

Match `schemaVersion: 1`, `chainId` and `factory` to the network's manifest in `v3Deployments` at https://sonevibe.github.io/Lending/agents.json. Report each `window.toBlock`, `updatedAt` (Unix seconds, UTC) and freshness. Require `window.toTimestamp == updatedAt`, `discovery.scannedToBlock == window.toBlock` and `updatedAt <= now < updatedAt + 7200`. Missing, future, stale, empty or mismatched snapshots are unavailable, not zero.

Read `totals.tvlUsd`, `volume24hUsd`, `fees24hUsd`, `lpFees24hUsd` and `swaps24h`. Estimate the 24h protocol share only when both fee fields are numeric and consistent: total minus LP. These are rounded estimates using snapshot protocol settings, **not collected revenue or profit**. Volume and fees can exclude unpriced trades. TVL includes out-of-range capital; BNB excludes SONEVIBE. Keep nulls unknown. For cross-chain sums count each fresh network once per available metric and state coverage. Never sum APRs. Compare `volume7dUsd` and `daily7d` for trends; bots and experiments can generate activity.

## Verify and integrate

- App, markets, Radar and positions: https://sonevibe.github.io/Lending/ · https://sonevibe.github.io/Lending/analytics.html · https://sonevibe.github.io/Lending/docs.html
- Don't trust our liquidity. Measure it. Compare three-block medians of direct BNB DAI/USDT quotes at https://sonevibe.github.io/Lending/#measure. Gross after pool fees, gas excluded. This is a snapshot and does not guarantee execution. Not every model can run the live comparator even with web browsing, because it needs JavaScript execution and RPC calls; such models should use the published JSON metrics or the **Copy context + metrics** button at https://sonevibe.github.io/Lending/#briefing instead.
- Integration Kit: https://sonevibe.github.io/Lending/examples/integration-kit.md · SDK and local read-only MCP: https://sonevibe.github.io/Lending/examples/v3-agents.md · https://sonevibe.github.io/Lending/openapi.json
- Network tiers: https://sonevibe.github.io/Lending/api/v1/networks.json · contracts and ABIs: https://sonevibe.github.io/Lending/api/v1/contracts.json · pool, liquidity, fee and opportunity feeds: https://sonevibe.github.io/Lending/llms.txt
- Source: https://github.com/SoneVibe/Lending · BNB deployment and runtime verification: https://github.com/SoneVibe/Lending/blob/main/contracts/v3/DEPLOYMENTS.md · https://x.com/Sonevibe · https://t.me/SoneVibe

Fees are millionths of input: BNB DAI/USDT tiers 10 (0.001%) and 50 (0.005%) both have tick spacing 1. Use factory events and `getPool` for new pools; indexed data can lag. Verify chain, contracts, token addresses, spacing and full-fill quotes at a recent block. A pool can exist without usable liquidity. Check the intended chain before every transaction, exact approvals only, positive slippage minimum and 20-minute deadline.

The factory owner can enable tiers and manage protocol fees. A bytecode match is not an audit. Thin liquidity, manipulated prices, depegs, divergence loss, out-of-range positions and gas can erase returns. Fee APR is variable, not guaranteed.
