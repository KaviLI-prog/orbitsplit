import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server.js";
import { createStore } from "../src/store.js";

const A = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const B = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";

test("server: create (persisted) -> 402 x402 -> status marks paid via Horizon", async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), "orbitsplit-")), "invoices.json");
  const store = createStore(file);
  let invoice;
  const fetchImpl = async (url) => {
    const body = url.includes("/operations")
      ? { _embedded: { records: invoice.splits.map((s) => ({
          type: "payment", to: s.address, amount: `${s.amount}.0000000`,
          asset_type: "credit_alphanum4", asset_code: "USDC",
          asset_issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" })) } }
      : { hash: "cd".repeat(32), successful: true, ledger: 1, source_account: B,
          memo_type: "hash", memo: Buffer.from(invoice.memoHash, "hex").toString("base64") };
    return { status: 200, ok: true, json: async () => body };
  };
  const app = createApp({ store, fetchImpl });
  await new Promise((r) => app.listen(0, r));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;

  const created = await fetch(`${base}/api/invoices`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Audit", amount: "25", asset: "USDC", buckets: [
      { label: "Operating", address: A, bps: 8000 },
      { label: "Tax reserve", address: B, bps: 2000 }] }),
  });
  assert.equal(created.status, 201);
  invoice = await created.json();
  assert.equal(invoice.humanPayLinks.length, 2);
  assert.equal(createStore(file).size, 1); // persisted to disk

  const pay = await fetch(`${base}/api/invoices/${invoice.id}/pay`);
  assert.equal(pay.status, 402);
  const body = await pay.json();
  assert.equal(body.x402Version, 1);
  assert.equal(body.accepts[0].scheme, "exact");
  assert.equal(body.accepts[0].maxAmountRequired, "250000000");
  const header = JSON.parse(Buffer.from(pay.headers.get("payment-required"), "base64").toString());
  assert.deepEqual(header, body);

  const status = await (await fetch(`${base}/api/invoices/${invoice.id}/status?tx=${"cd".repeat(32)}`)).json();
  assert.equal(status.ok, true);
  assert.equal(status.status, "paid");
  assert.equal(createStore(file).get(invoice.id).status, "paid");

  const payAfter = await fetch(`${base}/api/invoices/${invoice.id}/pay`);
  assert.equal(payAfter.status, 200); // no longer asks for payment
});
