// Offline checks for V3 wallet session rechecks after EIP-1193 disconnect / accountsChanged.
import test from "node:test";
import assert from "node:assert/strict";
import {
  decideWalletSession,
  firstAccount,
  recheckWalletSession
} from "../../../docs/js/v3/wallet-session.js";

const USER = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const ETH = { id: "injected" };

function sessionFixture(overrides = {}) {
  const calls = { refresh: 0, reload: 0, clear: 0, delays: 0, requests: 0 };
  const state = {
    current: true,
    busy: false,
    accountsQueue: [],
    ...overrides.state
  };
  const session = {
    eth: ETH,
    user: USER,
    retryDelayMs: 0,
    requestAccounts: async () => {
      calls.requests += 1;
      const next = state.accountsQueue.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    delay: async () => {
      calls.delays += 1;
      if (typeof state.onDelay === "function") state.onDelay();
    },
    isCurrent: () => state.current,
    isBusy: () => state.busy,
    refresh: async () => {
      calls.refresh += 1;
    },
    reload: () => {
      calls.reload += 1;
    },
    clear: () => {
      calls.clear += 1;
      state.current = false;
    },
    ...overrides.session
  };
  return { session, state, calls };
}

test("decideWalletSession keeps the same account and reloads on a switch", () => {
  assert.equal(decideWalletSession(USER, [USER]), "keep");
  assert.equal(decideWalletSession(USER, ["0x1111111111111111111111111111111111111111".toUpperCase().replace("0X", "0x")]), "keep");
  assert.equal(decideWalletSession(USER, [OTHER]), "reload");
  assert.equal(decideWalletSession(USER, []), "clear");
  assert.equal(firstAccount(["not-an-address"]), "");
});

test("transient disconnect stays connected when eth_accounts still returns the same address", async () => {
  const { session, calls } = sessionFixture({
    state: { accountsQueue: [[USER]] }
  });
  const result = await recheckWalletSession(session);
  assert.equal(result, "keep");
  assert.equal(calls.refresh, 1);
  assert.equal(calls.clear, 0);
  assert.equal(calls.reload, 0);
  assert.equal(calls.requests, 1);
  assert.equal(calls.delays, 0);
});

test("transient empty accountsChanged recovers on retry and stays connected", async () => {
  const { session, calls } = sessionFixture({
    state: { accountsQueue: [[], [USER]] }
  });
  const result = await recheckWalletSession(session, []);
  assert.equal(result, "keep");
  assert.equal(calls.refresh, 1);
  assert.equal(calls.clear, 0);
  assert.equal(calls.reload, 0);
  assert.equal(calls.requests, 2);
  assert.equal(calls.delays, 1);
});

test("thrown eth_accounts that recovers on retry stays connected", async () => {
  const { session, calls } = sessionFixture({
    state: { accountsQueue: [new Error("provider disconnected"), [USER]] }
  });
  const result = await recheckWalletSession(session);
  assert.equal(result, "keep");
  assert.equal(calls.refresh, 1);
  assert.equal(calls.clear, 0);
  assert.equal(calls.requests, 2);
});

test("genuine disconnect clears the wallet after eth_accounts stays empty", async () => {
  const { session, calls } = sessionFixture({
    state: { accountsQueue: [[], []] }
  });
  const result = await recheckWalletSession(session);
  assert.equal(result, "clear");
  assert.equal(calls.clear, 1);
  assert.equal(calls.refresh, 0);
  assert.equal(calls.reload, 0);
  assert.equal(calls.requests, 2);
  assert.equal(calls.delays, 1);
});

test("account switch reloads so previous account state cannot be reused", async () => {
  const { session, calls } = sessionFixture({
    state: { accountsQueue: [[OTHER]] }
  });
  const result = await recheckWalletSession(session, [OTHER]);
  assert.equal(result, "reload");
  assert.equal(calls.reload, 1);
  assert.equal(calls.refresh, 0);
  assert.equal(calls.clear, 0);
});

test("manual disconnect during retry does not resurrect the cleared session", async () => {
  const fixture = sessionFixture({
    state: { accountsQueue: [[], [USER]] }
  });
  fixture.state.onDelay = () => {
    fixture.state.current = false;
  };
  const result = await recheckWalletSession(fixture.session, []);
  assert.equal(result, "stale");
  assert.equal(fixture.calls.refresh, 0);
  assert.equal(fixture.calls.clear, 0);
  assert.equal(fixture.calls.reload, 0);
  assert.equal(fixture.calls.requests, 1);
});

test("thrown eth_accounts while a transaction is busy does not clear after retry", async () => {
  const { session, calls } = sessionFixture({
    state: {
      busy: true,
      accountsQueue: [new Error("rpc drop"), new Error("rpc drop")]
    }
  });
  const result = await recheckWalletSession(session);
  assert.equal(result, "busy");
  assert.equal(calls.clear, 0);
  assert.equal(calls.refresh, 0);
});
