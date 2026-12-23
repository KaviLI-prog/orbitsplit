// Zero-dependency server. Run: node src/server.js  -> http://localhost:4029
// Invoices persist to a JSON file (ORBITSPLIT_DATA, default ./data/invoices.json).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createInvoice, paymentRequirements, receiptCsv, sep7Links } from "./invoice.js";
import { createStore } from "./store.js";
import { invoiceTrustlines, verifyOnChain } from "./horizon.js";

export function createApp({ store = createStore(), fetchImpl = fetch } = {}) {
  const json = (res, code, body, headers = {}) => {
    res.writeHead(code, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body, null, 2));
  };
  const readBody = (req) => new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
  });
  const withLinks = (invoice) => ({ ...invoice, humanPayLinks: sep7Links(invoice) });

  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(await readFile(new URL("../public/index.html", import.meta.url)));
      }
      if (req.method === "POST" && url.pathname === "/api/invoices") {
        const invoice = store.put(createInvoice(await readBody(req)));
        return json(res, 201, withLinks(invoice));
      }
      if (req.method === "GET" && url.pathname === "/api/invoices") {
        return json(res, 200, { invoices: store.list() });
      }
      const m = url.pathname.match(/^\/api\/invoices\/([\w-]+)(\/(pay|receipt\.csv|trustlines|status))?$/);
      if (req.method === "GET" && m) {
        const invoice = store.get(m[1]);
        if (!invoice) return json(res, 404, { error: "invoice not found" });
        const sub = m[3];
        if (!sub) return json(res, 200, withLinks(invoice));
        if (sub === "pay") {
          if (invoice.status === "paid")
            return json(res, 200, { status: "paid", txHash: invoice.txHash, invoiceId: invoice.id });
          // Agent payers get x402-aligned 402 requirements (body + base64
          // PAYMENT-REQUIRED header, x402 v2 style); humans use SEP-7 links.
          const body = {
            x402Version: 1,
            error: "Payment Required",
            accepts: [paymentRequirements(invoice, { resource: url.pathname })],
          };
          return json(res, 402, body, {
            "payment-required": Buffer.from(JSON.stringify(body)).toString("base64"),
          });
        }
        if (sub === "receipt.csv") {
          res.writeHead(200, { "content-type": "text/csv" });
          return res.end(receiptCsv(invoice, url.searchParams.get("tx") ?? ""));
        }
        if (sub === "trustlines") {
          return json(res, 200, await invoiceTrustlines(invoice, { fetchImpl }));
        }
        if (sub === "status") {
          const tx = url.searchParams.get("tx") || invoice.txHash;
          if (!tx) return json(res, 200, { invoiceId: invoice.id, status: invoice.status, txHash: null });
          const result = await verifyOnChain(invoice, tx, { fetchImpl });
          if (result.ok && invoice.status !== "paid")
            store.update(invoice.id, { status: "paid", txHash: tx, paidAt: new Date().toISOString() });
          return json(res, 200, { invoiceId: invoice.id, status: result.ok ? "paid" : invoice.status, ...result });
        }
      }
      return json(res, 404, { error: "not found" });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  });
}

export const server = createApp();

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = process.env.PORT || 4029;
  server.listen(port, () => console.log(`OrbitSplit on http://localhost:${port}`));
}
