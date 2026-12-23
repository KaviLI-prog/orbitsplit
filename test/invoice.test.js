import { test } from "node:test";
import assert from "node:assert/strict";
import { createInvoice, toStroops, fromStroops, verifyReceipt, receiptCsv, paymentInstructions } from "../src/invoice.js";

const A = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const B = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";

test("stroop conversion round-trips", () => {
  assert.equal(toStroops("125.50"), 1_255_000_000n);
  assert.equal(fromStroops(1_255_000_000n), "125.5");
  assert.throws(() => toStroops("1.12345678"));
});

test("split conserves total exactly, remainder to first bucket", () => {
  const inv = createInvoice({
    title: "Landing page — Dec", amount: "100.0000001",
    buckets: [
      { label: "Operating", address: A, bps: 7000 },
      { label: "Tax reserve", address: B, bps: 2000 },
      { label: "Contractor", address: A, bps: 1000 },
    ],
  });
  const sum = inv.splits.reduce((n, s) => n + BigInt(s.stroops), 0n);
  assert.equal(sum, BigInt(inv.totalStroops));
  assert.match(inv.memoHash, /^[0-9a-f]{64}$/);
});

test("rejects bad bps and bad addresses", () => {
  assert.throws(() => createInvoice({ title: "x", amount: "1", buckets: [{ label: "a", address: A, bps: 9000 }] }));
  assert.throws(() => createInvoice({ title: "x", amount: "1", buckets: [{ label: "a", address: "nope", bps: 10000 }] }));
});

test("receipt verifies against matching on-chain memo + amount", () => {
  const inv = createInvoice({ title: "Audit", amount: "750", buckets: [{ label: "Operating", address: A, bps: 10000 }] });
  assert.equal(verifyReceipt(inv, { memoHash: inv.memoHash, amount: "750" }).ok, true);
  assert.equal(verifyReceipt(inv, { memoHash: "00".repeat(32), amount: "750" }).ok, false);
  assert.ok(receiptCsv(inv, "abc123").includes('"750"'));
  assert.equal(paymentInstructions(inv).extra.orbitsplit.memoHash, inv.memoHash);
});
