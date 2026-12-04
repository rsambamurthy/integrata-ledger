/** Test helpers: a fresh company per test, accounts by code, and quick vouchers. */
import { eq } from 'drizzle-orm';
import { db, schema } from '../src/db/index.js';
import { createCompany, createParty, listAccounts } from '../src/services/companies.js';
import { createVoucher, type LineInput, type VoucherType } from '../src/services/vouchers.js';

let n = 0;
export async function company(template: 'ASSOCIATION' | 'MSME_TRADING' = 'ASSOCIATION') {
  const c = await createCompany({ name: `Test ${template} ${++n} ${Date.now()}`, template } as Parameters<typeof createCompany>[0], 'test');
  const accs = await listAccounts(c.id);
  const acc = (code: string) => {
    const a = accs.find((x) => x.code === code);
    if (!a) throw new Error(`No account ${code} in ${template}`);
    return a.id;
  };
  const types = await db.select().from(schema.partyTypes).where(eq(schema.partyTypes.companyId, c.id));
  const type = (name: string) => types.find((t) => t.name === name)!.id;
  return { id: c.id, company: c, acc, type, accounts: accs };
}

export const party = (companyId: string, kind: 'CUSTOMER' | 'SUPPLIER' | 'BANK' | 'UNIT' | 'OTHER', name: string, partyTypeId?: string) =>
  createParty(companyId, { kind, name, partyTypeId } as Parameters<typeof createParty>[1], 'test');

export const dr = (accountId: string, amount: string | number, partyId?: string): LineInput => ({ accountId, debit: amount, partyId });
export const cr = (accountId: string, amount: string | number, partyId?: string): LineInput => ({ accountId, credit: amount, partyId });

export const post = (companyId: string, type: VoucherType, date: string, lines: LineInput[], extra: { idempotencyKey?: string; narration?: string } = {}) =>
  createVoucher(companyId, { type, date, narration: extra.narration ?? `${type} ${date}`, lines, post: true, idempotencyKey: extra.idempotencyKey }, 'test');
