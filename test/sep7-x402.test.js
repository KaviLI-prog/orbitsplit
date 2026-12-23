import { test } from "node:test";
import assert from "node:assert/strict";
import { createInvoice, paymentRequirements, resolveAsset, sep7Links } from "../src/invoice.js";

const A = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const B = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
const USDC_TESTNET_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const usdcInvoice = () => createInvoice({
  title: "Audit — Dec", amount: "25", asset: "USDC",
  buckets: [
    { label: "Operating", address: A, bps: 8000 },
    { label: "Tax reserve", address: B, bps: 2000 },
  ],
});

test("USDC resolves to Circle testnet issuer + SAC; XLM is native", () => {
  const inv = usdcInvoice();
  assert.equal(inv.assetIssuer, USDC_TESTNET_ISSUER);
  assert.equal(inv.network, "testnet");
  assert.equal(resolveAsset("USDC", "testnet").sac,
    "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA");
  assert.equal(resolveAsset("XLM", "pubnet").issuer, null);
  assert.throws(() => resolveAsset("XLM", "testnet", A));
  assert.throws(() => resolveAsset("EURC", "testnet"));
});

test("SEP-7 links: one per bucket, MEMO_HASH base64, asset params for USDC", () => {
  const inv = usdcInvoice();
  const links = sep7Links(inv);
  assert.equal(links.length, 2);
  const q = new URLSearchParams(links[0].uri.split("?")[1]);
  assert.ok(links[0].uri.startsWith("web+stellar:pay?"));
  assert.equal(q.get("destination"), A);
  assert.equal(q.get("amount"), "20");
  assert.equal(q.get("asset_code"), "USDC");
  assert.equal(q.get("asset_issuer"), USDC_TESTNET_ISSUER);
  assert.equal(q.get("memo_type"), "MEMO_HASH");
  assert.equal(Buffer.from(q.get("memo"), "base64").toString("hex"), inv.memoHash);
  assert.match(q.get("network_passphrase"), /Test SDF Network/);
  // XLM links omit asset params (SEP-7 default is native)
  const xlm = createInvoice({ title: "x", amount: "1", buckets: [{ label: "a", address: A, bps: 10000 }] });
  const qx = new URLSearchParams(sep7Links(xlm)[0].uri.split("?")[1]);
  assert.equal(qx.get("asset_code"), null);
});

test("x402 requirements carry the spec fields, split rides in extra", () => {
  const inv = usdcInvoice();
  const r = paymentRequirements(inv, { resource: "/api/invoices/x/pay" });
  assert.equal(r.scheme, "exact");
  assert.equal(r.network, "stellar:testnet");
  assert.equal(r.maxAmountRequired, "250000000"); // atomic units, string
  assert.equal(r.resource, "/api/invoices/x/pay");
  assert.equal(r.mimeType, "application/json");
  assert.equal(r.payTo, A);
  assert.equal(r.maxTimeoutSeconds, 300);
  assert.equal(r.asset, "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA");
  assert.equal(r.extra.orbitsplit.memoHash, inv.memoHash);
  assert.equal(r.extra.orbitsplit.assetIssuer, USDC_TESTNET_ISSUER);
  assert.deepEqual(r.extra.orbitsplit.splits.map((s) => s.amount), ["20", "5"]);
  assert.equal(r.extra.orbitsplit.humanPayLinks.length, 2);
});
