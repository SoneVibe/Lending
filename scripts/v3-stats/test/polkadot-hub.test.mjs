import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Interface, getAddress } from "ethers";
import {
  POLKADOT_HUB_FEES,
  ZERO_ADDRESS,
  WDOT_MINT_BURN_NOTE,
  REVIVE_DISCOVERY_NOTE,
  discoveryCalls,
  accountWdotMintBurn,
  accountWdotMintBurnLogs,
  discardWdotMintBurn,
  loadPolkadotHubManifest,
} from "../polkadot-hub.mjs";

const WDOT = "0xaf905e66038EcE89e03D843B35a11D262053B630";
const USER = "0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE";
const TX = "0x" + "ab".repeat(32);
const wdotIface = new Interface([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Deposit(address indexed dst, uint256 wad)",
  "event Withdrawal(address indexed src, uint256 wad)",
]);

function encoded(name, args, tx = TX) {
  return { transactionHash: tx, ...wdotIface.encodeEventLog(wdotIface.getEvent(name), args) };
}

test("Polkadot Hub manifest matches the Base, Soneium, and Astar schema", () => {
  const read = (name) => JSON.parse(fs.readFileSync(new URL("../../../docs/deployments/" + name, import.meta.url), "utf8"));
  const hub = read("polkadot-hub.json");
  const keys = (value) => Object.keys(value).sort();
  assert.deepEqual(keys(hub), keys(read("base.json")));
  assert.deepEqual(keys(hub), keys(read("soneium.json")));
  assert.deepEqual(keys(hub), keys(read("astar.json")));
  assert.deepEqual(keys(hub.contracts), keys(read("astar.json").contracts));
  assert.equal(hub.chainId, 420420419);
  assert.equal(hub.deployBlock, 24275693);
  assert.equal(hub.contracts.WETH9, WDOT);
  assert.equal(hub.nativeCurrencyLabel, "DOT");
  assert.equal(hub.tokens.map((token) => token.symbol).join(","), "WDOT,USDt,USDC");
  assert.match(hub.note, /Transfer from 0x0 to the user alongside Deposit/);
  assert.match(hub.note, /Revive\.call emits no eth_getLogs/);
});

test("state discovery queries each configured pair at 500, 3000, and 10000", () => {
  const manifest = loadPolkadotHubManifest();
  const tokens = [
    ...manifest.tokens.map((token) => token.address),
    "0x000007c000000000000000000000000001200000",
    "0x0000053900000000000000000000000001200000",
    WDOT,
  ];
  const calls = discoveryCalls(tokens, POLKADOT_HUB_FEES);
  assert.equal(calls.length, 9);
  const pairs = new Set(calls.map((call) => getAddress(call.tokenA) + "/" + getAddress(call.tokenB)));
  assert.equal(pairs.size, 3);
  assert.deepEqual([...new Set(calls.map((call) => call.fee))], [500, 3000, 10000]);
  assert.equal(discoveryCalls([WDOT, WDOT, ZERO_ADDRESS], POLKADOT_HUB_FEES).length, 0);
});

test("WDOT Deposit and Withdrawal are not counted on top of the zero-address Transfer", () => {
  const same = accountWdotMintBurnLogs([
    encoded("Transfer", [ZERO_ADDRESS, USER, 100n]),
    encoded("Deposit", [USER, 100n]),
    encoded("Transfer", [USER, ZERO_ADDRESS, 40n]),
    encoded("Withdrawal", [USER, 40n]),
  ]);
  assert.equal(same.mints, 100n);
  assert.equal(same.burns, 40n);
  assert.equal(same.droppedDuplicates, 2);
  assert.equal(discardWdotMintBurn(same), null);

  const depositOnly = accountWdotMintBurn([
    { tx: TX, kind: "deposit", who: USER, amount: 100n },
  ]);
  assert.equal(depositOnly.mints, 100n);
  assert.equal(depositOnly.droppedDuplicates, 0);

  const different = accountWdotMintBurn([
    { tx: TX, kind: "transfer", from: ZERO_ADDRESS, to: USER, amount: 100n },
    { tx: TX, kind: "deposit", who: USER, amount: 7n },
  ]);
  assert.equal(different.mints, 107n);
  assert.equal(different.droppedDuplicates, 0);

  const extraDeposit = accountWdotMintBurn([
    { tx: TX, kind: "transfer", from: ZERO_ADDRESS, to: USER, amount: 100n },
    { tx: TX, kind: "deposit", who: USER, amount: 100n },
    { tx: TX, kind: "deposit", who: USER, amount: 100n },
  ]);
  assert.equal(extraDeposit.mints, 200n);
  assert.equal(extraDeposit.droppedDuplicates, 1);

  const ordinary = accountWdotMintBurn([
    { tx: TX, kind: "transfer", from: USER, to: "0x0000000000000000000000000000000000000001", amount: 5n },
  ]);
  assert.equal(ordinary.mints, 0n);
  assert.equal(ordinary.burns, 0n);

  assert.match(WDOT_MINT_BURN_NOTE, /not added to TVL or volume/);
  assert.match(REVIVE_DISCOVERY_NOTE, /balanceOf, slot0, and liquidity/);
});
