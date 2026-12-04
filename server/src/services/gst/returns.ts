/**
 * GSTR-1 and GSTR-3B for one GSTIN and period, read **only** from the documents' own copies (tax_documents and their
 * lines) — never from parties or items — so a return already filed never changes when a master is corrected.
 * Cancelled documents count only in table 13 (documents issued). Lines that are not a supply (collected for others)
 * are left out. Credit notes reduce, debit notes add.
 *
 * GSTR-1 tables: 4 B2B (incl. SEZ and reverse charge), 5 B2CL (inter-state to unregistered above the limit in force
 * on the invoice date: ₹2.5 lakh, ₹1 lakh from 1 Aug 2024 — a dated setting), 6A exports, 7 B2CS (others, by place of
 * supply and rate; unregistered notes below the limit adjust it), 8 nil / exempt / non-GST, 9B credit / debit notes
 * (registered: CDNR; unregistered on B2CL or exports: CDNUR), 12 HSN split B2B / B2C, 13 documents issued.
 *
 * GSTR-3B: 3.1(a) to (e), 4A(3) and 4A(5) input tax credit, and an indicative payment worked out with the set-off
 * order of rule 88A (IGST credit first, then CGST and SGST; CGST and SGST never against each other); reverse-charge
 * tax is paid in cash. The payment figure is a guide for the accountant, not a filing.
 */
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import { HttpError } from '@integrata/server-kit';
import { db, schema } from '../../db/index.js';
import { isDate } from '../../lib/fy.js';
import { isInterState } from '../../lib/gst.js';
import { money, toPaise } from '../../lib/money.js';
import { limitPaise, settingsOf } from '../settings.js';

const { taxDocuments, taxDocumentLines } = schema;
type H = { taxable: number; cgst: number; sgst: number; igst: number; cess: number };
const zero = (): H => ({ taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0 });
const add = (a: H, b: H, sign = 1) => { for (const k of Object.keys(a) as (keyof H)[]) a[k] += sign * b[k]; return a; };
const out = (h: H) => ({ taxableValue: money(h.taxable), cgst: money(h.cgst), sgst: money(h.sgst), igst: money(h.igst), cess: money(h.cess) });

async function load(companyId: string, gstin: string, from: string, to: string, direction: 'SALE' | 'PURCHASE') {
  if (!isDate(from) || !isDate(to) || from > to) throw new HttpError(400, 'Give from and to as YYYY-MM-DD, from on or before to', undefined, 'INVALID_PERIOD');
  const docs = await db.select().from(taxDocuments).where(and(
    eq(taxDocuments.companyId, companyId), eq(taxDocuments.ourGstin, gstin), eq(taxDocuments.direction, direction),
    gte(taxDocuments.date, from), lte(taxDocuments.date, to),
  )).orderBy(asc(taxDocuments.date), asc(taxDocuments.number));
  const ids = docs.map((d) => d.id);
  const lines = ids.length ? await db.select().from(taxDocumentLines).where(inArray(taxDocumentLines.documentId, ids)).orderBy(asc(taxDocumentLines.lineNo)) : [];
  return docs.map((d) => ({
    ...d,
    sign: d.kind === 'CREDIT_NOTE' ? -1 : 1,
    lines: lines.filter((l) => l.documentId === d.id).map((l) => ({
      ...l, h: { taxable: toPaise(l.taxableValue), cgst: toPaise(l.cgst), sgst: toPaise(l.sgst), igst: toPaise(l.igst), cess: toPaise(l.cess) } as H,
    })),
  }));
}

/** Taxable lines of a document grouped by rate (each row of a GSTR-1 table is one document and one rate). */
function byRate(lines: { taxability: string; rate: string; h: H }[]) {
  const m = new Map<string, H>();
  for (const l of lines) if (l.taxability === 'TAXABLE') m.set(l.rate, add(m.get(l.rate) ?? zero(), l.h));
  return [...m.entries()].map(([rate, h]) => ({ rate: Number(rate), h }));
}

export async function gstr1(companyId: string, gstin: string, from: string, to: string) {
  const s = await settingsOf(companyId);
  const docs = await load(companyId, gstin, from, to, 'SALE');
  const posted = docs.filter((d) => d.status === 'POSTED');
  const b2b: object[] = [], b2cl: object[] = [], exp: object[] = [], cdnr: object[] = [], cdnur: object[] = [];
  const b2cs = new Map<string, { placeOfSupply: string; rate: number; supply: 'INTRA' | 'INTER'; h: H }>();
  const nil = new Map<string, { nil: number; exempt: number; nonGst: number }>();
  const hsn = { b2b: new Map<string, { hsnSac: string; description: string; uom: string; rate: number; quantity: number; h: H }>(), b2c: new Map<string, { hsnSac: string; description: string; uom: string; rate: number; quantity: number; h: H }>() };

  for (const d of posted) {
    const inter = isInterState(d.ourStateCode, d.placeOfSupply, d.supplyType);
    const value = toPaise(d.total);
    const limit = limitPaise(s.gst.b2clLimit, d.date);
    const base = { number: d.number, date: d.date, value: money(value), placeOfSupply: d.placeOfSupply };
    const exportish = d.supplyType.startsWith('EXPORT');
    const sez = d.supplyType.startsWith('SEZ');
    const reportable = d.lines.filter((l) => l.taxability !== 'NOT_SUPPLY');

    if (d.kind === 'INVOICE') {
      for (const { rate, h } of byRate(reportable)) {
        if (exportish) exp.push({ ...base, type: d.supplyType === 'EXPORT_WPAY' ? 'WPAY' : 'WOPAY', ...(d.exportDetails as object ?? {}), rate, taxableValue: money(h.taxable), igst: money(h.igst), cess: money(h.cess) });
        else if (d.partyGstin) b2b.push({ ...base, gstin: d.partyGstin, receiverName: d.partyName, reverseCharge: d.reverseCharge, invoiceType: sez ? (d.supplyType === 'SEZ_WPAY' ? 'SEZ_WPAY' : 'SEZ_WOPAY') : 'REGULAR', rate, ...out(h) });
        else if (inter && value > limit) b2cl.push({ ...base, rate, taxableValue: money(h.taxable), igst: money(h.igst), cess: money(h.cess) });
        else {
          const k = `${d.placeOfSupply}|${rate}|${inter}`;
          const row = b2cs.get(k) ?? { placeOfSupply: d.placeOfSupply, rate, supply: inter ? 'INTER' as const : 'INTRA' as const, h: zero() };
          add(row.h, h); b2cs.set(k, row);
        }
      }
    } else {
      const note = { noteNumber: d.number, noteDate: d.date, noteType: d.kind === 'CREDIT_NOTE' ? 'C' : 'D', originalNumber: d.originalNumber, originalDate: d.originalDate, value: money(value), placeOfSupply: d.placeOfSupply };
      for (const { rate, h } of byRate(reportable)) {
        if (d.partyGstin) cdnr.push({ ...note, gstin: d.partyGstin, receiverName: d.partyName, reverseCharge: d.reverseCharge, rate, ...out(h) });
        else if (exportish) cdnur.push({ ...note, type: d.supplyType === 'EXPORT_WPAY' ? 'EXPWP' : 'EXPWOP', rate, ...out(h) });
        else if (inter && value > limit) cdnur.push({ ...note, type: 'B2CL', rate, ...out(h) });
        else {
          const k = `${d.placeOfSupply}|${rate}|${inter}`;
          const row = b2cs.get(k) ?? { placeOfSupply: d.placeOfSupply, rate, supply: inter ? 'INTER' as const : 'INTRA' as const, h: zero() };
          add(row.h, h, d.sign); b2cs.set(k, row);
        }
      }
    }

    // Table 8: nil-rated, exempt and non-GST, by inter / intra and registered / unregistered.
    for (const l of reportable) {
      if (l.taxability === 'TAXABLE') continue;
      const k = `${inter ? 'INTER' : 'INTRA'}_${d.partyGstin ? 'REGISTERED' : 'UNREGISTERED'}`;
      const row = nil.get(k) ?? { nil: 0, exempt: 0, nonGst: 0 };
      const f = l.taxability === 'NIL_RATED' ? 'nil' : l.taxability === 'EXEMPT' ? 'exempt' : 'nonGst';
      row[f] += d.sign * l.h.taxable; nil.set(k, row);
    }

    // Table 12: HSN summary, B2B and B2C apart (from April 2025).
    const book = d.partyGstin ? hsn.b2b : hsn.b2c;
    for (const l of reportable) {
      const code = l.hsnSac ?? 'NA';
      const k = `${code}|${l.rate}|${l.uom ?? ''}`;
      const row = book.get(k) ?? { hsnSac: code, description: l.description, uom: l.uom ?? 'OTH', rate: Number(l.rate), quantity: 0, h: zero() };
      row.quantity += d.sign * Number(l.quantity ?? 0);
      add(row.h, l.h, d.sign); book.set(k, row);
    }
  }

  // Table 13: documents issued, by kind and series (the number without its running digits), cancelled included.
  const series = new Map<string, { kind: string; numbers: string[]; cancelled: number }>();
  for (const d of docs) {
    const k = `${d.kind}|${d.number.replace(/\d+$/, '')}`;
    const row = series.get(k) ?? { kind: d.kind, numbers: [], cancelled: 0 };
    row.numbers.push(d.number); if (d.status === 'CANCELLED') row.cancelled += 1; series.set(k, row);
  }
  const documents = [...series.values()].map((r) => {
    const sorted = [...r.numbers].sort();
    return { kind: r.kind, from: sorted[0], to: sorted.at(-1), total: r.numbers.length, cancelled: r.cancelled, issued: r.numbers.length - r.cancelled };
  });

  const hsnRows = (m: typeof hsn.b2b) => [...m.values()].sort((a, b) => a.hsnSac.localeCompare(b.hsnSac) || a.rate - b.rate)
    .map((r) => ({ hsnSac: r.hsnSac, description: r.description, uom: r.uom, rate: r.rate, quantity: Math.round(r.quantity * 1000) / 1000, ...out(r.h) }));
  return {
    gstin, from, to,
    b2b, b2cl, exports: exp,
    b2cs: [...b2cs.values()].sort((a, b) => a.placeOfSupply.localeCompare(b.placeOfSupply) || a.rate - b.rate).map((r) => ({ placeOfSupply: r.placeOfSupply, rate: r.rate, supply: r.supply, ...out(r.h) })),
    nilExemptNonGst: [...nil.entries()].map(([k, v]) => ({ supply: k, nilRated: money(v.nil), exempt: money(v.exempt), nonGst: money(v.nonGst) })),
    cdnr, cdnur,
    hsn: { b2b: hsnRows(hsn.b2b), b2c: hsnRows(hsn.b2c) },
    documents,
  };
}

/** Rule 88A set-off of input tax credit against output tax, then cash. All paise. */
export function setOff(liability: { cgst: number; sgst: number; igst: number; cess: number }, credit: { cgst: number; sgst: number; igst: number; cess: number }) {
  const L = { ...liability }, C = { ...credit };
  const use = (from: keyof typeof C, to: keyof typeof L) => { const x = Math.min(C[from], L[to]); C[from] -= x; L[to] -= x; return x; };
  const used = { igst: { igst: 0, cgst: 0, sgst: 0 }, cgst: { cgst: 0, igst: 0 }, sgst: { sgst: 0, igst: 0 }, cess: { cess: 0 } };
  // IGST credit first: against IGST, then where CGST / SGST credit falls short, then whatever is left.
  used.igst.igst = use('igst', 'igst');
  const shortC = Math.max(0, L.cgst - C.cgst), shortS = Math.max(0, L.sgst - C.sgst);
  used.igst.cgst = Math.min(C.igst, shortC); C.igst -= used.igst.cgst; L.cgst -= used.igst.cgst;
  used.igst.sgst = Math.min(C.igst, shortS); C.igst -= used.igst.sgst; L.sgst -= used.igst.sgst;
  used.igst.cgst += use('igst', 'cgst'); used.igst.sgst += use('igst', 'sgst');
  // Then CGST credit against CGST, then IGST; SGST credit against SGST, then IGST.
  used.cgst.cgst = use('cgst', 'cgst'); used.cgst.igst = use('cgst', 'igst');
  used.sgst.sgst = use('sgst', 'sgst'); used.sgst.igst = use('sgst', 'igst');
  used.cess.cess = use('cess', 'cess');
  return { used, cash: L, carriedForward: C };
}

export async function gstr3b(companyId: string, gstin: string, from: string, to: string) {
  const [sales, purchases] = await Promise.all([load(companyId, gstin, from, to, 'SALE'), load(companyId, gstin, from, to, 'PURCHASE')]);
  const a = zero(), bz = zero(), c = zero(), d = zero(), e = zero(), itcRcm = zero(), itcOther = zero();
  for (const doc of sales.filter((x) => x.status === 'POSTED')) {
    const zeroRated = doc.supplyType !== 'REGULAR';
    for (const l of doc.lines) {
      if (l.taxability === 'NOT_SUPPLY') continue;
      if (l.taxability === 'TAXABLE' && !zeroRated && !doc.reverseCharge) add(a, l.h, doc.sign);
      else if (l.taxability === 'TAXABLE' && zeroRated) add(bz, l.h, doc.sign);
      else if (l.taxability === 'EXEMPT' || l.taxability === 'NIL_RATED') add(c, l.h, doc.sign);
      else if (l.taxability === 'NON_GST') add(e, l.h, doc.sign);
    }
  }
  for (const doc of purchases.filter((x) => x.status === 'POSTED')) {
    for (const l of doc.lines) {
      if (l.taxability !== 'TAXABLE') continue;
      if (doc.reverseCharge) add(d, l.h, doc.sign);
      if (!l.itcEligible) continue;
      add(doc.reverseCharge ? itcRcm : itcOther, { ...l.h, taxable: 0 }, doc.sign);
    }
  }
  const pos = (n: number) => Math.max(0, n);
  const liability = { cgst: pos(a.cgst + bz.cgst), sgst: pos(a.sgst + bz.sgst), igst: pos(a.igst + bz.igst), cess: pos(a.cess + bz.cess) };
  const credit = { cgst: pos(itcRcm.cgst + itcOther.cgst), sgst: pos(itcRcm.sgst + itcOther.sgst), igst: pos(itcRcm.igst + itcOther.igst), cess: pos(itcRcm.cess + itcOther.cess) };
  const so = setOff(liability, credit);
  const tax = (h: H) => ({ cgst: money(h.cgst), sgst: money(h.sgst), igst: money(h.igst), cess: money(h.cess) });
  const heads = (x: { cgst: number; sgst: number; igst: number; cess: number }) => ({ cgst: money(x.cgst), sgst: money(x.sgst), igst: money(x.igst), cess: money(x.cess) });
  const cashTotal = so.cash.cgst + so.cash.sgst + so.cash.igst + so.cash.cess + d.cgst + d.sgst + d.igst + d.cess;
  return {
    gstin, from, to,
    outward: {
      '3.1a': { label: 'Outward taxable supplies (other than zero-rated, nil-rated and exempt)', ...out(a) },
      '3.1b': { label: 'Outward taxable supplies (zero-rated)', ...out(bz) },
      '3.1c': { label: 'Other outward supplies (nil-rated, exempt)', taxableValue: money(c.taxable) },
      '3.1d': { label: 'Inward supplies liable to reverse charge', ...out(d) },
      '3.1e': { label: 'Non-GST outward supplies', taxableValue: money(e.taxable) },
    },
    itc: {
      '4A3': { label: 'Inward supplies liable to reverse charge', ...tax(itcRcm) },
      '4A5': { label: 'All other ITC', ...tax(itcOther) },
    },
    payment: {
      note: 'Indicative: set-off by rule 88A; reverse-charge tax is paid in cash. Check before filing.',
      creditUsed: { igst: heads({ ...so.used.igst, cess: 0 }), cgst: { cgst: money(so.used.cgst.cgst), igst: money(so.used.cgst.igst) }, sgst: { sgst: money(so.used.sgst.sgst), igst: money(so.used.sgst.igst) }, cess: money(so.used.cess.cess) },
      cash: heads(so.cash),
      reverseChargeCash: heads(d),
      totalCash: money(cashTotal),
      creditCarriedForward: heads(so.carriedForward),
    },
  };
}
