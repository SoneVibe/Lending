// Polkadot Hub pool discovery and WDOT mint/burn accounting.
//
// Substrate Revive.call emits no eth_getLogs. PoolCreated scanning still runs,
// and factory.getPool is also called for every configured token pair at fee
// tiers 500, 3000, and 10000, plus any pool listed in
// docs/deployments/polkadot-hub.json. TVL, liquidity, and price stay on
// balanceOf, slot0, and liquidity. They are not reconstructed from events.
//
// WDOT emits Transfer(0x0 -> user) alongside Deposit, and Transfer(user -> 0x0)
// alongside Withdrawal. Those two logs are one mint or one burn. Counting both
// would double-count. accountWdotMintBurn keeps the zero-address Transfer and
// drops the matching Deposit or Withdrawal. discardWdotMintBurn throws that
// total away so it cannot be added to a pool balance or to volume.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Interface, getAddress, id as topicId } from "ethers";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MANIFEST_PATH = resolve(HERE, "../../docs/deployments/polkadot-hub.json");
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const POLKADOT_HUB_FEES = [500, 3000, 10000];

export const REVIVE_DISCOVERY_NOTE = "Substrate Revive.call emits no eth_getLogs. Polkadot Hub discovery calls factory.getPool for every configured token pair at fee tiers 500, 3000, and 10000, and includes pools listed in docs/deployments/polkadot-hub.json. TVL, liquidity, and price are read from balanceOf, slot0, and liquidity.";
export const WDOT_MINT_BURN_NOTE = "WDOT emits Transfer from 0x0 to the user alongside Deposit, and Transfer from the user to 0x0 alongside Withdrawal. Each mint or burn is counted once: the zero-address Transfer is kept and the matching Deposit or Withdrawal is dropped. Those events are not added to TVL or volume. TVL reads balanceOf.";

export const TOPIC_TRANSFER = topicId("Transfer(address,address,uint256)");
export const TOPIC_DEPOSIT = topicId("Deposit(address,uint256)");
export const TOPIC_WITHDRAWAL = topicId("Withdrawal(address,uint256)");

const wdotIface = new Interface([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Deposit(address indexed dst, uint256 wad)",
  "event Withdrawal(address indexed src, uint256 wad)"
]);

const lc = (value) => String(value).toLowerCase();

export function loadPolkadotHubManifest() {
  return JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
}

export function discoveryCalls(tokens, fees = POLKADOT_HUB_FEES) {
  const unique = [];
  const seen = new Set();
  for (const token of tokens) {
    if (!token) continue;
    const addr = getAddress(token);
    if (lc(addr) === lc(ZERO_ADDRESS)) continue;
    const key = lc(addr);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(addr);
  }
  unique.sort((a, b) => (lc(a) < lc(b) ? -1 : 1));
  const feeList = [...new Set(fees)].sort((a, b) => a - b);
  const calls = [];
  for (let i = 0; i < unique.length; i++) {
    for (let j = i + 1; j < unique.length; j++) {
      for (const fee of feeList) calls.push({ tokenA: unique[i], tokenB: unique[j], fee });
    }
  }
  return calls;
}

function consume(transfers, companions, transferWho, companionWho, add) {
  const open = transfers.map((ev) => ({ who: lc(transferWho(ev)), amount: ev.amount, used: false }));
  let dropped = 0;
  for (const ev of transfers) add(ev.amount);
  for (const ev of companions) {
    const who = lc(companionWho(ev));
    const idx = open.findIndex((row) => !row.used && row.who === who && row.amount === ev.amount);
    if (idx >= 0) {
      open[idx].used = true;
      dropped++;
    } else add(ev.amount);
  }
  return dropped;
}

// events: { tx, kind: "transfer"|"deposit"|"withdrawal", from?, to?, who?, amount }
export function accountWdotMintBurn(events) {
  const byTx = new Map();
  for (const ev of events) {
    const list = byTx.get(ev.tx) || [];
    list.push(ev);
    byTx.set(ev.tx, list);
  }
  let mints = 0n;
  let burns = 0n;
  let droppedDuplicates = 0;
  for (const rows of byTx.values()) {
    const mintTransfers = [];
    const burnTransfers = [];
    const deposits = [];
    const withdrawals = [];
    for (const ev of rows) {
      if (ev.kind === "transfer") {
        const fromZero = lc(ev.from) === lc(ZERO_ADDRESS);
        const toZero = lc(ev.to) === lc(ZERO_ADDRESS);
        if (fromZero && !toZero) mintTransfers.push(ev);
        else if (toZero && !fromZero) burnTransfers.push(ev);
      } else if (ev.kind === "deposit") deposits.push(ev);
      else if (ev.kind === "withdrawal") withdrawals.push(ev);
    }
    droppedDuplicates += consume(mintTransfers, deposits, (ev) => ev.to, (ev) => ev.who, (amount) => { mints += amount; });
    droppedDuplicates += consume(burnTransfers, withdrawals, (ev) => ev.from, (ev) => ev.who, (amount) => { burns += amount; });
  }
  return { mints, burns, droppedDuplicates };
}

export function accountWdotMintBurnLogs(logs) {
  const events = [];
  for (const log of logs) {
    if (!log || log.removed === true) continue;
    const parsed = wdotIface.parseLog(log);
    const tx = String(log.transactionHash).toLowerCase();
    if (parsed.name === "Transfer") {
      events.push({
        tx, kind: "transfer",
        from: getAddress(parsed.args.from),
        to: getAddress(parsed.args.to),
        amount: BigInt(parsed.args.value)
      });
    } else if (parsed.name === "Deposit") {
      events.push({ tx, kind: "deposit", who: getAddress(parsed.args.dst), amount: BigInt(parsed.args.wad) });
    } else if (parsed.name === "Withdrawal") {
      events.push({ tx, kind: "withdrawal", who: getAddress(parsed.args.src), amount: BigInt(parsed.args.wad) });
    }
  }
  return accountWdotMintBurn(events);
}

// The mint/burn total is not a balance delta. Returning null is what keeps it
// out of TVL and volume.
export function discardWdotMintBurn(accounted) {
  if (!accounted || typeof accounted.mints !== "bigint" || typeof accounted.burns !== "bigint") {
    throw new Error("WDOT mint/burn accounting failed");
  }
  if (!Number.isInteger(accounted.droppedDuplicates) || accounted.droppedDuplicates < 0) {
    throw new Error("WDOT mint/burn accounting failed");
  }
  if (accounted.mints < 0n || accounted.burns < 0n) throw new Error("WDOT mint/burn accounting failed");
  return null;
}
