# OrbitSplit

**Get paid on Stellar. Split on arrival. Prove it to your accountant.**

Freelancers and small teams increasingly get paid in stablecoins, then split the
money by hand: tax reserve, contractor share, savings, operating cash. Every manual
hop is a chance to mis-send, mis-record, or lose the paper trail.

OrbitSplit turns one invoice into **one Stellar transaction** that pays every bucket
at once, carrying a `MEMO_HASH` of the invoice terms. Anyone — client, accountant,
auditor — can verify the receipt against the chain. Humans pay from a SEP-7 link;
**AI agents pay the same invoice through an HTTP 402 endpoint** with x402-aligned,
machine-readable requirements, connecting Stellar's 2026 agent-payments track
(x402 / MPP) to its stablecoin-payments track.

## What works today (honest status)

- ✅ Invoice creation in **XLM or USDC** (Circle issuer resolved per network),
  basis-point split buckets, BigInt stroop math — splits conserve the total exactly
- ✅ Canonical SHA-256 invoice hash that fits a Stellar `MEMO_HASH`
- ✅ **USDC trustline flow**: check who can receive (`GET /api/invoices/:id/trustlines`,
  Horizon balances), `changeTrust` setup in the demo script
- ✅ Real testnet payments: one multi-operation transaction paying all buckets —
  in XLM and in **Circle testnet USDC** (see proof below)
- ✅ **Horizon read-back verification** (`GET /api/invoices/:id/status?tx=<hash>`):
  tx success + memo hash + asset + exact per-bucket amounts, marks invoice paid
- ✅ **SEP-7 human payment links** (`web+stellar:pay?…`, one per bucket, same
  `MEMO_HASH` so receipts reconcile to one invoice)
- ✅ **Persistent storage**: invoices survive restarts (JSON file, atomic writes,
  corrupt file quarantined, never silently overwritten)
- ✅ Accountant-ready CSV export, one row per bucket
- ✅ `GET /api/invoices/:id/pay` returns HTTP 402 + **x402 v1-aligned**
  `PaymentRequirements` (`scheme`/`network` CAIP-2/`maxAmountRequired` atomic/
  `resource`/`description`/`mimeType`/`payTo`/`maxTimeoutSeconds`/`asset` SAC id/
  `extra`), also base64 in the `PAYMENT-REQUIRED` header
- 🚧 Not yet, stated plainly:
  - **No x402 facilitator settlement.** The 402 response is field-aligned
    requirements only; the payer still submits the split transaction themselves.
    x402's single `payTo` cannot express a split, so the full split rides in
    `extra.orbitsplit` and `payTo` is the first bucket.
  - **No wallet-connect UI / SEP-7 `tx` XDR.** SEP-7 `pay` links pay one bucket
    each; a single-transaction human flow needs the payer's source account.
  - **Testnet only so far.** Pubnet asset constants are in place; no mainnet
    transaction has been made. Storage is a single JSON file (no auth, no DB).

## How to run

Prerequisite: Node.js >= 20. No environment variables are required and no
secrets are needed: the core, tests, and server use zero dependencies, and the
testnet scripts generate throwaway Friendbot-funded accounts. Optional:
`PORT` (server port, default `4029`) and `ORBITSPLIT_DATA` (invoice JSON path,
default `./data/invoices.json`).

```bash
git clone <this-repo> && cd orbitsplit
node --test            # 13 tests, zero dependencies — start here
node src/server.js     # UI + API on http://localhost:4029 (data in ./data/invoices.json)
npm install            # only needed for the live testnet scripts
npm run demo:usdc      # full USDC flow: trustlines -> DEX buy -> split -> Horizon verify
npm run demo:testnet   # original XLM split demo
```

API: `POST /api/invoices` · `GET /api/invoices[/:id]` · `GET /api/invoices/:id/pay`
(402) · `GET /api/invoices/:id/trustlines` · `GET /api/invoices/:id/status?tx=<hash>`
· `GET /api/invoices/:id/receipt.csv`

## Testnet proof

**USDC split (2026-12-23)** — 25 Circle testnet USDC split 20 / 5 across
Operating / Tax reserve in one transaction, after on-chain trustline setup and a
DEX purchase of the USDC; verified by reading the transaction back from Horizon
(all six checks true). Full record in [`TESTNET-PROOF.json`](TESTNET-PROOF.json).

- Split payment: `baf047adaa154f1a5558fb26fff088b86efc6702f889f45867b15ceb659d63cf`
  ([explorer](https://stellar.expert/explorer/testnet/tx/baf047adaa154f1a5558fb26fff088b86efc6702f889f45867b15ceb659d63cf)), ledger 6392679
- Memo hash: `26c259b709f221b4657ed065a31aa2e33cb6a863e5c4ea9de17bc20b82c7e559`
- Trustline txs: payer `be2a1d34…e927`, operating `50c3a65c…9d53`, tax `447a3362…71e71`
- DEX buy (30 USDC): `baff5d4317f158d1e1e4b1247103a60cecb999ee92d60ad4e11c15287b9d83f7`

**XLM split (2026-12-23, earlier)** — 25 XLM split 20 / 5 in one transaction:
`399ce194551d35679783897e921d2a798ba817ff5918a0d3ed92019b99475302`
([explorer](https://stellar.expert/explorer/testnet/tx/399ce194551d35679783897e921d2a798ba817ff5918a0d3ed92019b99475302))

## Who it's for

Solo freelancers, two-person agencies, and the agents that now hire them — anyone
whose income lands on Stellar and whose obligations don't wait for manual sorting.

MIT licensed. Built during Stellar Hacks: Full Orbit (Dec 2026).
