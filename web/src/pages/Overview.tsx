/** Overview: this year's income, expenditure and surplus, what the company holds, and the latest entries. */
import { Link } from 'react-router-dom';
import { Card, PageHeader, Stat, StatGrid, Table, fmtDate, moneyShort } from '@integrata/ui';
import { qs, type Money } from '../lib/api';
import { asOnFor, financialYear } from '../lib/fy';
import { amt } from '../lib/money';
import { incomeStatementName, productName } from '../lib/products';
import { useData, useMe } from '../lib/session';
import { Loading } from './common';
import { statusBadge } from './Vouchers';

export function Overview() {
  const me = useMe();
  const fy = financialYear(new Date(), me.company.fyStartMonth);
  const to = asOnFor(fy);
  const pl = useData<{ totalIncome: Money; totalExpense: Money; surplus: Money }>(`/reports/profit-and-loss${qs({ from: fy.from, to })}`);
  const bs = useData<{ totalAssets: Money; balanced: boolean }>(`/reports/balance-sheet${qs({ asOf: to })}`);
  const recent = useData<{ items: { id: string; number: string | null; type: string; date: string; narration: string; status: string; total: string; sourceProduct: string | null }[] }>('/vouchers?pageSize=10');
  const assoc = me.company.kind === 'ASSOCIATION';
  return (
    <>
      <PageHeader title={me.company.name} sub={`Financial year ${fy.name} · read-only view of the books kept in Integrata Ledger`} />
      <Loading state={pl}>{() => (
        <StatGrid>
          <Stat label={assoc ? 'Income this year' : 'Income this year'} value={moneyShort(pl.data!.totalIncome.amount)} />
          <Stat label={assoc ? 'Expenditure this year' : 'Expenses this year'} value={moneyShort(pl.data!.totalExpense.amount)} />
          <Stat label={Number(pl.data!.surplus.amount) >= 0 ? (assoc ? 'Surplus' : 'Profit') : (assoc ? 'Deficit' : 'Loss')} tone={Number(pl.data!.surplus.amount) >= 0 ? 'success' : 'warning'} value={moneyShort(Math.abs(Number(pl.data!.surplus.amount)))} />
          {bs.data && <Stat label="Total assets" value={moneyShort(bs.data.totalAssets.amount)} />}
        </StatGrid>
      )}</Loading>
      <Card title="Latest entries" actions={<Link to="/vouchers">All vouchers</Link>} pad={false}>
        <Loading state={recent}>{() => (
          <Table rows={recent.data!.items} empty="No entries yet." columns={[
            { label: 'Date', key: 'date', render: (r) => fmtDate(r.date) },
            { label: 'Number', key: 'number', render: (r) => <Link to={`/vouchers/${r.id}`}>{r.number ?? `${r.type} (draft)`}</Link> },
            { label: 'Narration', key: 'narration' },
            { label: 'From', key: 'sourceProduct', render: (r) => productName(r.sourceProduct) },
            { label: 'Status', key: 'status', render: (r) => statusBadge(r.status) },
            { label: 'Amount', key: 'total', align: 'right', render: (r) => amt(r.total) },
          ]} />
        )}</Loading>
      </Card>
      <p className="muted">See also <Link to="/reports/income-statement">{incomeStatementName(me.company.kind)}</Link> and <Link to="/reports/balance-sheet">Balance sheet</Link>.</p>
    </>
  );
}
