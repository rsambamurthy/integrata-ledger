/** Ledger's frame: the kit's AppFrame with the sidebar, the product switcher and signing out. */
import type { ReactNode } from 'react';
import { AppFrame, Button, monogram, type FrameEntry } from '@integrata/ui';
import { api } from './lib/api';
import { incomeStatementName, switcherProducts } from './lib/products';
import { useMe } from './lib/session';

export function Shell({ children }: { children: ReactNode }) {
  const me = useMe();
  const entries: FrameEntry[] = [
    { to: '/', label: 'Overview', icon: 'dashboard', end: true },
    { to: '/vouchers', label: 'Vouchers', icon: 'invoices' },
    { key: 'reports', label: 'Reports', icon: 'reports', items: [
      { to: '/reports/trial-balance', label: 'Trial balance', icon: 'reports' },
      { to: '/reports/income-statement', label: incomeStatementName(me.company.kind), icon: 'reports' },
      { to: '/reports/balance-sheet', label: 'Balance sheet', icon: 'reports' },
      { to: '/reports/ledger', label: 'Ledger', icon: 'reports' },
      { to: '/reports/day-book', label: 'Day book', icon: 'reports' },
    ] },
    { to: '/business-partners', label: 'Business Partners', icon: 'parties' },
  ];
  const signOut = async () => {
    const r = await api<{ returnUrl: string | null }>('/sign-out', { method: 'POST' }).catch(() => ({ returnUrl: null }));
    window.location.assign(r.returnUrl ?? '/signed-out');
  };
  return (
    <AppFrame prefsKey="ledger.frame" product="Integrata Ledger" workspace={me.company.name} entries={entries}
      products={switcherProducts(me)}
      actions={<Button variant="ghost" small onClick={signOut}>Sign out</Button>}
      user={{ initials: monogram(me.user.name), name: me.user.name, role: 'Read only', title: me.user.email ?? me.user.name }}>
      {children}
    </AppFrame>
  );
}
