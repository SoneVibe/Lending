# Security Policy

## Reporting a vulnerability
Report privately through GitHub: open the Security tab of this repository and click "Report a vulnerability".
Please do not open public issues, pull requests or posts about a vulnerability before it is fixed.

## Scope
The contracts listed in contracts/README.md (including the SoneVibe V3 contracts listed in README.md) and the site https://sonevibe.github.io/Lending/.

## How we review
Every change goes through an internal security review and source verification on Sourcify before release.

## Stay safe
SoneVibe never sends the first DM and never asks for private keys or seed phrases.

## SONEVIBE token (BNB Chain)

Official contract, BNB Chain (chainId 56): `0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99`
Official pool, SoneVibe DEX V3, SONEVIBE/USDT 1% fee tier: `0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8`
Only trust these addresses. Copy them from https://sonevibe.github.io/Lending/token.html or this file, never from a DM, a reply, an ad or your wallet history.

### What the contract can and cannot do
- Standard ERC-20 built on OpenZeppelin Contracts v5.6.1. Name `Sonevibe`, symbol `SONEVIBE`, 18 decimals.
- Fixed supply of 100,000,000 SONEVIBE, minted once at deployment.
- No owner and no admin role. Nobody can mint, burn other people's tokens, pause, blacklist, freeze, upgrade or change fees. There is no transfer tax.
- No `permit` function, so no off-chain signature can move your SONEVIBE.
- The launch liquidity position (SoneVibe V3 LP NFT #19) was sent to `0x000000000000000000000000000000000000dEaD`. It can never be withdrawn or have its fees collected by anyone.
- After launch the deployer wallet holds 0 SONEVIBE.

### Verify it yourself
- Source code: Sourcify exact match (creation and runtime), https://sourcify.dev/server/repository/contracts/full_match/56/0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99/metadata.json
- BscScan: https://bscscan.com/token/0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99
- Compiler: solc 0.8.28, optimizer 200 runs, EVM version `paris`.
- On-chain checks anyone can run: `totalSupply()` returns `100000000000000000000000000`, and NPM `0x15E861a0b6f6AD1646a3002cfA924D59b114663C` `ownerOf(19)` returns the dEaD address.

### Scams to watch for
- Fake copies: anyone can deploy a token named SONEVIBE. Check the full contract address, not the name, symbol or logo.
- Address poisoning: scammers send tiny or zero-value transfers from addresses that look like ours (same first and last characters). Never copy an address from your transaction history.
- SoneVibe has no presale, no airdrop claim site and no "migration" or "unlock" page. Anyone asking you to connect your wallet for one is a scammer.
- SoneVibe never sends the first DM and never asks for private keys or seed phrases.
- Read every wallet prompt. Buying SONEVIBE needs only a normal token approval and a swap on BNB Chain, never a signature for "delegation", "upgrade" or "permit" on an unknown site.

### Risk notice
Holding a token does not depend on the token code alone. Your wallet, its keys and the chain itself are separate risks. Trading carries risk, including loss of principal. Any liquidity or protocol yield is variable, not guaranteed. Nothing here is financial advice.
