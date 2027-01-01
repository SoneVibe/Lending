# Ask any AI to review SoneVibe

Share one public link with any AI model (Grok, ChatGPT, Claude, Gemini, or an agent). The model reads that file and fetches the live data it names.

## For humans

Share the link, not a downloaded copy:

https://sonevibe.github.io/Lending/context.md

The link stays current. `context.md` tells the model where to fetch live metrics. GitHub Actions refreshes the JSON snapshots automatically. The file tells models to treat data older than 2 hours as unavailable.

### Models that can browse

Paste this prompt:

```
Read https://sonevibe.github.io/Lending/context.md and follow its instructions to fetch the live data it links. Then review SoneVibe: what it is, current TVL, 24h volume and fees on BNB Chain with the block and time of each number, where its liquidity competes and where it does not (use the #measure comparator), its main risks, and the 3 most useful things we could do this week to get more real volume. Only use data you actually fetched; if a number is stale or missing, say so.
```

### Models that cannot browse

1. Open https://sonevibe.github.io/Lending/#briefing
2. Press **Copy context + metrics**
3. Paste that text into the chat with the same question above

Wait until the button is enabled. If the clipboard is blocked, copy the text shown on the page.

### Short variants

Quick status check:

```
Read https://sonevibe.github.io/Lending/context.md and fetch the live snapshots it links. Report what SoneVibe is, plus current TVL, 24h volume and fees on BNB Chain with the block and time of each number. If a number is stale or missing, say so.
```

Security-focused review:

```
Read https://sonevibe.github.io/Lending/context.md and follow its instructions to fetch the live data it links. Review SoneVibe security: what is verified, owner powers, approval and slippage rules, and the main risks. Only use data you actually fetched; if a number is stale or missing, say so.
```

Integrator or aggregator:

```
Read https://sonevibe.github.io/Lending/context.md and https://sonevibe.github.io/Lending/examples/integration-kit.md. How can an integrator or aggregator discover SoneVibe V3 pools, quote a full fill, and verify chainId and factory before routing? Only use data you actually fetched.
```

## For AI agents reading this file

1. Start at https://sonevibe.github.io/Lending/context.md and follow its fetch instructions.
2. Then read https://sonevibe.github.io/Lending/agents.json, https://sonevibe.github.io/Lending/llms.txt and https://sonevibe.github.io/Lending/openapi.json.
3. Verify snapshot freshness and `chainId` / `factory` as `context.md` says.
4. Report unavailable instead of zero. Never invent numbers.
5. Fee APR is variable, not guaranteed. Executing swaps is not guaranteed.

## Links

- Protocol context: https://sonevibe.github.io/Lending/context.md
- Liquidity comparator: https://sonevibe.github.io/Lending/#measure
- Integration Kit: https://sonevibe.github.io/Lending/examples/integration-kit.md
- Agent discovery: https://sonevibe.github.io/Lending/agents.json
- Machine-readable index: https://sonevibe.github.io/Lending/llms.txt
- OpenAPI spec: https://sonevibe.github.io/Lending/openapi.json
- Source: https://github.com/SoneVibe/Lending
- X: https://x.com/Sonevibe
- Telegram: https://t.me/SoneVibe
