# Integrata Ledger — working rules

Integrata Ledger is the double-entry books product: SmartAppt Gold's accounting engine merged with the ERP's
(erp.integratatech.ai) GST, invoices, branches and Schedule III. Products (Gold, the ERP, VendorGate, Quayly) post into
it through the public API and events; Indian MSMEs and associations can also use it on its own.
Design: "Integrata Ledger — requirements and design" (Claude doc).

## Integrata Standard (read first)

This product follows the **Integrata Standard** — `integrata-platform/STANDARD.md` and `GLOSSARY.md`
(https://github.com/rsambamurthy/integrata-platform). VendorGate is the reference implementation.

- Import the standard, never copy it: server set-up from `@integrata/server-kit`, public API from `@integrata/api-kit`,
  screens (later PRs) from `@integrata/ui`. If a second product would need it, it goes into a kit first.
- Screen words and status codes from GLOSSARY.md (Business Partners for parties, Administration, UPPER_SNAKE codes).
- TypeScript strict, ESM, zod on every input (the server kit's zod 4), Drizzle with versioned migrations, pg-boss for
  jobs, pino logs, exceljs (never `xlsx`).
- Every change ships with tests: `npm test` (vitest + supertest against Postgres; `TEST_DATABASE_URL`, default
  `postgres://ledger:ledger@localhost:5432/ledger_test`). `server/tests/helpers.ts`: `company()`, `party()`, `dr` / `cr`, `post`.

### Differences from the Integrata Standard
- **Companies, not workspaces, are the tenant** (`company_id` on every table): one set of books per legal entity, and a
  workspace in another product may keep several. A company links to an Integrata organisation by `integrata_org_id`.
- **People sign in through a product for now.** The screens open from SmartAppt Gold's "Open in Integrata Ledger"
  (one-time hand-over link → session); Sign in with Integrata (with its two-step) comes next. Sessions are read-only.

## Where things live

- Schema: `server/src/db/schema.ts`; after a change run `npm run db:generate -- --name <what>` and commit `drizzle/`
  (CI fails when they differ). Migrations run on start (`db/migrate.ts`); never edit one that has run.
- Money is integer **paise** in code (`lib/money.ts`: `toPaise`, `fromPaise`, `money`), `numeric(18,2)` in the database,
  `{ amount: "1234.50", currency: "INR" }` in the API. Never add rupees as floats.
- Financial years April–March by default (`companies.fy_start_month`), named `2026-27` (`lib/fy.ts`).
- Charts of accounts a company starts from: `services/templates.ts` — ASSOCIATION (Gold's codes, so Gold's books move
  over unchanged; surplus to 5004 General Fund) and MSME_TRADING (GST input / output, Schedule III heads).
  ASSOCIATION's GST heads sit in a reserved block (`GST_RESERVED`: 1901–1903 input, 2901–2903 output, 2911–2913
  reverse charge), never among the codes associations number their own heads with (migration 0006 moved existing
  companies' heads). `importAccounts` lets a product rename one of Ledger's system heads but not change its kind or take
  a GST head over (listed in `problems`, the account left as it is).
- **Vouchers are the only way into the books:** `createVoucher` in `services/vouchers.ts` (balanced to the paisa,
  own accounts and parties, no group / inactive accounts, control account (`party_mode` CONTROL: dues, vendors' dues, banks) ⇔ a party of its type;
  a TAG head — and every income / expense head — names any business partner for analysis (needed on new lines,
  history may have none), open year,
  idempotency key per company). Numbers `RV-2026-27-0001` per company, series, type and year (`number_series`), given
  on **posting** (drafts have none, so no gaps). `companies.series_per_product` numbers each product in its own series
  (`GOLD-RV-2026-27-0001`; `seriesFor`); Ledger's own entries stay shared. Numbers are labels — no report reads them
  (a test checks the statements are identical either way). GST invoice series per GSTIN come with the GST PR. Posted vouchers
  are never edited — cancel with a reason. A product's entry carries `source_product / source_type / source_id`, and
  `cancelBySource` undoes it. Never write to `vouchers` or `voucher_lines` anywhere else.
- Parties (Business Partners): `services/companies.ts`. GSTIN lives on each **address** (one party, several GSTINs),
  checked against the state code. A product's own record (Gold's flat, VendorGate's supplier) is
  `upsertExternalParty` keyed by `<product>:<type>` + its reference.
- Reports from posted vouchers plus opening balances only: `services/reports.ts` (`accountTotals` — each account's
  posted debits and credits by code, and `vouchersWithLines` — posted vouchers with every line, partners by the
  product's reference and the record each mirrors — for products that draw their own statements, ledgers, cash book and
  day book (Gold) —, trial balance, ledger with running
  balance, profit and loss / income and expenditure, balance sheet with surplus not yet closed, day book).
- Year end: `services/yearEnd.ts` — `previewClose`, `closeYear` (refuses drafts; one closing JV into the surplus
  account, source `ledger/year_close`, left out of P&L so a closed year still shows its income), `reopenYear`.
- Every change is audited: `lib/audit.ts` (`audit_log`).
- Permissions: `lib/permissions.ts` (the kit's `definePermissions`); product keys get `PRODUCT_KEY_PERMISSIONS` unless
  the platform names others. Routes check a permission, never a role.
- Public API `/api/v1` (`routes/v1.ts`): keys `lg_…` (SHA-256 in `api_keys`, one company and one product each),
  `Idempotency-Key` on writes through the API kit's `sqlStore` (table `api_idempotency`, swept nightly by the job
  `api.idempotencySweep`), and also stored on the voucher (`<product>:<key>`) so a replay after 24 h still posts once.
  Input schemas are named exports and describe the API at `/api/v1/openapi.json` (`ROUTES`).
- Platform API `/api/platform` (`routes/platform.ts`): create a company, set `seriesPerProduct`, issue and revoke API keys.
- Who posts: `lib/products.ts`. Integrata products have reserved names (`gold`, `erp`, `vendorgate`…); anything else
  is `app:<name>`; `ledger` / `manual` are never issued. A key may carry `productTenant` (the product's own workspace,
  e.g. Gold's association id), copied onto every voucher as `source_tenant`; a company takes one tenant per product.
- **GST** (`services/gst/`, rules in `lib/gst.ts`):
  - Registrations (`gst_registrations`): the company's GSTINs (PAN must match), each with a 2–3 letter `code` that
    starts its outward numbers: `TNI/2627/00001` (I invoice, C credit note, D debit note; ≤16 characters, rule 46).
  - `createTaxDocument` (`documents.ts`) is the one way in for GST invoices and notes, sales and purchases. It copies
    onto the document everything a return reads (party name / GSTIN / state, place of supply, HSN, rates, the tax
    split) and posts the voucher in the same transaction through `insertVoucher` (sales: the voucher number is the
    GST number). Place of supply is never guessed (the ERP defaulted to CGST + SGST). Tax is worked out per line in
    paise (`taxOn`, `splitTax`: the odd paisa to SGST). Reverse charge, exports / SEZ with or without IGST,
    nil / exempt / non-GST and `NOT_SUPPLY` (collected for someone else: in the books, never in a return) are lines'
    or documents' own fields. GST account codes per template: `TEMPLATES[...].gst`.
  - Returns (`returns.ts`) read only the documents' copies — correcting a master never restates a filed period:
    GSTR-1 (B2B, B2CL, exports, B2CS, table 8, CDNR / CDNUR, HSN split B2B / B2C, table 13 documents issued) and
    GSTR-3B (3.1 a–e, 4A(3), 4A(5), an indicative payment with the rule 88A set-off in `setOff`).
  - Limits that the law sets are **dated settings** (`services/settings.ts`, `companies.settings`): B2CL ₹2.5 lakh,
    ₹1 lakh from 1 Aug 2024; association ₹5,000 then ₹7,500 from 25 Jan 2018, ₹20 lakh turnover, 18%. Change them by
    adding a dated entry (`PATCH /api/v1/gst/settings`), never in code.
  - Associations (`lib/associationGst.ts`, Circular 109/28/2019): a line with `memberCharge: { months }` is exempt up
    to the monthly limit per apartment and taxed on the **whole** amount above it; the reason is kept on the line
    (`rule`). `services/gst/association.ts` gives the year's position from the books (registration needed only when
    turnover is above the limit and some apartment pays above the monthly limit). An unregistered association can't
    raise a tax document (`NOT_REGISTERED`); it posts plain vouchers.
  - Permissions `gst.documents`, `gst.returns`, `gst.manage`. Tests: `tests/gst.test.ts`.
- **Migration** (`services/migration.ts`, `/api/v1/migration/*`, permission `migration.run` — never a product
  key's default): a product's existing books come in as accounts (by code) → parties (by the product's reference,
  `<product>:bp`) → vouchers in batches of 500 (original numbers, dates and status; same line checks except that
  history may use accounts made inactive since; closed years don't block) → years (closed / reopened, with the
  imported closing voucher) → `finish` (number series carry on after the highest imported number) → `compare` (the
  product's trial balance and party balances against Ledger's, to the paisa). Every step can be re-run; vouchers are
  keyed `<product>:migration:<ref>`. Opening balances typed on account / party records are **listed, not applied**
  (Gold's trial balance leaves them out), so the books compare like for like.
- **Products that keep their own journal** (Gold after switching over): `services/external.ts`. `PUT
  /vouchers/external/:ref` sends the whole entry as it now stands (lines by account code and `<product>:bp` reference,
  the product's number and status); Ledger works out the change — create, post a draft, cancel, change a draft in
  place, or for a changed **posted** voucher cancel it ("Changed in gold") and enter a new one numbered `<number>-R2`.
  `POST /vouchers/external/:ref/cancel` when the product deleted the record. `vouchers.external_ref` ties every voucher
  to its record (migrated ones too); the newest is the live one (`liveVoucherFor`). Unknown accounts / partners →
  422 `NOT_IN_LEDGER` listing them (`resolveLines`, shared with the migration), so the product sends its masters first.
  The product's own closed-year and approval rules apply, so the line checks run as for history.
- A year's closing voucher is whichever `year_closes.closing_voucher_id` names (Ledger's own or an imported one):
  P&L and the association turnover leave it out.
- **Screens** (`web/`, Vite + React on `@integrata/ui`, served by the same app from `web/dist`; `WEB_DIST` overrides, the
  Dockerfile builds it): Overview, Vouchers (+ one voucher), Reports (trial balance, income and expenditure / P&L,
  balance sheet, ledger, day book), Business Partners — read-only. The kit's `AppFrame` with the product switcher
  (`lib/products.ts`: back to the product the person came from). Tests: `cd web && npm test`.
  - Hand-over (`services/sessions.ts`): a product key calls `POST /api/v1/handover` with its signed-in person → a
    one-time link (2 minutes, SHA-256 in `handover_links`); `GET /handover/:token` opens it once and sets the
    `lg_session` cookie (HttpOnly, SameSite=Lax, Secure in production; `sessions`: 8 hours, 1 hour idle, revocable,
    `SESSION_PERMISSIONS` read-only). Every sign-in and sign-out is audited.
  - The screens' API `/api/app` (`routes/app.ts`): the session → `req.api`, then the **same** `readRouter` as the
    public API (routes/v1.ts) — add a read endpoint there once and both get it. The kit's CSRF guard (X-Requested-With)
    on writes; `/me`, `/sign-out`. Tests: `tests/screens.test.ts`, `tests/web.test.ts`.
- Postgres errors: `lib/pg.ts` (`isUniqueViolation`) — Drizzle wraps the driver's error, so never read `e.code`.
- App and start-up: `app.ts` (the kit's security headers, `no-store`, `/api/health` with a database check, error
  handler), `main.ts` (migrations, pg-boss jobs, listen). Deploy: `Dockerfile`, `railway.json`.

## Release 1 still to come (design doc order)
Sign in with Integrata on the screens (and the "Connect to Integrata Ledger" link through the Integrata organisation);
entering vouchers on the screens for companies without a product; Gold posting only to Ledger. GST not yet:
e-invoice (IRN) and e-way bills, 2B matching (release 3), round-off on invoices, B2C amendments tables.
