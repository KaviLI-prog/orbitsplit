// OrbitSplit core: invoice -> deterministic split -> verifiable receipt.
// Money is handled in stroops (1 XLM / 1 USDC unit = 10^7 stroops) with BigInt,
// so splits never lose or invent value through floating point rounding.
import { createHash, randomUUID } from "node:crypto";

export const STROOPS_PER_UNIT = 10_000_000n;

/**
 * Known assets. Issuers are Circle's published USDC issuers; SAC ids are the
 * Stellar Asset Contract addresses (verified against Circle/Stellar docs and
 * reproduced with @stellar/stellar-sdk Asset.contractId()).
 */
export const ASSETS = {
  XLM: {
    code: "XLM", issuer: null, decimals: 7,
    sac: {
      testnet: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      pubnet: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
    },
  },
  USDC: {
    code: "USDC", decimals: 7,
    issuer: {
      testnet: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      pubnet: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    },
    sac: {
      testnet: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
      pubnet: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
    },
  },
};

export const NETWORK_PASSPHRASES = {
  testnet: "Test SDF Network ; September 2015",
  pubnet: "Public Global Stellar Network ; September 2015",
};

const isStellarAddress = (a) => typeof a === "string" && /^G[A-Z2-7]{55}$/.test(a);
export { isStellarAddress };

/** Resolve {code, issuer, sac, decimals} for an asset on a network. */
export function resolveAsset(asset = "XLM", network = "testnet", assetIssuer = null) {
  if (!["testnet", "pubnet"].includes(network)) throw new Error(`unknown network: ${network}`);
  const known = ASSETS[asset];
  if (asset === "XLM") {
    if (assetIssuer) throw new Error("XLM is native and has no issuer");
    return { code: "XLM", issuer: null, sac: ASSETS.XLM.sac[network], decimals: 7 };
  }
  const issuer = assetIssuer || known?.issuer?.[network];
  if (!issuer) throw new Error(`asset ${asset} needs an issuer on ${network}`);
  if (!isStellarAddress(issuer)) throw new Error(`invalid asset issuer: ${issuer}`);
  // SAC is only known for the canonical Circle issuer; custom issuers get null.
  const sac = known && issuer === known.issuer[network] ? known.sac[network] : null;
  return { code: asset, issuer, sac, decimals: 7 };
}

/** Parse a decimal string like "125.50" into stroops (BigInt). Max 7 decimals. */
export function toStroops(amount) {
  const s = String(amount).trim();
  if (!/^\d+(\.\d{1,7})?$/.test(s)) throw new Error(`invalid amount: ${amount}`);
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(frac.padEnd(7, "0"));
}

/** Format stroops back to a trimmed decimal string. */
export function fromStroops(stroops) {
  const v = BigInt(stroops);
  const whole = v / STROOPS_PER_UNIT;
  const frac = (v % STROOPS_PER_UNIT).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Create an invoice with split buckets.
 * buckets: [{ label, address, bps }] — bps must sum to 10000.
 * The first bucket absorbs rounding remainder, so parts always sum to total.
 * asset: "XLM" (native) or "USDC" (Circle issuer per network; assetIssuer
 * overrides for demo/custom issuers). network: "testnet" | "pubnet".
 */
export function createInvoice({ title, amount, asset = "XLM", assetIssuer = null, network = "testnet", buckets, dueDate = null }) {
  if (!title) throw new Error("title is required");
  const resolved = resolveAsset(asset, network, assetIssuer);
  const total = toStroops(amount);
  if (total <= 0n) throw new Error("amount must be positive");
  if (!Array.isArray(buckets) || buckets.length === 0) throw new Error("at least one bucket");
  const bpsSum = buckets.reduce((n, b) => n + b.bps, 0);
  if (bpsSum !== 10_000) throw new Error(`bucket bps must sum to 10000, got ${bpsSum}`);
  for (const b of buckets) {
    if (!b.label) throw new Error("bucket label is required");
    if (!isStellarAddress(b.address)) throw new Error(`invalid Stellar address for bucket "${b.label}"`);
    if (!Number.isInteger(b.bps) || b.bps <= 0) throw new Error(`invalid bps for bucket "${b.label}"`);
  }
  let assigned = 0n;
  const splits = buckets.map((b, i) => {
    const stroops = i === 0 ? 0n : (total * BigInt(b.bps)) / 10_000n;
    assigned += stroops;
    return { ...b, stroops };
  });
  splits[0].stroops = total - assigned; // remainder bucket: exact conservation
  const invoice = {
    id: randomUUID(),
    title, asset: resolved.code, assetIssuer: resolved.issuer, network, dueDate,
    totalStroops: total.toString(),
    total: fromStroops(total),
    splits: splits.map((s) => ({ ...s, stroops: s.stroops.toString(), amount: fromStroops(s.stroops) })),
    status: "open",
    txHash: null,
    createdAt: new Date().toISOString(),
  };
  invoice.memoHash = receiptHash(invoice); // 32-byte hash, fits a Stellar MEMO_HASH
  return invoice;
}

/** Canonical hash of the invoice terms. Payer attaches it as MEMO_HASH on-chain. */
export function receiptHash(invoice) {
  const canonical = JSON.stringify({
    id: invoice.id, title: invoice.title, asset: invoice.asset,
    assetIssuer: invoice.assetIssuer ?? null, network: invoice.network ?? "testnet",
    totalStroops: invoice.totalStroops,
    splits: invoice.splits.map((s) => [s.label, s.address, s.stroops]),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/** Verify a paid invoice: terms unchanged + on-chain tx carries the memo hash. */
export function verifyReceipt(invoice, tx) {
  const checks = {
    termsIntact: receiptHash(invoice) === invoice.memoHash,
    memoMatches: !!tx && tx.memoHash === invoice.memoHash,
    amountMatches: !!tx && toStroops(tx.amount) === BigInt(invoice.totalStroops),
  };
  return { ...checks, ok: Object.values(checks).every(Boolean) };
}

/** Accountant-ready CSV: one row per split bucket. */
export function receiptCsv(invoice, txHash = "") {
  const rows = [["invoice_id", "title", "asset", "asset_issuer", "network", "bucket", "address", "amount", "memo_hash", "tx_hash"]];
  for (const s of invoice.splits)
    rows.push([invoice.id, invoice.title, invoice.asset, invoice.assetIssuer ?? "", invoice.network ?? "testnet",
      s.label, s.address, s.amount, invoice.memoHash, txHash || invoice.txHash || ""]);
  return rows.map((r) => r.map((c) => `"${String(c).replaceAll('"', '""')}"`).join(",")).join("\n") + "\n";
}

/**
 * SEP-7 human payment link for one bucket.
 * SEP-7 `pay` pays a single destination, so an invoice yields one link per
 * bucket, all carrying the same MEMO_HASH so receipts reconcile to one invoice.
 * (A single multi-operation transaction needs a SEP-7 `tx` XDR, which requires
 * the payer's source account — that is the wallet-connect step, not yet built.)
 * MEMO_HASH values are base64 in SEP-7 URIs.
 */
export function sep7PayUri(invoice, split) {
  const params = new URLSearchParams();
  params.set("destination", split.address);
  params.set("amount", split.amount);
  if (invoice.asset !== "XLM") {
    params.set("asset_code", invoice.asset);
    params.set("asset_issuer", invoice.assetIssuer);
  }
  params.set("memo", Buffer.from(invoice.memoHash, "hex").toString("base64"));
  params.set("memo_type", "MEMO_HASH");
  params.set("msg", `OrbitSplit: ${invoice.title} — ${split.label}`.slice(0, 300));
  if ((invoice.network ?? "testnet") === "testnet")
    params.set("network_passphrase", NETWORK_PASSPHRASES.testnet);
  return `web+stellar:pay?${params.toString()}`;
}

/** One SEP-7 link per bucket: [{label, address, amount, asset, uri}] */
export function sep7Links(invoice) {
  return invoice.splits.map((s) => ({
    label: s.label, address: s.address, amount: s.amount, asset: invoice.asset,
    uri: sep7PayUri(invoice, s),
  }));
}

/**
 * x402 v1 PaymentRequirements, field-aligned with the x402 spec:
 * scheme / network (CAIP-2) / maxAmountRequired (atomic units, string) /
 * resource / description / mimeType / payTo / maxTimeoutSeconds / asset / extra.
 *
 * Honest limits: this is the requirements object only — settlement through an
 * x402 facilitator is NOT wired up yet. `asset` carries the Stellar Asset
 * Contract id (what Stellar x402 implementations settle against); the classic
 * code:issuer pair and the full multi-bucket split ride in `extra.orbitsplit`,
 * because x402's single `payTo` cannot express a split. payTo is the first
 * bucket; an agent must execute the split in extra as one multi-operation
 * transaction carrying extra.orbitsplit.memoHash as MEMO_HASH.
 */
export function paymentRequirements(invoice, { resource = null, maxTimeoutSeconds = 300 } = {}) {
  const network = invoice.network ?? "testnet";
  const resolved = resolveAsset(invoice.asset, network, invoice.assetIssuer);
  return {
    scheme: "exact",
    network: `stellar:${network}`,
    maxAmountRequired: invoice.totalStroops,
    resource: resource ?? `/api/invoices/${invoice.id}/pay`,
    description: `Pay invoice "${invoice.title}" (${invoice.total} ${invoice.asset}) — split across ${invoice.splits.length} bucket(s) in one multi-operation Stellar transaction.`,
    mimeType: "application/json",
    payTo: invoice.splits[0].address,
    maxTimeoutSeconds,
    asset: resolved.sac ?? `${resolved.code}:${resolved.issuer}`,
    extra: {
      orbitsplit: {
        invoiceId: invoice.id,
        memoHash: invoice.memoHash,
        memoType: "MEMO_HASH",
        assetCode: resolved.code,
        assetIssuer: resolved.issuer,
        assetSac: resolved.sac,
        decimals: resolved.decimals,
        total: invoice.total,
        splits: invoice.splits.map((s) => ({
          label: s.label, address: s.address, amount: s.amount, amountStroops: s.stroops,
        })),
        humanPayLinks: sep7Links(invoice).map((l) => l.uri),
        settlement: "not facilitator-settled yet: payer submits one multi-operation Stellar transaction with MEMO_HASH = memoHash",
      },
    },
  };
}

/** Back-compat alias (pre-x402-alignment name). */
export const paymentInstructions = paymentRequirements;
