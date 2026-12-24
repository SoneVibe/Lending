// Accounting stays in raw token units until valuation. Null means unknown, never zero.
const zeroAddress = /^0x0{40}$/i;
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];

export function positionId(text) {
  return /^[1-9]\d{0,77}$/.test(text) && BigInt(text) < 1n << 256n ? BigInt(text) : null;
}

// A recent activity window is not a cost basis. Require the mint, uninterrupted
// ownership and a reconciliation with positions() at the end of the window.
export function ledger(events, owner, liquidity) {
  let balance = 0n;
  let invested = [0n, 0n], paid = [0n, 0n], removed = [0n, 0n];
  const deposits = [];
  const transfers = events.filter(e => e.name === "Transfer");
  if (transfers.some(e => !zeroAddress.test(e.args.from) || e.args.to.toLowerCase() !== owner.toLowerCase())) return { reason: "Ownership changed" };
  if (transfers.length !== 1 || transfers[0].args.to.toLowerCase() !== owner.toLowerCase() || events[0] !== transfers[0]) {
    return { reason: "Mint not verified in the search window" };
  }
  for (const e of events) {
    const { amount0, amount1, liquidity: delta } = e.args;
    if (e.name === "IncreaseLiquidity") {
      balance += delta;
      invested = add(invested, [amount0, amount1]);
      deposits.push(e);
    } else if (e.name === "DecreaseLiquidity") {
      balance -= delta;
      removed = add(removed, [amount0, amount1]);
    } else if (e.name === "Collect") {
      paid = add(paid, [amount0, amount1]);
    }
    if (balance < 0n) return { reason: "Incomplete liquidity history" };
  }
  if (!deposits.length || deposits[0].transactionHash !== events[0].transactionHash || balance !== liquidity) {
    return { reason: "Incomplete liquidity history" };
  }
  // If some withdrawn principal is still owed, collections cannot uniquely
  // be split into fees and principal. Keep the combined cash flows instead.
  const collected = paid.map((amount, i) => amount - removed[i]);
  return { invested, paid, deposits, removed, collected };
}

export function splitFees(book, stored, claimable) {
  const clean = book.removed && book.removed.every((n, i) => n === 0n || stored[i] === 0n);
  const collected = clean && book.collected.every(n => n >= 0n) ? book.collected : null;
  const unclaimed = collected || stored.every(n => n === 0n) ? claimable : null;
  return { collected, unclaimed };
}

// Walk backwards to the start of the current continuous stint. A range's
// secondsInside counter may reset when either boundary is de-initialized.
export function rangeStart(events, liquidity, firstBlock) {
  if (liquidity === 0n) return null;
  for (let i = events.length - 1; i >= 0; --i) {
    const e = events[i];
    if (e.name === "Transfer") return null;
    if (e.name === "DecreaseLiquidity") liquidity += e.args.liquidity;
    if (e.name === "IncreaseLiquidity") liquidity -= e.args.liquidity;
    if (liquidity < 0n) return null;
    if (liquidity === 0n) return e.blockNumber;
  }
  return firstBlock - 1;
}

export function rangeShare(start, end, elapsed) {
  const seconds = Number(BigInt.asUintN(32, end - start));
  return elapsed > 0 && seconds <= elapsed ? 100 * seconds / elapsed : null;
}

export function gasPaid(receipts, owner) {
  let total = 0n;
  if (!receipts.length) return null;
  for (const r of receipts) {
    if (!r || r.from?.toLowerCase() !== owner.toLowerCase() || !r.gasUsed || !r.effectiveGasPrice) return null;
    total += BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice) + BigInt(r.l1Fee ?? 0);
  }
  return total;
}

export function returns(current, paid, basis, gas, held) {
  const total = [current, paid, gas].every(Number.isFinite) ? current + paid - gas : null;
  const net = total !== null && Number.isFinite(basis) && basis > 0 ? total - basis : null;
  const vsHold = total !== null && Number.isFinite(held) && held > 0 ? total - held : null;
  return { net, percent: net === null ? null : 100 * net / basis, vsHold };
}
