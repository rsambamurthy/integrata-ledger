/**
 * An association's GST position for a financial year, from its books (an association that is not registered posts
 * plain vouchers, so its tax documents can't tell). Two tests, both from Circular 109/28/2019:
 * - aggregate turnover: all income credited in the year (exempt charges included, as the law counts them);
 * - who pays above the monthly limit: each unit's charges in the year (debits to its dues account) ÷ months.
 * Registration (and GST) is needed only when turnover is above the limit **and** some apartment pays above the monthly
 * limit: an association making only exempt supplies needs no registration (CGST Act s.23(1)(a)). Indicative: the
 * treasurer and auditor decide.
 */
import { and, eq, lte, sql } from 'drizzle-orm';
import { HttpError } from '@integrata/server-kit';
import { db, schema } from '../../db/index.js';
import { yearBounds } from '../../lib/fy.js';
import { decideMemberCharge } from '../../lib/associationGst.js';
import { fromPaise, money, toPaise } from '../../lib/money.js';
import { limitPaise, settingsOf } from '../settings.js';

const { companies, gstRegistrations } = schema;

export async function associationStatus(companyId: string, fy: string) {
  const company = await db.query.companies.findFirst({ where: eq(companies.id, companyId) });
  if (!company) throw new HttpError(404, 'Company not found', undefined, 'NOT_FOUND');
  if (company.kind !== 'ASSOCIATION') throw new HttpError(422, 'This is for associations', undefined, 'NOT_ASSOCIATION');
  const { from, to } = yearBounds(fy, company.fyStartMonth);
  const s = await settingsOf(companyId);

  const income = await db.execute(sql`
    select coalesce(sum(l.credit - l.debit), 0)::text as amount
      from voucher_lines l join vouchers v on v.id = l.voucher_id join accounts a on a.id = l.account_id
     where v.company_id = ${companyId} and v.status = 'POSTED' and a.type = 'INCOME'
       and v.date between ${from} and ${to}
       and not exists (select 1 from year_closes yc where yc.closing_voucher_id = v.id)`);
  const turnover = toPaise((income.rows[0] as { amount: string }).amount);

  // Each unit's charges in the year: debits to control accounts of unit parties, by party.
  const units = await db.execute(sql`
    select p.id, p.name, coalesce(sum(l.debit), 0)::text as billed
      from voucher_lines l join vouchers v on v.id = l.voucher_id join parties p on p.id = l.party_id
     where v.company_id = ${companyId} and v.status = 'POSTED' and p.kind = 'UNIT'
       and v.date between ${from} and ${to}
       and v.type in ('SI', 'JV', 'DN')
     group by p.id, p.name order by p.name`);
  const months = 12;
  const above = (units.rows as { id: string; name: string; billed: string }[])
    .map((u) => ({ ...u, d: decideMemberCharge(s, { maintenancePaise: toPaise(u.billed), months, date: to }) }))
    .filter((u) => u.d.taxability === 'TAXABLE')
    .map((u) => ({ partyId: u.id, unit: u.name, billedInYear: money(toPaise(u.billed)), perMonth: money(u.d.monthlyPaise) }));

  const turnoverLimit = limitPaise(s.association.turnoverLimit, to);
  const regs = await db.select().from(gstRegistrations).where(and(eq(gstRegistrations.companyId, companyId), lte(gstRegistrations.registeredFrom, to)));
  const registered = regs.some((r) => !r.cancelledFrom || r.cancelledFrom > from);
  const overTurnover = turnover > turnoverLimit;
  const status = registered ? 'REGISTERED' : overTurnover && above.length ? 'REGISTRATION_NEEDED' : overTurnover ? 'ONLY_EXEMPT' : turnover > turnoverLimit * 0.8 ? 'NEAR_LIMIT' : 'NOT_REQUIRED';
  const explain = {
    REGISTERED: 'Registered: maintenance above the monthly limit carries GST on the whole amount; the rest is exempt.',
    REGISTRATION_NEEDED: `Turnover ₹${fromPaise(turnover)} is above ₹${fromPaise(turnoverLimit)} and ${above.length} apartment(s) pay above the monthly limit: registration and GST apply.`,
    ONLY_EXEMPT: `Turnover is above ₹${fromPaise(turnoverLimit)}, but no apartment pays above the monthly limit: all charges are exempt and registration is not needed while that stays so.`,
    NEAR_LIMIT: `Turnover ₹${fromPaise(turnover)} is within 20% of ₹${fromPaise(turnoverLimit)}.`,
    NOT_REQUIRED: `Turnover ₹${fromPaise(turnover)} is within ₹${fromPaise(turnoverLimit)}: no registration or GST, whatever a member pays.`,
  }[status];
  return {
    financialYear: fy, from, to, status, explanation: explain,
    turnover: money(turnover), turnoverLimit: money(turnoverLimit),
    monthlyLimit: money(limitPaise(s.association.maintenanceLimit, to)),
    apartmentsAboveLimit: above,
    note: 'Indicative, from the books: charges billed to each unit in the year ÷ 12. Pass-through charges (property tax, electricity collected for the board) should be billed to their own accounts so they are not counted.',
  };
}

