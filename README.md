# Integrata Ledger

Double-entry books as an Integrata product: SmartAppt Gold's and the ERP's accounting merged into one ledger that Integrata products post into and that Indian MSMEs can use on their own.

Design: "Integrata Ledger — requirements and design".

## Run it

```bash
npm ci
createdb ledger_test   # or any Postgres; set DATABASE_URL
DATABASE_URL=postgres://… PLATFORM_TOKEN=<32+ chars> npm run dev   # migrations run on start, port 4100
npm test               # TEST_DATABASE_URL, default postgres://ledger:ledger@localhost:5432/ledger_test
```

Create a company and a product key with the platform token, then post with the key:

```bash
curl -X POST $URL/api/platform/companies -H "Authorization: Bearer $PLATFORM_TOKEN" \
  -H 'Content-Type: application/json' -d '{"name":"Park Avenue Owners Association","template":"ASSOCIATION"}'
curl -X POST $URL/api/platform/companies/<id>/api-keys -H "Authorization: Bearer $PLATFORM_TOKEN" \
  -H 'Content-Type: application/json' -d '{"name":"SmartAppt Gold","product":"gold"}'
```

API description: `/api/v1/openapi.json`. Working rules: `CLAUDE.md`.
