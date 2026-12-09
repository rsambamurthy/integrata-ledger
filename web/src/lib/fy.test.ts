import { describe, expect, it } from 'vitest';
import { asOnFor, financialYear } from './fy';

describe('financial years', () => {
  it('April–March by default, named 2026-27', () => {
    expect(financialYear(new Date(2026, 11, 5))).toEqual({ name: '2026-27', from: '2026-04-01', to: '2027-03-31' });
    expect(financialYear(new Date(2027, 2, 31))).toEqual({ name: '2026-27', from: '2026-04-01', to: '2027-03-31' });
    expect(financialYear(new Date(2027, 3, 1)).name).toBe('2027-28');
  });
  it('a calendar-year company', () => {
    expect(financialYear(new Date(2026, 5, 1), 1)).toEqual({ name: '2026', from: '2026-01-01', to: '2026-12-31' });
  });
  it('"as on" is today within the year, else its last day', () => {
    expect(asOnFor({ to: '2027-03-31' }, new Date(2026, 11, 5))).toBe('2026-12-05');
    expect(asOnFor({ to: '2026-03-31' }, new Date(2026, 11, 5))).toBe('2026-03-31');
  });
});
