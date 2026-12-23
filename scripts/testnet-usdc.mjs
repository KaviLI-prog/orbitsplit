// Real Stellar testnet USDC proof, end to end:
//   1. Friendbot-fund payer + 2 buckets
//   2. Every account adds a trustline to Circle's testnet USDC (changeTrust)
//   3. Payer buys testnet USDC with XLM on the testnet DEX
//      (pathPaymentStrictReceive — Circle's faucet is captcha-only, no API)
//   4. Pays a 25 USDC OrbitSplit invoice as ONE multi-operation transaction
//      carrying MEMO_HASH of the invoice terms
//   5. Re-verifies the payment by reading it back from Horizon
// Usage: npm install && npm run demo:usdc
// Writes TESTNET-PROOF.json (public keys + tx hashes only, never secrets).
import { writeFileSync } from "node:fs";
import * as StellarSdk from "@stellar/stellar-sdk";
import { createInvoice, sep7Links, ASSETS } from "../src/invoice.js";
import { checkTrustline, invoiceTrustlines, verifyOnChain } from "../src/horizon.js";

const USDC_ISSUER = ASSETS.USDC.issuer.testnet;
const usdc = new StellarSdk.Asset("USDC", USDC_ISSUER);
const horizon = new StellarSdk.Horizon.Server("https://horizon-testnet.stellar.org");
const explorer = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

async function fund(kp) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot failed for ${kp.publicKey()}: ${r.status}`);
}
async function submit(kp, build) {
  const account = await horizon.loadAccount(kp.publicKey());
  const builder = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE, networkPassphrase: StellarSdk.Networks.TESTNET,
  });
  const tx = build(builder).setTimeout(120).build();
  tx.sign(kp);
  return horizon.submitTransaction(tx);
}

const payer = StellarSdk.Keypair.random();
const operating = StellarSdk.Keypair.random();
const taxReserve = StellarSdk.Keypair.random();
console.log("payer", payer.publicKey());
console.log("operating", operating.publicKey());
console.log("taxReserve", taxReserve.publicKey());
await Promise.all([payer, operating, taxReserve].map(fund));
console.log("friendbot funded x3");

// 2. Trustlines to Circle testnet USDC (one changeTrust tx per account).
const trustlineTxs = {};
for (const [name, kp] of [["payer", payer], ["operating", operating], ["taxReserve", taxReserve]]) {
  const before = await checkTrustline(kp.publicKey(), { asset: "USDC" });
  const res = await submit(kp, (b) => b.addOperation(
    StellarSdk.Operation.changeTrust({ asset: usdc })));
  const after = await checkTrustline(kp.publicKey(), { asset: "USDC" });
  trustlineTxs[name] = res.hash;
  console.log(`trustline ${name}: exists ${before.exists} -> ${after.exists}, tx ${res.hash}`);
  if (!after.exists) throw new Error(`trustline not visible for ${name}`);
}

// 3. Buy 30 testnet USDC on the DEX (invoice is 25; keep a small buffer).
const buy = await submit(payer, (b) => b.addOperation(
  StellarSdk.Operation.pathPaymentStrictReceive({
    sendAsset: StellarSdk.Asset.native(), sendMax: "500",
    destination: payer.publicKey(), destAsset: usdc, destAmount: "30",
    path: [],
  })));
console.log("DEX buy 30 USDC tx", buy.hash);
const payerLine = await checkTrustline(payer.publicKey(), { asset: "USDC" });
console.log("payer USDC balance", payerLine.balance);
if (Number(payerLine.balance) < 25) throw new Error("payer USDC balance too low");

// 4. Invoice + one multi-operation split payment with MEMO_HASH.
const invoice = createInvoice({
  title: "OrbitSplit USDC demo invoice", amount: "25", asset: "USDC", network: "testnet",
  buckets: [
    { label: "Operating", address: operating.publicKey(), bps: 8000 },
    { label: "Tax reserve", address: taxReserve.publicKey(), bps: 2000 },
  ],
});
console.log("invoice", invoice.id, "memoHash", invoice.memoHash);
console.log("sep7 links", sep7Links(invoice).map((l) => `${l.label}: ${l.uri}`));
const ready = await invoiceTrustlines(invoice);
console.log("bucket trustlines allReady", ready.allReady);
if (!ready.allReady) throw new Error("a bucket cannot receive USDC yet");

const pay = await submit(payer, (b) => {
  b.addMemo(StellarSdk.Memo.hash(Buffer.from(invoice.memoHash, "hex")));
  for (const s of invoice.splits)
    b.addOperation(StellarSdk.Operation.payment({
      destination: s.address, asset: usdc, amount: s.amount }));
  return b;
});
console.log("split payment tx", pay.hash, explorer(pay.hash));

// 5. Read it back from Horizon and verify every field.
const verification = await verifyOnChain(invoice, pay.hash);
console.log("horizon verification", JSON.stringify(verification, null, 2));
if (!verification.ok) throw new Error("Horizon verification failed");

const proof = {
  generatedAt: new Date().toISOString(),
  network: "stellar:testnet",
  asset: { code: "USDC", issuer: USDC_ISSUER, sac: ASSETS.USDC.sac.testnet },
  accounts: { payer: payer.publicKey(), operating: operating.publicKey(), taxReserve: taxReserve.publicKey() },
  trustlineTxs,
  dexBuyTx: buy.hash,
  invoice: { id: invoice.id, title: invoice.title, total: invoice.total, memoHash: invoice.memoHash, splits: invoice.splits },
  splitPaymentTx: pay.hash,
  explorer: explorer(pay.hash),
  horizonVerification: verification,
};
writeFileSync(new URL("../TESTNET-PROOF.json", import.meta.url), JSON.stringify(proof, null, 2) + "\n");
console.log("wrote TESTNET-PROOF.json");
