// The ASSOCIATION chart keeps Ledger's GST heads in their own reserved block, away from the codes associations number
// their own heads with in Gold, and a product can't take one of Ledger's heads over.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db, schema } from '../src/db/index.js';
import { importAccounts } from '../src/services/migration.js';
import { GST_RESERVED, TEMPLATES } from '../src/services/templates.js';
import { company } from './helpers.js';

const OLD = ['1006', '1007', '1008', '2005', '2006', '2007', '2008', '2009', '2010'];
const chart = async (companyId: string) =>
  Object.fromEntries((await db.select().from(schema.accounts).where(eq(schema.accounts.companyId, companyId))).map((a) => [a.code, a]));

describe('association chart: GST heads', () => {
  it('a new association company has its GST heads in the reserved block only', async () => {
    const c = await company();
    const a = await chart(c.id);
    for (const code of OLD) expect(a[code], code).toBeUndefined();
    const g = TEMPLATES.ASSOCIATION.gst;
    for (const code of [...Object.values(g.output), ...Object.values(g.input), ...Object.values(g.reverseCharge)]) {
      expect(code).toMatch(GST_RESERVED);
      expect(a[code]).toMatchObject({ subType: 'GST', isSystem: true });
    }
  });

  it("a product can rename one of Ledger's heads, but not take over a GST head or change a head's kind", async () => {
    const c = await company();
    const r = await importAccounts(c.id, { accounts: [
      { code: '2004', name: 'Accounts Payables', type: 'LIABILITY' },
      { code: '2901', name: 'Pre-Paid Maintenance Charges', type: 'LIABILITY', subType: 'Current Liabilities' },
      { code: '1001', name: 'Cash', type: 'EXPENSE' },
      { code: '2005', name: 'Pre-Paid Maintenance Charges', type: 'LIABILITY', partyType: { name: 'Units', side: 'BOTH' } },
    ] }, 'test');
    expect(r.problems.map((p) => p.code)).toEqual(['2901', '1001']);
    expect(r.problems[0].message).toMatch(/2901 is Integrata Ledger's Output CGST; give Pre-Paid Maintenance Charges another code/);
    const a = await chart(c.id);
    expect(a['2004'].name).toBe('Accounts Payables');
    expect(a['2901']).toMatchObject({ name: 'Output CGST', subType: 'GST' });
    expect(a['1001']).toMatchObject({ name: 'Cash in Hand', type: 'ASSET' });
    expect(a['2005']).toMatchObject({ name: 'Pre-Paid Maintenance Charges', isSystem: false });
  });

  it('moves an existing company\'s GST heads: unused ones to the new codes, taken-over codes keep the product\'s account', async () => {
    const c = await company();
    // As companies were made before this change: GST heads at the old codes; Gold then took 2005 over (Park Avenue).
    await db.delete(schema.accounts).where(and(eq(schema.accounts.companyId, c.id), sql`${schema.accounts.code} ~ '^(19|29)'`));
    const old = [['1006', 'Input CGST', 'ASSET'], ['1007', 'Input SGST', 'ASSET'], ['1008', 'Input IGST', 'ASSET'],
      ['2005', 'Pre-Paid Maintenance Charges', 'LIABILITY'], ['2006', 'Output SGST', 'LIABILITY'], ['2007', 'Output IGST', 'LIABILITY'],
      ['2008', 'CGST Payable (Reverse Charge)', 'LIABILITY'], ['2009', 'SGST Payable (Reverse Charge)', 'LIABILITY'], ['2010', 'IGST Payable (Reverse Charge)', 'LIABILITY']] as const;
    await db.insert(schema.accounts).values(old.map(([code, name, type], i) => ({
      companyId: c.id, code, name, type, subType: code === '2005' ? 'Current Liabilities' : 'GST', isSystem: true, sortOrder: 100 + i,
    })));
    const file = readFileSync(path.resolve(import.meta.dirname, '../../drizzle/0006_association_gst_codes.sql'), 'utf8');
    for (const stmt of file.split('--> statement-breakpoint')) await db.execute(sql.raw(stmt));

    const a = await chart(c.id);
    expect(a['2005']).toMatchObject({ name: 'Pre-Paid Maintenance Charges', isSystem: false });
    expect(a['2901']).toMatchObject({ name: 'Output CGST', subType: 'GST', isSystem: true });
    for (const [from, to] of [['1006', '1901'], ['2006', '2902'], ['2010', '2913']]) {
      expect(a[from], from).toBeUndefined();
      expect(a[to], to).toMatchObject({ subType: 'GST', isSystem: true });
    }
  });
});
