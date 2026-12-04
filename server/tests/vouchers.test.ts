import { describe, expect, it } from 'vitest';
import { cancelVoucher, createVoucher, getVoucher, postVoucher, updateDraft } from '../src/services/vouchers.js';
import { closeYear } from '../src/services/yearEnd.js';
import { company, cr, dr, party, post } from './helpers.js';

const fails = async (p: Promise<unknown>, code: string) => { await expect(p).rejects.toMatchObject({ code }); };

describe('vouchers', () => {
  it('posts a balanced voucher with a number per type and financial year', async () => {
    const c = await company();
    const a = await post(c.id, 'RV', '2026-05-10', [dr(c.acc('1001'), '1000'), cr(c.acc('3001'), 1000)]);
    const b = await post(c.id, 'RV', '2026-06-01', [dr(c.acc('1001'), '250.50'), cr(c.acc('3002'), '250.50')]);
    const d = await post(c.id, 'RV', '2027-04-01', [dr(c.acc('1001'), '1'), cr(c.acc('3002'), '1')]);
    expect([a.number, b.number, d.number]).toEqual(['RV-2026-27-0001', 'RV-2026-27-0002', 'RV-2027-28-0001']);
    const v = await getVoucher(c.id, b.id);
    expect(v.status).toBe('POSTED');
    expect(v.lines).toHaveLength(2);
  });

  it('refuses unbalanced, one-sided, negative and too-short vouchers', async () => {
    const c = await company();
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1001'), '100'), cr(c.acc('3001'), '99.99')]), 'INVALID_VOUCHER');
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1001'), '100')]), 'TOO_FEW_LINES');
    await fails(post(c.id, 'JV', '2026-05-10', [{ accountId: c.acc('1001'), debit: '10', credit: '10' }, cr(c.acc('3001'), '0')]), 'INVALID_VOUCHER');
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1001'), '-10'), cr(c.acc('3001'), '-10')]), 'INVALID_VOUCHER');
  });

  it('needs a party of the right type on a control account, and none elsewhere', async () => {
    const c = await company();
    const flat = await party(c.id, 'UNIT', 'A-101', c.type('Units'));
    const vendor = await party(c.id, 'SUPPLIER', 'Lift Co', c.type('Vendors'));
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1004'), '500'), cr(c.acc('3001'), '500')]), 'INVALID_VOUCHER');
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1004'), '500', vendor.id), cr(c.acc('3001'), '500')]), 'INVALID_VOUCHER');
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1001'), '500', flat.id), cr(c.acc('3001'), '500')]), 'INVALID_VOUCHER');
    const ok = await post(c.id, 'JV', '2026-05-10', [dr(c.acc('1004'), '500', flat.id), cr(c.acc('3001'), '500')]);
    expect(ok.status).toBe('POSTED');
  });

  it("refuses another company's accounts", async () => {
    const c = await company(), other = await company();
    await fails(post(c.id, 'JV', '2026-05-10', [dr(other.acc('1001'), '1'), cr(c.acc('3001'), '1')]), 'INVALID_VOUCHER');
  });

  it('answers the same idempotency key with the first voucher', async () => {
    const c = await company();
    const lines = [dr(c.acc('1001'), '100'), cr(c.acc('3001'), '100')];
    const first = await post(c.id, 'RV', '2026-05-10', lines, { idempotencyKey: 'gold:receipt:1' });
    const again = await post(c.id, 'RV', '2026-05-10', lines, { idempotencyKey: 'gold:receipt:1' });
    expect(again.id).toBe(first.id);
    expect(again.replayed).toBe(true);
    const [x, y] = await Promise.all([
      post(c.id, 'RV', '2026-05-11', lines, { idempotencyKey: 'gold:receipt:2' }),
      post(c.id, 'RV', '2026-05-11', lines, { idempotencyKey: 'gold:receipt:2' }),
    ]);
    expect(x.id).toBe(y.id);
  });

  it('keeps drafts editable, then posts and cancels with a reason', async () => {
    const c = await company();
    const d = await createVoucher(c.id, { type: 'PV', date: '2026-07-01', narration: 'Lift AMC', lines: [dr(c.acc('4006'), '800'), cr(c.acc('1001'), '800')] }, 'test');
    expect(d.status).toBe('DRAFT');
    await updateDraft(c.id, d.id, { date: '2026-07-02', narration: 'Lift AMC July', lines: [dr(c.acc('4006'), '900'), cr(c.acc('1001'), '900')] }, 'test');
    const p = await postVoucher(c.id, d.id, 'test');
    expect(p.status).toBe('POSTED');
    await fails(updateDraft(c.id, d.id, { date: '2026-07-02', narration: 'x', lines: [dr(c.acc('4006'), '1'), cr(c.acc('1001'), '1')] }), 'NOT_DRAFT');
    await expect(cancelVoucher(c.id, d.id, '', 'test')).rejects.toBeTruthy();
    const x = await cancelVoucher(c.id, d.id, 'Entered twice', 'test');
    expect(x.status).toBe('CANCELLED');
  });

  it('refuses vouchers in a closed financial year', async () => {
    const c = await company();
    await post(c.id, 'RV', '2026-05-10', [dr(c.acc('1001'), '100'), cr(c.acc('3001'), '100')]);
    await closeYear(c.id, '2026-27', { actor: 'test' });
    await fails(post(c.id, 'RV', '2026-06-10', [dr(c.acc('1001'), '1'), cr(c.acc('3001'), '1')]), 'YEAR_CLOSED');
  });
});
