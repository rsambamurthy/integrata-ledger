/** The statements, read-only: trial balance, income and expenditure (or P&L), balance sheet, ledger and day book. */
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Card, Field, FieldGrid, PageHeader, Table, fmtDate } from '@integrata/ui';
import { qs, type Money } from '../lib/api';
import { asOnFor, financialYear } from '../lib/fy';
import { amt, bal } from '../lib/money';
import { incomeStatementName } from '../lib/products';
import { useData, useMe } from '../lib/session';
import { AsOnPicker, Loading, PeriodPicker, TotalCard } from './common';

const useYear = () => {
  const me = useMe();
  return useMemo(() => financialYear(new Date(), me.company.fyStartMonth), [me.company.fyStartMonth]);
};

type Row = { accountId: string; code: string; name: string; amount: Money };

export function TrialBalance() {
  const fy = useYear();
  const [asOn, setAsOn] = useState(asOnFor(fy));
  const s = useData<{ rows: (Row & { type: string; debit: Money; credit: Money })[]; totals: { debit: Money; credit: Money }; balanced: boolean }>(`/reports/trial-balance${qs({ asOf: asOn })}`);
  return (
    <>
      <PageHeader title="Trial balance" sub={`As on ${fmtDate(asOn)}`} actions={s.data && <Badge tone={s.data.balanced ? 'success' : 'error'}>{s.data.balanced ? 'Balanced' : 'Does not balance'}</Badge>} />
      <AsOnPicker asOn={asOn} onChange={setAsOn} />
      <Loading state={s}>{() => (
        <Card className="section-card" pad={false}>
          <Table rowKey="accountId" rows={[...s.data!.rows, { accountId: 'total', code: '', name: 'Total', type: '', debit: s.data!.totals.debit, credit: s.data!.totals.credit } as never]}
            empty="Nothing has been posted up to this date." columns={[
              { label: 'Code', key: 'code', render: (r: { code: string; accountId: string }) => r.code ? <Link to={`/reports/ledger?accountId=${r.accountId}`}>{r.code}</Link> : '' },
              { label: 'Account', key: 'name', render: (r: { name: string; accountId: string }) => r.accountId === 'total' ? <strong>Total</strong> : r.name },
              { label: 'Debit', key: 'debit', align: 'right', render: (r: { debit: Money }) => amt(r.debit, true) },
              { label: 'Credit', key: 'credit', align: 'right', render: (r: { credit: Money }) => amt(r.credit, true) },
            ]} />
        </Card>
      )}</Loading>
    </>
  );
}

export function IncomeStatement() {
  const me = useMe();
  const fy = useYear();
  const [p, setP] = useState({ from: fy.from, to: asOnFor(fy) });
  const s = useData<{ income: Row[]; expense: Row[]; totalIncome: Money; totalExpense: Money; surplus: Money }>(`/reports/profit-and-loss${qs(p)}`);
  const title = incomeStatementName(me.company.kind);
  const assoc = me.company.kind === 'ASSOCIATION';
  const section = (label: string, rows: Row[], total: Money) => (
    <Card className="section-card" title={label} pad={false}>
      <Table rowKey="accountId" rows={[...rows, { accountId: 'total', code: '', name: `Total ${label.toLowerCase()}`, amount: total }]} empty="None in this period." columns={[
        { label: 'Code', key: 'code', render: (r: Row) => r.code ? <Link to={`/reports/ledger?accountId=${r.accountId}&from=${p.from}&to=${p.to}`}>{r.code}</Link> : '' },
        { label: 'Account', key: 'name', render: (r: Row) => r.accountId === 'total' ? <strong>{r.name}</strong> : r.name },
        { label: 'Amount', key: 'amount', align: 'right', render: (r: Row) => amt(r.amount) },
      ]} />
    </Card>
  );
  return (
    <>
      <PageHeader title={title} sub={`${fmtDate(p.from)} to ${fmtDate(p.to)}`} />
      <PeriodPicker from={p.from} to={p.to} onChange={setP} />
      <Loading state={s}>{() => {
        const surplus = Number(s.data!.surplus.amount);
        return (
          <>
            {section(assoc ? 'Income' : 'Income', s.data!.income, s.data!.totalIncome)}
            {section(assoc ? 'Expenditure' : 'Expenses', s.data!.expense, s.data!.totalExpense)}
            <TotalCard label={surplus >= 0 ? (assoc ? 'Surplus' : 'Profit') : (assoc ? 'Deficit' : 'Loss')} amount={amt({ ...s.data!.surplus, amount: String(Math.abs(surplus)) })} />
          </>
        );
      }}</Loading>
    </>
  );
}

export function BalanceSheet() {
  const fy = useYear();
  const [asOn, setAsOn] = useState(asOnFor(fy));
  const s = useData<{ assets: Row[]; liabilities: Row[]; equity: Row[]; surplusNotClosed: Money; totalAssets: Money; totalLiabilitiesAndEquity: Money; balanced: boolean }>(`/reports/balance-sheet${qs({ asOf: asOn })}`);
  const block = (label: string, rows: Row[], extra?: Row, total?: Money) => (
    <Card className="section-card" title={label} pad={false}>
      {!rows.length && !extra ? <p className="pad muted">None.</p> : <Table rowKey="accountId" rows={[...rows, ...(extra ? [extra] : []), ...(total ? [{ accountId: 'total', code: '', name: `Total ${label.toLowerCase()}`, amount: total }] : [])]} empty="None." columns={[
        { label: 'Code', key: 'code', render: (r: Row) => r.code ? <Link to={`/reports/ledger?accountId=${r.accountId}`}>{r.code}</Link> : '' },
        { label: 'Account', key: 'name', render: (r: Row) => r.accountId === 'total' ? <strong>{r.name}</strong> : r.name },
        { label: 'Amount', key: 'amount', align: 'right', render: (r: Row) => r.accountId === 'total' ? <strong>{amt(r.amount)}</strong> : amt(r.amount) },
      ]} />}
    </Card>
  );
  return (
    <>
      <PageHeader title="Balance sheet" sub={`As on ${fmtDate(asOn)}`} actions={s.data && <Badge tone={s.data.balanced ? 'success' : 'error'}>{s.data.balanced ? 'Balanced' : 'Does not balance'}</Badge>} />
      <AsOnPicker asOn={asOn} onChange={setAsOn} />
      <Loading state={s}>{() => (
        <>
          {block('Assets', s.data!.assets, undefined, s.data!.totalAssets)}
          {block('Liabilities', s.data!.liabilities)}
          {block('Funds and equity', s.data!.equity, Number(s.data!.surplusNotClosed.amount) ? { accountId: 'surplus', code: '', name: 'Surplus of the year, not yet closed', amount: s.data!.surplusNotClosed } : undefined)}
          <TotalCard label="Total liabilities and funds" amount={amt(s.data!.totalLiabilitiesAndEquity)} />
        </>
      )}</Loading>
    </>
  );
}

type LedgerRow = { voucherId: string; number: string | null; type: string; date: string; narration: string; partyName: string | null; debit: Money; credit: Money; balance: Money & { side: 'DR' | 'CR' } };

export function LedgerReport() {
  const fy = useYear();
  const [params] = useSearchParams();
  const [accountId, setAccountId] = useState(params.get('accountId') ?? '');
  const [p, setP] = useState({ from: params.get('from') ?? fy.from, to: params.get('to') ?? asOnFor(fy) });
  const accounts = useData<{ items: { id: string; code: string; name: string; isGroup: boolean }[] }>('/accounts');
  const s = useData<{ account: { code: string; name: string }; opening: Money & { side: 'DR' | 'CR' }; closing: Money & { side: 'DR' | 'CR' }; rows: LedgerRow[] }>(accountId ? `/reports/ledger${qs({ accountId, ...p })}` : null);
  return (
    <>
      <PageHeader title="Ledger" sub={s.data ? `${s.data.account.code} ${s.data.account.name} · ${fmtDate(p.from)} to ${fmtDate(p.to)}` : 'Pick an account'} />
      <Card className="section-card">
        <FieldGrid cols={3}>
          <Field label="Account">
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Choose…</option>
              {accounts.data?.items.filter((a) => !a.isGroup).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
          </Field>
          <Field label="From"><input type="date" value={p.from} onChange={(e) => e.target.value && setP({ ...p, from: e.target.value })} /></Field>
          <Field label="To"><input type="date" value={p.to} onChange={(e) => e.target.value && setP({ ...p, to: e.target.value })} /></Field>
        </FieldGrid>
      </Card>
      {accountId && <Loading state={s}>{() => (
        <Card className="section-card" pad={false}>
          <div className="pad row-between"><span>Opening balance</span><strong>{bal(s.data!.opening)}</strong></div>
          <Table rowKey="voucherId" rows={s.data!.rows.map((r, i) => ({ ...r, key: `${r.voucherId}-${i}` }))} empty="No entries in this period." columns={[
            { label: 'Date', key: 'date', render: (r: LedgerRow) => fmtDate(r.date) },
            { label: 'Voucher', key: 'number', render: (r: LedgerRow) => <Link to={`/vouchers/${r.voucherId}`}>{r.number ?? r.type}</Link> },
            { label: 'Narration', key: 'narration', render: (r: LedgerRow) => <>{r.narration}{r.partyName && <div className="muted">{r.partyName}</div>}</> },
            { label: 'Debit', key: 'debit', align: 'right', render: (r: LedgerRow) => amt(r.debit, true) },
            { label: 'Credit', key: 'credit', align: 'right', render: (r: LedgerRow) => amt(r.credit, true) },
            { label: 'Balance', key: 'balance', align: 'right', render: (r: LedgerRow) => bal(r.balance) },
          ]} />
          <div className="pad row-between"><span>Closing balance</span><strong>{bal(s.data!.closing)}</strong></div>
        </Card>
      )}</Loading>}
    </>
  );
}

type DayRow = { voucherId: string; number: string | null; type: string; date: string; narration: string; accountCode: string; accountName: string; partyName: string | null; debit: Money; credit: Money };

export function DayBook() {
  const fy = useYear();
  const today = asOnFor(fy);
  const [p, setP] = useState({ from: today.slice(0, 8) + '01', to: today });
  const s = useData<{ rows: DayRow[] }>(`/reports/day-book${qs(p)}`);
  return (
    <>
      <PageHeader title="Day book" sub={`${fmtDate(p.from)} to ${fmtDate(p.to)}`} />
      <PeriodPicker from={p.from} to={p.to} onChange={setP} />
      <Loading state={s}>{() => (
        <Card className="section-card" pad={false}>
          <Table rowKey="key" rows={s.data!.rows.map((r, i) => ({ ...r, key: `${r.voucherId}-${i}`, first: i === 0 || s.data!.rows[i - 1].voucherId !== r.voucherId }))} empty="No entries in this period." columns={[
            { label: 'Date', key: 'date', render: (r: DayRow & { first: boolean }) => r.first ? fmtDate(r.date) : '' },
            { label: 'Voucher', key: 'number', render: (r: DayRow & { first: boolean }) => r.first ? <Link to={`/vouchers/${r.voucherId}`}>{r.number ?? r.type}</Link> : '' },
            { label: 'Account', key: 'accountName', render: (r: DayRow & { first: boolean }) => <>{r.accountCode} {r.accountName}{r.partyName && <div className="muted">{r.partyName}</div>}{r.first && <div className="muted">{r.narration}</div>}</> },
            { label: 'Debit', key: 'debit', align: 'right', render: (r: DayRow) => amt(r.debit, true) },
            { label: 'Credit', key: 'credit', align: 'right', render: (r: DayRow) => amt(r.credit, true) },
          ]} />
        </Card>
      )}</Loading>
    </>
  );
}
