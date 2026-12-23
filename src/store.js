// File-backed invoice store: one JSON file, atomic replace on every write.
// Zero dependencies. Default path: ./data/invoices.json (override with
// ORBITSPLIT_DATA=/path/to/file.json). A corrupt file is quarantined aside
// (never silently overwritten) and the store starts empty.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export function createStore(file = process.env.ORBITSPLIT_DATA || resolve("data/invoices.json")) {
  let invoices = new Map();
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      for (const inv of parsed.invoices ?? []) invoices.set(inv.id, inv);
    } catch {
      const quarantine = `${file}.corrupt-${Date.now()}`;
      renameSync(file, quarantine);
      console.error(`OrbitSplit store: corrupt file quarantined to ${quarantine}, starting empty`);
      invoices = new Map();
    }
  }
  const persist = () => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify({ invoices: [...invoices.values()] }, null, 2) + "\n");
    renameSync(tmp, file); // atomic on the same filesystem
  };
  return {
    file,
    put(invoice) { invoices.set(invoice.id, invoice); persist(); return invoice; },
    get(id) { return invoices.get(id) ?? null; },
    list() { return [...invoices.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)); },
    update(id, patch) {
      const inv = invoices.get(id);
      if (!inv) return null;
      Object.assign(inv, patch);
      persist();
      return inv;
    },
    get size() { return invoices.size; },
  };
}
