// Horizon read-back: trustline checks + on-chain payment verification.
// Zero dependencies (global fetch, injectable for tests). Read-only: this
// module never signs or submits anything.
import { receiptHash, resolveAsset, toStroops } from "./invoice.js";

export const HORIZON_URLS = {
  testnet: "https://horizon-testnet.stellar.org",
  pubnet: "https://horizon.stellar.org",
};

const horizonFor = (network, override) => override || HORIZON_URLS[network] || HORIZON_URLS.testnet;

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Horizon ${res.status} for ${url}`);
  return res.json();
}

/**
 * Does an account hold a trustline for the invoice asset, and with what balance?
 * Native XLM needs no trustline. Returns {address, asset, issuer, exists,
 * balance, limit, authorized} — exists=false also when the account itself
 * does not exist yet (accountExists distinguishes the two).
 */
export async function checkTrustline(address, { asset = "USDC", assetIssuer = null, network = "testnet", horizonUrl = null, fetchImpl = fetch } = {}) {
  const resolved = resolveAsset(asset, network, assetIssuer);
  const base = { address, asset: resolved.code, issuer: resolved.issuer, network };
  if (resolved.code === "XLM") return { ...base, exists: true, native: true, accountExists: null, balance: null, limit: null, authorized: true };
  const account = await getJson(fetchImpl, `${horizonFor(network, horizonUrl)}/accounts/${address}`);
  if (!account) return { ...base, exists: false, native: false, accountExists: false, balance: "0", limit: "0", authorized: false };
  const line = (account.balances ?? []).find(
    (b) => b.asset_code === resolved.code && b.asset_issuer === resolved.issuer);
  if (!line) return { ...base, exists: false, native: false, accountExists: true, balance: "0", limit: "0", authorized: false };
  return {
    ...base, exists: true, native: false, accountExists: true,
    balance: line.balance, limit: line.limit, authorized: line.is_authorized !== false,
  };
}

/** Trustline status for every bucket of an invoice (who can actually receive?). */
export async function invoiceTrustlines(invoice, opts = {}) {
  const results = [];
  for (const s of invoice.splits) {
    const t = await checkTrustline(s.address, {
      asset: invoice.asset, assetIssuer: invoice.assetIssuer,
      network: invoice.network ?? "testnet", ...opts,
    });
    results.push({ label: s.label, amount: s.amount, ...t, canReceive: t.exists && t.authorized });
  }
  return { invoiceId: invoice.id, asset: invoice.asset, allReady: results.every((r) => r.canReceive), buckets: results };
}

/**
 * Pure check of Horizon transaction + operations JSON against an invoice.
 * Verifies: tx succeeded, MEMO_HASH matches the invoice terms hash, and the
 * payment operations pay exactly the split amounts to the split addresses in
 * the invoice asset (order-insensitive, duplicates aggregated per address).
 */
export function verifyHorizonTx(invoice, tx, operations) {
  const ops = (operations?._embedded?.records ?? operations ?? []).filter((o) => o.type === "payment");
  const memoHex = tx?.memo_type === "hash" && tx?.memo
    ? Buffer.from(tx.memo, "base64").toString("hex") : null;
  const expected = new Map();
  for (const s of invoice.splits)
    expected.set(s.address, (expected.get(s.address) ?? 0n) + BigInt(s.stroops));
  const actual = new Map();
  let assetOk = ops.length > 0;
  for (const op of ops) {
    const opAssetOk = invoice.asset === "XLM"
      ? op.asset_type === "native"
      : op.asset_code === invoice.asset && op.asset_issuer === invoice.assetIssuer;
    if (!opAssetOk) assetOk = false;
    actual.set(op.to, (actual.get(op.to) ?? 0n) + toStroops(op.amount));
  }
  const splitsMatch = expected.size === actual.size &&
    [...expected].every(([addr, amt]) => actual.get(addr) === amt);
  const paidTotal = [...actual.values()].reduce((n, v) => n + v, 0n);
  const checks = {
    txSuccessful: tx?.successful === true,
    termsIntact: receiptHash(invoice) === invoice.memoHash,
    memoMatches: memoHex === invoice.memoHash,
    assetMatches: assetOk,
    splitsMatch,
    amountMatches: paidTotal === BigInt(invoice.totalStroops),
  };
  return {
    ...checks,
    ok: Object.values(checks).every(Boolean),
    txHash: tx?.hash ?? null,
    ledger: tx?.ledger ?? null,
    createdAt: tx?.created_at ?? null,
    sourceAccount: tx?.source_account ?? null,
    payments: ops.map((o) => ({ to: o.to, amount: o.amount, asset: o.asset_code ?? "XLM" })),
  };
}

/** Fetch a transaction from Horizon by hash and verify it against the invoice. */
export async function verifyOnChain(invoice, txHash, { horizonUrl = null, fetchImpl = fetch } = {}) {
  if (!/^[0-9a-f]{64}$/i.test(txHash ?? "")) throw new Error(`invalid tx hash: ${txHash}`);
  const base = horizonFor(invoice.network ?? "testnet", horizonUrl);
  const tx = await getJson(fetchImpl, `${base}/transactions/${txHash}`);
  if (!tx) return { ok: false, found: false, txHash, error: "transaction not found on Horizon" };
  const ops = await getJson(fetchImpl, `${base}/transactions/${txHash}/operations?limit=100`);
  return { found: true, ...verifyHorizonTx(invoice, tx, ops) };
}
