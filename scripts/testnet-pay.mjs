// Real Stellar testnet proof: Friendbot-fund a payer + 2 buckets, then pay an
// OrbitSplit invoice as ONE multi-operation transaction carrying MEMO_HASH.
// Usage: npm install && npm run demo:testnet
import * as StellarSdk from "@stellar/stellar-sdk";
import { createInvoice, verifyReceipt } from "../src/invoice.js";

const horizon = new StellarSdk.Horizon.Server("https://horizon-testnet.stellar.org");
const fund = async (kp) => {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot failed for ${kp.publicKey()}`);
};
const payer = StellarSdk.Keypair.random();
const operating = StellarSdk.Keypair.random();
const taxReserve = StellarSdk.Keypair.random();
await Promise.all([payer, operating, taxReserve].map(fund));

const invoice = createInvoice({
  title: "OrbitSplit demo invoice", amount: "25", asset: "XLM",
  buckets: [
    { label: "Operating", address: operating.publicKey(), bps: 8000 },
    { label: "Tax reserve", address: taxReserve.publicKey(), bps: 2000 },
  ],
});
console.log("invoice", invoice.id, "memoHash", invoice.memoHash);
console.log("splits", invoice.splits.map((s) => `${s.label}: ${s.amount} XLM -> ${s.address}`));

const account = await horizon.loadAccount(payer.publicKey());
const builder = new StellarSdk.TransactionBuilder(account, {
  fee: StellarSdk.BASE_FEE, networkPassphrase: StellarSdk.Networks.TESTNET,
}).addMemo(StellarSdk.Memo.hash(Buffer.from(invoice.memoHash, "hex")));
for (const s of invoice.splits) {
  builder.addOperation(StellarSdk.Operation.payment({
    destination: s.address, asset: StellarSdk.Asset.native(), amount: s.amount,
  }));
}
const tx = builder.setTimeout(60).build();
tx.sign(payer);
const result = await horizon.submitTransaction(tx);
console.log("tx hash", result.hash);
console.log("explorer", `https://stellar.expert/explorer/testnet/tx/${result.hash}`);
console.log("verify", verifyReceipt(invoice, { memoHash: invoice.memoHash, amount: invoice.total }));
