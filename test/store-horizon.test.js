import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInvoice } from "../src/invoice.js";
import { createStore } from "../src/store.js";
import { checkTrustline, verifyHorizonTx, verifyOnChain } from "../src/horizon.js";

const A = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const B = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const usdcInvoice = () => createInvoice({
  title: "Audit", amount: "25", asset: "USDC",
  buckets: [
    { label: "Operating", address: A, bps: 8000 },
    { label: "Tax reserve", address: B, bps: 2000 },
  ],
});

test("store persists across instances and updates status", () => {
  const file = join(mkdtempSync(join(tmpdir(), "orbitsplit-")), "invoices.json");
  const inv = usdcInvoice();
  createStore(file).put(inv);
  const reopened = createStore(file);
  assert.equal(reopened.size, 1);
  assert.equal(reopened.get(inv.id).memoHash, inv.memoHash);
  reopened.update(inv.id, { status: "paid", txHash: "ab".repeat(32) });
  assert.equal(createStore(file).get(inv.id).status, "paid");
});

test("corrupt store file is quarantined, not overwritten", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbitsplit-"));
  const file = join(dir, "invoices.json");
  writeFileSync(file, "{not json");
  const store = createStore(file);
  assert.equal(store.size, 0);
  assert.ok(readdirSync(dir).some((f) => f.includes(".corrupt-")));
});

const fakeFetch = (routes) => async (url) => {
  for (const [needle, body] of Object.entries(routes))
    if (url.includes(needle))
      return body === null
        ? { status: 404, ok: false, json: async () => ({}) }
        : { status: 200, ok: true, json: async () => body };
  throw new Error(`unexpected fetch ${url}`);
};

test("checkTrustline reads Horizon balances; missing account/line distinguished", async () => {
  const withLine = fakeFetch({ [`/accounts/${A}`]: { balances: [
    { asset_type: "native", balance: "9999.0" },
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "20.0000000", limit: "922337203685.4775807", is_authorized: true },
  ] } });
  const t = await checkTrustline(A, { fetchImpl: withLine });
  assert.equal(t.exists, true);
  assert.equal(t.balance, "20.0000000");

  const noLine = fakeFetch({ [`/accounts/${A}`]: { balances: [{ asset_type: "native", balance: "1.0" }] } });
  assert.deepEqual(
    (({ exists, accountExists }) => ({ exists, accountExists }))(await checkTrustline(A, { fetchImpl: noLine })),
    { exists: false, accountExists: true });

  const noAccount = fakeFetch({ [`/accounts/${A}`]: null });
  assert.equal((await checkTrustline(A, { fetchImpl: noAccount })).accountExists, false);
});

function horizonFixture(inv, mutate = () => {}) {
  const tx = {
    hash: "cd".repeat(32), successful: true, ledger: 12345,
    created_at: "2026-12-23T00:00:00Z", source_account: B,
    memo_type: "hash", memo: Buffer.from(inv.memoHash, "hex").toString("base64"),
  };
  const ops = { _embedded: { records: inv.splits.map((s) => ({
    type: "payment", to: s.address, amount: `${s.amount}.0000000`.replace("..", "."),
    asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER,
  })) } };
  mutate(tx, ops);
  return { tx, ops };
}

test("verifyHorizonTx accepts exact split, rejects wrong amount/memo/asset", () => {
  const inv = usdcInvoice();
  const { tx, ops } = horizonFixture(inv);
  const ok = verifyHorizonTx(inv, tx, ops);
  assert.equal(ok.ok, true, JSON.stringify(ok));

  const badAmount = horizonFixture(inv, (t, o) => { o._embedded.records[1].amount = "4.0000000"; });
  assert.equal(verifyHorizonTx(inv, badAmount.tx, badAmount.ops).splitsMatch, false);

  const badMemo = horizonFixture(inv, (t) => { t.memo = Buffer.alloc(32).toString("base64"); });
  assert.equal(verifyHorizonTx(inv, badMemo.tx, badMemo.ops).memoMatches, false);

  const badAsset = horizonFixture(inv, (t, o) => { o._embedded.records[0].asset_issuer = B; });
  assert.equal(verifyHorizonTx(inv, badAsset.tx, badAsset.ops).assetMatches, false);
});

test("verifyOnChain fetches tx + operations from Horizon", async () => {
  const inv = usdcInvoice();
  const { tx, ops } = horizonFixture(inv);
  const fetchImpl = fakeFetch({ "/operations": ops, "/transactions/": tx });
  const r = await verifyOnChain(inv, tx.hash, { fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.found, true);
  const missing = await verifyOnChain(inv, "ef".repeat(32), { fetchImpl: fakeFetch({ "/transactions/": null }) });
  assert.equal(missing.found, false);
});
