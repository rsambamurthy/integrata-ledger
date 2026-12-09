/** Vouchers, read-only: the list (paged on the server) and one voucher with its lines. */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Alert, Badge, Card, Field, FieldGrid, PageHeader, Pager, Table, fmtDate, fmtDateTime, type BadgeTone } from '@integrata/ui';
import { qs } from '../lib/api';
import { amt } from '../lib/money';
import { productName } from '../lib/products';
import { useData } from '../lib/session';
import { Loading } from './common';

const STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' }, POSTED: { label: 'Posted', tone: 'success' }, CANCELLED: { label: 'Cancelled', tone: 'error' },
};
const TYPES = ['RV', 'PV', 'JV', 'BV', 'CV', 'DN', 'CN', 'SI', 'PI'];
export const statusBadge = (s: string) => <Badge tone={STATUS[s]?.tone ?? 'neutral'}>{STATUS[s]?.label ?? s}</Badge>;

type VoucherRow = { id: string; number: string | null; type: string; date: string; narration: string; status: string; sourceProduct: string | null; total: string };

export function Vouchers() {
  const nav = useNavigate();
  const [page, setPage] = useState(1);
  const [f, setF] = useState({ type: '', status: '', from: '', to: '' });
  const s = useData<{ items: VoucherRow[]; total: number; page: number; pageSize: number }>(`/vouchers${qs({ ...f, page, pageSize: 50 })}`);
  const set = (k: keyof typeof f, v: string) => { setPage(1); setF({ ...f, [k]: v }); };
  return (
    <>
      <PageHeader title="Vouchers" sub="Every entry in the books. Entries are made in SmartAppt Gold and appear here within a minute." />
      <Card className="section-card">
        <FieldGrid cols={4}>
          <Field label="Type"><select value={f.type} onChange={(e) => set('type', e.target.value)}><option value="">All</option>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
          <Field label="Status"><select value={f.status} onChange={(e) => set('status', e.target.value)}><option value="">All</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
          <Field label="From"><input type="date" value={f.from} onChange={(e) => set('from', e.target.value)} /></Field>
          <Field label="To"><input type="date" value={f.to} onChange={(e) => set('to', e.target.value)} /></Field>
        </FieldGrid>
      </Card>
      <Loading state={s}>{() => (
        <Card className="section-card" pad={false}>
          <Table rows={s.data!.items} onRowClick={(r) => nav(`/vouchers/${r.id}`)} empty="No vouchers match." columns={[
            { label: 'Date', key: 'date', render: (r: VoucherRow) => fmtDate(r.date) },
            { label: 'Number', key: 'number', render: (r: VoucherRow) => r.number ?? `${r.type} (draft)` },
            { label: 'Narration', key: 'narration' },
            { label: 'From', key: 'sourceProduct', render: (r: VoucherRow) => productName(r.sourceProduct) },
            { label: 'Status', key: 'status', render: (r: VoucherRow) => statusBadge(r.status) },
            { label: 'Amount', key: 'total', align: 'right', render: (r: VoucherRow) => amt(r.total) },
          ]} />
          <Pager page={page} pageSize={50} total={s.data!.total} onPage={setPage} />
        </Card>
      )}</Loading>
    </>
  );
}

type Line = { lineNo: number; accountId: string; accountCode: string; accountName: string; partyName: string | null; debit: string; credit: string; narration: string | null };
type Voucher = VoucherRow & { lines: Line[]; postedAt: string | null; cancelledAt: string | null; cancelReason: string | null; externalRef: string | null };

export function VoucherDetail() {
  const { id } = useParams();
  const s = useData<Voucher>(`/vouchers/${id}`);
  return (
    <Loading state={s}>{() => {
      const v = s.data!;
      return (
        <>
          <PageHeader title={v.number ?? `${v.type} (draft)`} sub={`${fmtDate(v.date)} · ${productName(v.sourceProduct)}`} actions={statusBadge(v.status)} />
          {v.status === 'CANCELLED' && <Alert kind="warning">Cancelled {fmtDateTime(v.cancelledAt)}{v.cancelReason ? `: ${v.cancelReason}` : ''}.</Alert>}
          <Card className="section-card"><p>{v.narration}</p></Card>
          <Card className="section-card" pad={false}>
            <Table rowKey="lineNo" rows={v.lines} columns={[
              { label: 'Account', key: 'accountName', render: (l: Line) => <Link to={`/reports/ledger?accountId=${l.accountId}`}>{l.accountCode} {l.accountName}</Link> },
              { label: 'Business partner', key: 'partyName', render: (l: Line) => l.partyName ?? '' },
              { label: 'Narration', key: 'narration', render: (l: Line) => l.narration ?? '' },
              { label: 'Debit', key: 'debit', align: 'right', render: (l: Line) => amt(l.debit, true) },
              { label: 'Credit', key: 'credit', align: 'right', render: (l: Line) => amt(l.credit, true) },
            ]} />
          </Card>
          <p><Link to="/vouchers">← All vouchers</Link></p>
        </>
      );
    }}</Loading>
  );
}
