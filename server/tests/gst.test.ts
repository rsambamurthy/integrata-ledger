import { describe, expect, it } from 'vitest';
import { decideMemberCharge } from '../src/lib/associationGst.js';
import { docNumberProblem, gstinProblem, splitTax, taxOn } from '../src/lib/gst.js';
import { toPaise } from '../src/lib/money.js';
import { eq } from 'drizzle-orm';
import { db, schema } from '../src/db/index.js';
import { createParty } from '../src/services/companies.js';
import { associationStatus } from '../src/services/gst/association.js';
import { addRegistration, cancelTaxDocument, createTaxDocument, type TaxDocumentInput } from '../src/services/gst/documents.js';
import { gstr1, gstr3b, setOff } from '../src/services/gst/returns.js';
import { DEFAULTS, settingsOf } from '../src/services/settings.js';
import { getVoucher } from '../src/services/vouchers.js';
import { company, cr, dr, gstinFor, newPan, post } from './helpers.js';

const fails = async (p: Promise<unknown>, code: string) => { await expect(p).rejects.toMatchObject({ code }); };

/** A trading company registered in Tamil Nadu, with customers in Tamil Nadu and Karnataka, an unregistered buyer and a supplier. */
async function trader() {
  const pan = newPan();
  const c = await company('MSME_TRADING', { pan, stateCode: '33' });
  const reg = await addRegistration(c.id, { gstin: gstinFor('33', pan), code: 'TN', name: 'Chennai', registeredFrom: '2020-04-01' });
  const local = await createParty(c.id, { kind: 'CUSTOMER', name: 'Anna Traders', partyTypeId: c.type('Customers'), addresses: [{ gstin: gstinFor('33', newPan()) }] });
  const kaPan = newPan();
  const karnataka = await createParty(c.id, { kind: 'CUSTOMER', name: 'Bangalore Mills', partyTypeId: c.type('Customers'), addresses: [{ gstin: gstinFor('29', kaPan) }] });
  const consumer = await createParty(c.id, { kind: 'CUSTOMER', name: 'Walk-in, Kerala', partyTypeId: c.type('Customers'), addresses: [{ stateCode: '32' }] });
  const supplier = await createParty(c.id, { kind: 'SUPPLIER', name: 'Coimbatore Steel', partyTypeId: c.type('Suppliers'), addresses: [{ gstin: gstinFor('33', newPan()) }] });
  const transporter = await createParty(c.id, { kind: 'SUPPLIER', name: 'Road Carriers (GTA)', partyTypeId: c.type('Suppliers'), addresses: [{ stateCode: '33' }] });
  return { c, reg, local, karnataka, kaPan, consumer, supplier, transporter };
}
const sale = (t: Awaited<ReturnType<typeof trader>>, partyId: string, date: string, taxable: string, rate = '18', extra: Partial<TaxDocumentInput> = {}): TaxDocumentInput => ({
  direction: 'SALE', date, partyId, lines: [{ description: 'Pumps', hsnSac: '8413', uom: 'NOS', quantity: '2', rate, taxableValue: taxable, accountId: t.c.acc('4001') }], ...extra,
});

describe('GST rules', () => {
  it('checks GSTINs to the check digit and document numbers to 16 characters', () => {
    const g = gstinFor('33', 'AAACA1234A');
    expect(gstinProblem(g)).toBeNull();
    expect(gstinProblem(g.slice(0, 14) + (g[14] === 'A' ? 'B' : 'A'))).toMatch(/check digit/);
    expect(gstinProblem('99AAACA1234A1ZX')).toMatch(/state code/);
    expect(docNumberProblem('TNI/2627/00001')).toBeNull();
    expect(docNumberProblem('INVOICE/2026-27/00001')).toMatch(/16/);
    expect(docNumberProblem('INV 1')).toMatch(/letters/);
  });

  it('works out tax in paise and splits it so CGST + SGST is always the tax', () => {
    expect(taxOn(toPaise('1000.00'), '18')).toBe(18000);
    expect(taxOn(toPaise('0.03'), '18')).toBe(1);
    expect(taxOn(toPaise('333.33'), '0.25')).toBe(83);
    expect(splitTax(1, false)).toEqual({ cgst: 0, sgst: 1, igst: 0 });
    expect(splitTax(18001, false)).toEqual({ cgst: 9000, sgst: 9001, igst: 0 });
    expect(splitTax(18001, true)).toEqual({ cgst: 0, sgst: 0, igst: 18001 });
  });

  it('sets off credit in the rule 88A order, never CGST against SGST', () => {
    const r = setOff({ igst: 10000, cgst: 5000, sgst: 5000, cess: 0 }, { igst: 12000, cgst: 0, sgst: 1000, cess: 0 });
    expect(r.used.igst).toEqual({ igst: 10000, cgst: 2000, sgst: 0 });
    expect(r.cash).toEqual({ igst: 0, cgst: 3000, sgst: 4000, cess: 0 });
    const s = setOff({ igst: 0, cgst: 1000, sgst: 1000, cess: 0 }, { igst: 0, cgst: 3000, sgst: 0, cess: 0 });
    expect(s.cash).toEqual({ igst: 0, cgst: 0, sgst: 1000, cess: 0 });
    expect(s.carriedForward.cgst).toBe(2000);
  });
});

describe('GST documents', () => {
  it('raises an intra-state invoice: CGST + SGST, our number for the GSTIN, its voucher posted', async () => {
    const t = await trader();
    const doc = await createTaxDocument(t.c.id, sale(t, t.local.id, '2026-05-10', '10000'));
    expect(doc.number).toBe('TNI/2627/00001');
    expect([doc.cgst.amount, doc.sgst.amount, doc.igst.amount, doc.total.amount]).toEqual(['900.00', '900.00', '0.00', '11800.00']);
    const v = await getVoucher(t.c.id, doc.voucherId);
    expect(v.number).toBe('TNI/2627/00001');
    expect(v.type).toBe('SI');
    const line = (code: string) => v.lines.find((l) => l.accountId === t.c.acc(code));
    expect(line('1100')).toMatchObject({ debit: '11800.00', partyId: t.local.id });
    expect(line('4001')).toMatchObject({ credit: '10000.00' });
    expect(line('2301')).toMatchObject({ credit: '900.00' });
    expect(line('2302')).toMatchObject({ credit: '900.00' });
    const next = await createTaxDocument(t.c.id, sale(t, t.local.id, '2026-05-11', '100'));
    expect(next.number).toBe('TNI/2627/00002');
  });

  it('charges IGST across states, and never guesses a missing place of supply', async () => {
    const t = await trader();
    const doc = await createTaxDocument(t.c.id, sale(t, t.karnataka.id, '2026-05-10', '10000', '12'));
    expect([doc.igst.amount, doc.cgst.amount, doc.placeOfSupply]).toEqual(['1200.00', '0.00', '29']);
    const nowhere = await createParty(t.c.id, { kind: 'CUSTOMER', name: 'No address', partyTypeId: t.c.type('Customers') });
    await fails(createTaxDocument(t.c.id, sale(t, nowhere.id, '2026-05-10', '100')), 'INVALID_DOCUMENT');
    const ok = await createTaxDocument(t.c.id, sale(t, nowhere.id, '2026-05-10', '100', '18', { placeOfSupply: '33' }));
    expect(ok.cgst.amount).toBe('9.00');
  });

  it('keeps what was true on the day: correcting a GSTIN later does not restate GSTR-1', async () => {
    const t = await trader();
    const before = gstinFor('29', t.kaPan);
    await createTaxDocument(t.c.id, sale(t, t.karnataka.id, '2026-06-05', '5000'));
    // A user corrects the party afterwards (the masters change; the filed return must not).
    await db.update(schema.parties).set({ name: 'Bangalore Mills Pvt Ltd' }).where(eq(schema.parties.id, t.karnataka.id));
    await db.update(schema.partyAddresses).set({ gstin: gstinFor('29', newPan()) }).where(eq(schema.partyAddresses.partyId, t.karnataka.id));
    const r = await gstr1(t.c.id, t.reg.gstin, '2026-06-01', '2026-06-30');
    expect(r.b2b).toHaveLength(1);
    expect(r.b2b[0]).toMatchObject({ gstin: before, receiverName: 'Bangalore Mills' });
  });

  it('puts large inter-state sales to unregistered buyers in B2CL from the limit in force on the date', async () => {
    const t = await trader();
    await createTaxDocument(t.c.id, sale(t, t.consumer.id, '2024-07-15', '150000'));
    await createTaxDocument(t.c.id, sale(t, t.consumer.id, '2024-08-15', '150000'));
    await createTaxDocument(t.c.id, sale(t, t.consumer.id, '2024-08-16', '50000'));
    const july = await gstr1(t.c.id, t.reg.gstin, '2024-07-01', '2024-07-31');
    expect([july.b2cl.length, july.b2cs.length]).toEqual([0, 1]);
    const aug = await gstr1(t.c.id, t.reg.gstin, '2024-08-01', '2024-08-31');
    expect(aug.b2cl).toHaveLength(1);
    expect(aug.b2cs[0]).toMatchObject({ placeOfSupply: '32', supply: 'INTER', taxableValue: { amount: '50000.00' } });
  });

  it('a credit note reduces GSTR-3B and is listed against its invoice', async () => {
    const t = await trader();
    const inv = await createTaxDocument(t.c.id, sale(t, t.local.id, '2026-07-01', '20000'));
    const cn = await createTaxDocument(t.c.id, sale(t, t.local.id, '2026-07-20', '5000', '18', { kind: 'CREDIT_NOTE', original: { number: inv.number, date: inv.date } }));
    expect(cn.number).toBe('TNC/2627/00001');
    const v = await getVoucher(t.c.id, cn.voucherId);
    expect(v.lines.find((l) => l.accountId === t.c.acc('1100'))).toMatchObject({ credit: '5900.00' });
    const r1 = await gstr1(t.c.id, t.reg.gstin, '2026-07-01', '2026-07-31');
    expect(r1.cdnr[0]).toMatchObject({ noteNumber: cn.number, originalNumber: inv.number, noteType: 'C' });
    const r3 = await gstr3b(t.c.id, t.reg.gstin, '2026-07-01', '2026-07-31');
    expect(r3.outward['3.1a']).toMatchObject({ taxableValue: { amount: '15000.00' }, cgst: { amount: '1350.00' } });
  });

  it('claims input credit on purchases, pays reverse charge in cash, and refuses the same bill twice', async () => {
    const t = await trader();
    await createTaxDocument(t.c.id, sale(t, t.karnataka.id, '2026-08-02', '100000'));
    const bill = await createTaxDocument(t.c.id, { direction: 'PURCHASE', number: 'CS/889', date: '2026-08-03', partyId: t.supplier.id,
      lines: [{ description: 'Steel', hsnSac: '7208', rate: '18', taxableValue: '50000', accountId: t.c.acc('5001') }] });
    const bv = await getVoucher(t.c.id, bill.voucherId);
    expect(bv.number).toMatch(/^PI-2026-27-/);
    expect(bv.lines.find((l) => l.accountId === t.c.acc('2100'))).toMatchObject({ credit: '59000.00', partyId: t.supplier.id });
    await expect(createTaxDocument(t.c.id, { direction: 'PURCHASE', number: 'CS/889', date: '2026-08-04', partyId: t.supplier.id,
      lines: [{ description: 'Steel', rate: '18', taxableValue: '1', accountId: t.c.acc('5001') }] })).rejects.toMatchObject({ code: 'DUPLICATE_NUMBER', status: 409 });
    const gta = await createTaxDocument(t.c.id, { direction: 'PURCHASE', number: 'RC-12', date: '2026-08-05', partyId: t.transporter.id, reverseCharge: true,
      lines: [{ description: 'Freight', hsnSac: '9965', rate: '5', taxableValue: '10000', accountId: t.c.acc('5006') }] });
    const gv = await getVoucher(t.c.id, gta.voucherId);
    expect(gv.lines.find((l) => l.accountId === t.c.acc('2100'))).toMatchObject({ credit: '10000.00' });
    expect(gv.lines.find((l) => l.accountId === t.c.acc('2311'))).toMatchObject({ credit: '250.00' });
    const r = await gstr3b(t.c.id, t.reg.gstin, '2026-08-01', '2026-08-31');
    expect(r.outward['3.1a'].igst.amount).toBe('18000.00');
    expect(r.outward['3.1d']).toMatchObject({ taxableValue: { amount: '10000.00' }, cgst: { amount: '250.00' } });
    expect(r.itc['4A5']).toMatchObject({ cgst: { amount: '4500.00' }, sgst: { amount: '4500.00' } });
    expect(r.itc['4A3'].cgst.amount).toBe('250.00');
    // IGST 18,000 owed; CGST credit 4,750 and SGST credit 4,750 go against it; 8,500 in cash, plus 500 reverse charge.
    expect(r.payment.cash.igst.amount).toBe('8500.00');
    expect(r.payment.totalCash.amount).toBe('9000.00');
  });

  it('answers the same Idempotency-Key with the first document, and lists cancelled ones in table 13', async () => {
    const t = await trader();
    const a = await createTaxDocument(t.c.id, sale(t, t.local.id, '2026-09-01', '100'), { idempotencyKey: 'erp:inv-1' });
    const b = await createTaxDocument(t.c.id, sale(t, t.local.id, '2026-09-01', '100'), { idempotencyKey: 'erp:inv-1' });
    expect(b.id).toBe(a.id);
    expect(b.replayed).toBe(true);
    await createTaxDocument(t.c.id, sale(t, t.local.id, '2026-09-02', '200'));
    await cancelTaxDocument(t.c.id, a.id, 'Raised in error', 'test');
    const r = await gstr1(t.c.id, t.reg.gstin, '2026-09-01', '2026-09-30');
    expect(r.b2b).toHaveLength(1);
    expect(r.documents).toEqual([{ kind: 'INVOICE', from: 'TNI/2627/00001', to: 'TNI/2627/00002', total: 2, cancelled: 1, issued: 1 }]);
  });

  it('refuses a GSTIN that is not for the company\'s PAN', async () => {
    const t = await trader();
    await fails(addRegistration(t.c.id, { gstin: gstinFor('29', newPan()), name: 'Bangalore', registeredFrom: '2024-04-01' }), 'GSTIN_PAN');
  });
});

describe('GST for associations (Circular 109/28/2019)', () => {
  const rule = async () => settingsOf((await company()).id);

  it('exempts up to ₹7,500 a month per apartment and taxes the whole amount above it', async () => {
    const s = await rule();
    expect(decideMemberCharge(s, { maintenancePaise: toPaise('7500'), months: 1, date: '2026-06-01' }).taxability).toBe('EXEMPT');
    const d = decideMemberCharge(s, { maintenancePaise: toPaise('9000'), months: 1, date: '2026-06-01' });
    expect([d.taxability, d.rate]).toEqual(['TAXABLE', '18']);
    expect(taxOn(toPaise('9000'), d.rate)).toBe(toPaise('1620'));
    expect(decideMemberCharge(s, { maintenancePaise: toPaise('22500'), months: 3, date: '2026-06-01' }).taxability).toBe('EXEMPT');
    expect(decideMemberCharge(s, { maintenancePaise: toPaise('7000'), months: 1, date: '2017-12-01' }).taxability).toBe('TAXABLE');
    expect(DEFAULTS.association.maintenanceLimit.at(-1)).toEqual({ from: '2018-01-25', value: '7500.00' });
  });

  it("a registered association's bill: 18% on maintenance above the limit, pass-through charges left out", async () => {
    const pan = newPan('A');
    const c = await company('ASSOCIATION', { pan, stateCode: '33' });
    const reg = await addRegistration(c.id, { gstin: gstinFor('33', pan), code: 'PA', name: 'Park Avenue', registeredFrom: '2025-04-01' });
    const big = await createParty(c.id, { kind: 'UNIT', name: 'A-101 (penthouse)', partyTypeId: c.type('Units'), addresses: [{ stateCode: '33' }] });
    const small = await createParty(c.id, { kind: 'UNIT', name: 'B-202', partyTypeId: c.type('Units'), addresses: [{ stateCode: '33' }] });
    const bill = (partyId: string, amount: string) => createTaxDocument(c.id, { direction: 'SALE', date: '2026-06-01', partyId, lines: [
      { description: 'Maintenance June 2026', hsnSac: '9995', taxableValue: amount, accountId: c.acc('3001'), memberCharge: { months: 1 } },
      { description: 'Electricity recharge (EB)', taxability: 'NOT_SUPPLY', taxableValue: '1200', accountId: c.acc('3002') },
    ] });
    const a = await bill(big.id, '9000');
    expect([a.cgst.amount, a.sgst.amount, a.total.amount]).toEqual(['810.00', '810.00', '11820.00']);
    expect(a.lines[0].rule).toMatch(/whole amount/);
    const v = await getVoucher(c.id, a.voucherId);
    expect(v.lines.find((l) => l.accountId === c.acc('1004'))).toMatchObject({ debit: '11820.00', partyId: big.id });
    expect(v.lines.find((l) => l.accountId === c.acc('2005'))).toMatchObject({ credit: '810.00' });
    const b = await bill(small.id, '6000');
    expect([b.lines[0].taxability, b.total.amount]).toEqual(['EXEMPT', '7200.00']);
    const r = await gstr1(c.id, reg.gstin, '2026-06-01', '2026-06-30');
    expect(r.b2cs).toEqual([expect.objectContaining({ placeOfSupply: '33', rate: 18, taxableValue: { amount: '9000.00', currency: 'INR' } })]);
    expect(r.nilExemptNonGst).toEqual([{ supply: 'INTRA_UNREGISTERED', nilRated: { amount: '0.00', currency: 'INR' }, exempt: { amount: '6000.00', currency: 'INR' }, nonGst: { amount: '0.00', currency: 'INR' } }]);
    expect(r.hsn.b2c.reduce((s, h) => s + toPaise(h.taxableValue.amount), 0)).toBe(toPaise('15000'));
  });

  it('an association within ₹20 lakh charges no GST and cannot raise a tax invoice', async () => {
    const c = await company('ASSOCIATION');
    const unit = await createParty(c.id, { kind: 'UNIT', name: 'C-303', partyTypeId: c.type('Units') });
    await fails(createTaxDocument(c.id, { direction: 'SALE', date: '2026-06-01', partyId: unit.id, placeOfSupply: '33', lines: [{ description: 'Maintenance', taxableValue: '9000', accountId: c.acc('3001'), memberCharge: { months: 1 } }] }), 'NOT_REGISTERED');
    await post(c.id, 'SI', '2026-06-01', [dr(c.acc('1004'), '108000', unit.id), cr(c.acc('3001'), '108000')]);
    const s = await associationStatus(c.id, '2026-27');
    expect(s.status).toBe('NOT_REQUIRED');
    expect(s.apartmentsAboveLimit).toHaveLength(1);
  });

  it('needs registration only when turnover is above ₹20 lakh and some apartment pays above the limit', async () => {
    const make = async (monthly: number) => {
      const c = await company('ASSOCIATION');
      for (let i = 1; i <= 25; i++) {
        const u = await createParty(c.id, { kind: 'UNIT', name: `Flat ${i}`, partyTypeId: c.type('Units') });
        await post(c.id, 'SI', '2026-04-01', [dr(c.acc('1004'), String(monthly * 12), u.id), cr(c.acc('3001'), String(monthly * 12))]);
      }
      return associationStatus(c.id, '2026-27');
    };
    const over = await make(8000);
    expect([over.status, over.turnover.amount, over.apartmentsAboveLimit.length]).toEqual(['REGISTRATION_NEEDED', '2400000.00', 25]);
    const exempt = await make(7000);
    expect([exempt.status, exempt.apartmentsAboveLimit.length]).toEqual(['ONLY_EXEMPT', 0]);
  });
});

