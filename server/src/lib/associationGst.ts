/**
 * GST on what a residential welfare association charges its members (Circular 109/28/2019-GST, entry 77(c) of
 * notification 12/2017-Central Tax (Rate)):
 * - an association whose aggregate turnover in the financial year is within ₹20 lakh needs no registration and
 *   charges no GST, whatever a member pays;
 * - a registered association: maintenance up to ₹7,500 per month per member is exempt; above it, GST at 18% is due
 *   on the **whole** amount, not the part above ₹7,500 (₹9,000 → ₹1,620 GST);
 * - the limit is per residential apartment: a member owning two apartments has a ₹7,500 limit for each;
 * - property tax, water tax, electricity and similar charges collected for an authority are not the association's
 *   supply: they are left out of the test and carry no GST (lines marked `passThrough`).
 * A bill for several months is tested on its monthly amount (₹22,500 for a quarter = ₹7,500 a month: exempt).
 * Limits and rate are company settings dated from when they apply (services/settings.ts).
 */
import { onDate, limitPaise, type Resolved } from '../services/settings.js';
import { fromPaise } from './money.js';

export interface MemberCharge {
  /** Maintenance for one apartment, in paise, for the months it covers. Pass-through charges are not included. */
  maintenancePaise: number;
  months: number;
  date: string;
}

export interface Decision {
  taxability: 'TAXABLE' | 'EXEMPT';
  rate: string;
  monthlyPaise: number;
  limitPaise: number;
  rule: string;
}

export function decideMemberCharge(s: Resolved, c: MemberCharge): Decision {
  if (!Number.isInteger(c.months) || c.months < 1 || c.months > 12) throw new Error('A member charge covers 1 to 12 months');
  const limit = limitPaise(s.association.maintenanceLimit, c.date);
  const monthly = Math.round(c.maintenancePaise / c.months);
  if (monthly <= limit) {
    return { taxability: 'EXEMPT', rate: '0', monthlyPaise: monthly, limitPaise: limit,
      rule: `Exempt: ₹${fromPaise(monthly)} a month per apartment is within ₹${fromPaise(limit)} (entry 77(c), Circular 109/28/2019)` };
  }
  const rate = onDate(s.association.rate, c.date);
  return { taxability: 'TAXABLE', rate, monthlyPaise: monthly, limitPaise: limit,
    rule: `Taxable at ${rate}% on the whole amount: ₹${fromPaise(monthly)} a month per apartment is above ₹${fromPaise(limit)} (Circular 109/28/2019)` };
}
