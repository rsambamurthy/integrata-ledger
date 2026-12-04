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
- **No staff sessions yet.** Release 1 PR 1 has only the public API (product keys) and the platform API
  (`PLATFORM_TOKEN`). Staff screens, MFA, CSRF and Sign in with Integrata / the signed-link hand-over from Gold come
  with the screens PR.

## Where things live

- Schema: `server/src/db/schema.ts`; after a change run `npm run db:generate -- --name <what>` and commit `drizzle/`
  (CI fails when they differ). Migrations run on start (`db/migrate.ts`); never edit one that has run.
- Money is integer **paise** in code (`lib/money.ts`: `toPaise`, `fromPaise`, `money`), `numeric(18,2)` in the database,
  `{ amount: "1234.50", currency: "INR" }` in the API. Never add rupees as floats.
- Financial years April–March by default (`companies.fy_start_month`), named `2026-27` (`lib/fy.ts`).
- Charts of accounts a company starts from: `services/templates.ts` — ASSOCIATION (Gold's codes, so Gold's books move
  over unchanged; surplus to 5004 General Fund) and MSME_TRADING (GST input / output, Schedule III heads).
- **Vouchers are the only way into the books:** `createVoucher` in `services/vouchers.ts` (balanced to the paisa,
  own accounts and parties, no group / inactive accounts, control account ⇔ a party of its type, open year,
  idempotency key per company). Numbers `RV-2026-27-0001` per company, series, type and year (`number_series`), given
  on **posting** (drafts have none, so no gaps). `companies.series_per_product` numbers each product in its own series
  (`GOLD-RV-2026-27-0001`; `seriesFor`); Ledger's own entries stay shared. Numbers are labels — no report reads them
  (a test checks the statements are identical either way). GST invoice series per GSTIN come with the GST PR. Posted vouchers
  are never edited — cancel with a reason. A product's entry carries `source_product / source_type / source_id`, and
  `cancelBySource` undoes it. Never write to `vouchers` or `voucher_lines` anywhere else.
- Parties (Business Partners): `services/companies.ts`. GSTIN lives on each **address** (one party, several GSTINs),
  checked against the state code. A product's own record (Gold's flat, VendorGate's supplier) is
  `upsertExternalParty` keyed by `<product>:<type>` + its reference.
- Reports from posted vouchers plus opening balances only: `services/reports.ts` (trial balance, ledger with running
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
- App and start-up: `app.ts` (the kit's security headers, `no-store`, `/api/health` with a database check, error
  handler), `main.ts` (migrations, pg-boss jobs, listen). Deploy: `Dockerfile`, `railway.json`.

## Release 1 still to come (design doc order)
GST (from the ERP, with the fixes: GSTR-1 from the invoice's snapshotted GSTIN, GSTIN per address, one address model,
opening balance dates) and GST for associations (18% above ₹20 lakh turnover and ₹7,500 per member per month, on the
full amount); Gold posting by events; screens on `@integrata/ui` with the product switcher; migration and comparison
tool; the Park Avenue pilot.
