/**
 * GST rules shared by documents, returns and the association rule. Amounts are paise (integers) throughout.
 *
 * Changes from the ERP's `discountGst.ts`:
 * - place of supply is required: the ERP fell back to CGST + SGST when a state was missing, which silently put an
 *   inter-state supply into the wrong tax heads. Ledger refuses instead.
 * - exports and SEZ supplies are always IGST (or zero-rated), whatever the states.
 * - the GSTIN check digit is verified, not just the pattern.
 */

/** GST state codes (the first two digits of a GSTIN); 96 and 97 are places of supply only. */
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '96': 'Foreign country', '97': 'Other territory',
};

export const isStateCode = (c: string | null | undefined) => !!c && c in GST_STATES;

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_SHAPE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** The GSTIN's check digit (15th character) from the first fourteen. */
export function gstinCheckDigit(first14: string) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

/** Why a GSTIN is wrong, or null when it is right. */
export function gstinProblem(gstin: string): string | null {
  const g = gstin.trim().toUpperCase();
  if (!GSTIN_SHAPE.test(g)) return 'A GSTIN is 15 characters: state code, PAN, entity number, Z and a check digit';
  if (!isStateCode(g.slice(0, 2)) || Number(g.slice(0, 2)) > 38) return `${g.slice(0, 2)} is not a GST state code`;
  if (gstinCheckDigit(g.slice(0, 14)) !== g[14]) return 'The GSTIN check digit is wrong; check it for a typing mistake';
  return null;
}

export const stateOfGstin = (gstin: string) => gstin.slice(0, 2);

/** GST document numbers: at most 16 characters, letters, digits, '/' and '-' (rule 46(b)). */
export function docNumberProblem(n: string): string | null {
  if (!n || n.length > 16) return 'A GST document number has 1 to 16 characters';
  if (!/^[A-Za-z0-9/-]+$/.test(n)) return "A GST document number takes letters, digits, '/' and '-' only";
  if (/^0+$/.test(n)) return 'A GST document number cannot be all zeros';
  return null;
}

/** A rate such as "18" or "0.25" in hundredths of a percent (1800, 25), so tax is worked out in integers. */
export function rateBasisPoints(rate: string | number) {
  const s = String(rate).trim();
  if (!/^\d{1,2}(\.\d{1,2})?$|^100(\.0{1,2})?$/.test(s)) throw new Error(`Rate ${s} is not a percentage with at most two decimals`);
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/** Tax on a taxable value (paise) at a rate, rounded to the nearest paisa (half up). */
export function taxOn(taxablePaise: number, rate: string | number) {
  const bp = BigInt(rateBasisPoints(rate));
  const t = BigInt(taxablePaise) * bp;
  return Number((t + 5000n) / 10000n);
}

/**
 * Inter-state (IGST) or intra-state (CGST + SGST). Exports and SEZ supplies are inter-state by law (IGST Act s.7(5)),
 * whatever the states.
 */
export function isInterState(supplierStateCode: string, placeOfSupply: string, supplyType: string = 'REGULAR') {
  if (supplyType !== 'REGULAR') return true;
  return supplierStateCode !== placeOfSupply;
}

/** Splits a line's tax into heads. Intra-state halves it, the odd paisa to SGST, so CGST + SGST is always the tax. */
export function splitTax(taxPaise: number, interState: boolean) {
  if (interState) return { cgst: 0, sgst: 0, igst: taxPaise };
  const cgst = Math.floor(taxPaise / 2);
  return { cgst, sgst: taxPaise - cgst, igst: 0 };
}

/** The financial year's short form used in document numbers: 2026-27 → 2627. */
export const fyShort = (fy: string) => `${fy.slice(2, 4)}${fy.slice(5, 7)}`;
