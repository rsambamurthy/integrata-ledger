/**
 * Company settings (`companies.settings`), checked by zod, with dated defaults. Limits that the law sets are kept
 * here — not in the code that applies them — so a change by notification is a settings change, dated from when it
 * applies, and periods before it keep the old limit.
 */
import { eq } from 'drizzle-orm';
import { HttpError, z } from '@integrata/server-kit';
import { db, schema } from '../db/index.js';
import { toPaise } from '../lib/money.js';

const amount = z.string().regex(/^\d+(\.\d{1,2})?$/);
const dated = <T extends z.ZodType>(v: T) => z.array(z.object({ from: z.iso.date(), value: v })).min(1);

export const Settings = z.object({
  gst: z.object({
    /** GSTR-1 table 5 (B2CL): inter-state supplies to unregistered persons above this invoice value, invoice by invoice. */
    b2clLimit: dated(amount),
  }).partial(),
  association: z.object({
    /** Entry 77(c), notification 12/2017-CT(Rate): exempt up to this amount per month per member (per apartment). */
    maintenanceLimit: dated(amount),
    /** Aggregate turnover in a financial year above which registration (and GST) applies. */
    turnoverLimit: dated(amount),
    /** Rate on the whole amount once the limit is crossed (Circular 109/28/2019). */
    rate: dated(z.string().regex(/^\d{1,2}(\.\d{1,2})?$/)),
  }).partial(),
}).partial();
export type Settings = z.infer<typeof Settings>;

export const DEFAULTS = {
  gst: {
    b2clLimit: [{ from: '2017-07-01', value: '250000.00' }, { from: '2024-08-01', value: '100000.00' }],
  },
  association: {
    maintenanceLimit: [{ from: '2017-07-01', value: '5000.00' }, { from: '2018-01-25', value: '7500.00' }],
    turnoverLimit: [{ from: '2017-07-01', value: '2000000.00' }],
    rate: [{ from: '2017-07-01', value: '18' }],
  },
} satisfies Required<{ [K in keyof Settings]: Required<NonNullable<Settings[K]>> }>;

/** The value in force on a date from a dated list (the latest `from` on or before it). */
export function onDate<T>(list: { from: string; value: T }[], date: string): T {
  const hit = [...list].sort((a, b) => a.from.localeCompare(b.from)).filter((x) => x.from <= date).pop();
  if (!hit) throw new HttpError(422, `No setting in force on ${date}`, undefined, 'NO_SETTING');
  return hit.value;
}

export async function settingsOf(companyId: string) {
  const c = await db.query.companies.findFirst({ where: eq(schema.companies.id, companyId) });
  if (!c) throw new HttpError(404, 'Company not found', undefined, 'NOT_FOUND');
  const s = Settings.parse(c.settings ?? {});
  return {
    gst: { ...DEFAULTS.gst, ...s.gst },
    association: { ...DEFAULTS.association, ...s.association },
  };
}
export type Resolved = Awaited<ReturnType<typeof settingsOf>>;

export const limitPaise = (list: { from: string; value: string }[], date: string) => toPaise(onDate(list, date));

export async function saveSettings(companyId: string, patch: unknown) {
  const p = Settings.parse(patch);
  const c = await db.query.companies.findFirst({ where: eq(schema.companies.id, companyId) });
  if (!c) throw new HttpError(404, 'Company not found', undefined, 'NOT_FOUND');
  const cur = Settings.parse(c.settings ?? {});
  const next = { ...cur, gst: { ...cur.gst, ...p.gst }, association: { ...cur.association, ...p.association } };
  await db.update(schema.companies).set({ settings: next, updatedAt: new Date() }).where(eq(schema.companies.id, companyId));
  return { before: cur, after: next };
}
