/* SoneVibe DEX V3: keep an injected wallet session across transient EIP-1193 drops.
   Pure helpers plus a recheck runner with injected I/O.
   Tests: scripts/v3-parity/test/wallet-session.test.mjs. */

export const WALLET_RECHECK_DELAY_MS = 400;
export const WALLET_RECHECK_ATTEMPTS = 2;

export function normalizeAddress(value) {
  if (typeof value !== "string") return "";
  const hex = value.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(hex) ? hex.toLowerCase() : "";
}

export function firstAccount(accounts) {
  if (!Array.isArray(accounts) || !accounts.length) return "";
  return normalizeAddress(accounts[0]);
}

// keep: same authorized account. reload: a different account. clear: none left.
export function decideWalletSession(user, accounts) {
  const current = normalizeAddress(user);
  const next = firstAccount(accounts);
  if (current && next && next === current) return "keep";
  if (current && next && next !== current) return "reload";
  return "clear";
}

function defaultDelay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Recheck eth_accounts after disconnect or accountsChanged. hintedAccounts is the
// accountsChanged payload when the wallet already sent one.
// session: eth, user, requestAccounts(eth), isCurrent(), isBusy(), refresh(), reload(), clear(),
// optional delay(ms), retryDelayMs, attempts.
export async function recheckWalletSession(session, hintedAccounts) {
  const eth = session.eth;
  const user = session.user;
  if (!eth || !user) return "noop";
  if (!session.isCurrent()) return "stale";

  const attempts = session.attempts || WALLET_RECHECK_ATTEMPTS;
  const retryDelayMs = session.retryDelayMs == null ? WALLET_RECHECK_DELAY_MS : session.retryDelayMs;
  const delay = session.delay || defaultDelay;
  let accounts = Array.isArray(hintedAccounts) && firstAccount(hintedAccounts) ? hintedAccounts : null;
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (!session.isCurrent()) return "stale";

    if (!accounts) {
      try {
        accounts = await session.requestAccounts(eth);
        lastError = null;
      } catch (error) {
        lastError = error;
        accounts = [];
      }
    }

    if (!session.isCurrent()) return "stale";

    const decision = decideWalletSession(user, accounts);
    if (decision === "keep") {
      await session.refresh();
      return session.isCurrent() ? "keep" : "stale";
    }
    if (decision === "reload") {
      session.reload();
      return "reload";
    }

    if (attempt < attempts) {
      await delay(retryDelayMs);
      accounts = null;
    }
  }

  if (!session.isCurrent()) return "stale";
  // A thrown eth_accounts during an in-flight transaction is not a confirmed logout.
  if (lastError && session.isBusy && session.isBusy()) return "busy";
  session.clear();
  return "clear";
}
