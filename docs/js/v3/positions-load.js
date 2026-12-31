/* Bounded, isolated position reads. Pure helpers: no DOM, no ethers, no network.
   Public BNB RPCs reject oversized eth_call batches; one failed row must not drop the rest. */

export const RPC_BATCH_MAX = 8;
export const POSITION_CONCURRENCY = 3;
export const POSITION_RETRIES = 3;

export function errorText(error) {
  if (!error) return "";
  if (typeof error === "string") return error;
  return String(error.shortMessage || error.reason || error.message || error.code || error);
}

export function isTransientRpcError(error) {
  if (!error) return false;
  const code = error.code;
  if (code === "TIMEOUT" || code === "NETWORK_ERROR" || code === "SERVER_ERROR") return true;
  return /timed out|timeout|failed to fetch|network error|server error|missing response|ECONNRESET|ENOTFOUND|EAI_AGAIN|429|rate limit|too many requests|could not detect network|header not found|bad gateway|service unavailable|batch/i.test(errorText(error));
}

export async function mapLimit(items, limit, fn) {
  const list = items || [];
  const out = new Array(list.length);
  if (!list.length) return out;
  let next = 0;
  const workers = Math.max(1, Math.min(Number(limit) || 1, list.length));
  async function worker() {
    while (next < list.length) {
      const index = next++;
      out[index] = await fn(list[index], index);
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  return out;
}

export async function readWithRetry(fn, options = {}) {
  const retries = options.retries == null ? POSITION_RETRIES : options.retries;
  const delayMs = options.delayMs == null ? 200 : options.delayMs;
  let last;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      if (!isTransientRpcError(error) || attempt === retries) throw error;
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
    }
  }
  throw last;
}

// Reads every id. A failure becomes { tokenId, refused } and never rejects the list.
export async function settlePositionReads(ids, readOne, options = {}) {
  const concurrency = options.concurrency == null ? POSITION_CONCURRENCY : options.concurrency;
  return mapLimit(ids || [], concurrency, async (id) => {
    try {
      return await readWithRetry(() => readOne(id), options);
    } catch (error) {
      const format = options.formatError || errorText;
      return { tokenId: id, refused: format(error) || "Position unavailable" };
    }
  });
}

// Price a row from that row's own amounts and the token prices already read.
// Missing prices stay unavailable. Never copies a value from another position or pool.
export function positionValueUsd(amount0, amount1, price0, price1, decimals0, decimals1) {
  if (amount0 == null || amount1 == null) return null;
  const zero0 = amount0 === 0n || amount0 === 0;
  const zero1 = amount1 === 0n || amount1 === 0;
  if (!zero0 && !(Number.isFinite(price0) && price0 > 0)) return null;
  if (!zero1 && !(Number.isFinite(price1) && price1 > 0)) return null;
  const v0 = zero0 ? 0 : Number(amount0) / 10 ** decimals0 * price0;
  const v1 = zero1 ? 0 : Number(amount1) / 10 ** decimals1 * price1;
  if (!Number.isFinite(v0) || !Number.isFinite(v1)) return null;
  return v0 + v1;
}
