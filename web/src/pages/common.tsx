/** Small pieces the report screens share: a period or "as on" picker and the loading / error states. */
import type { ReactNode } from 'react';
import { Alert, Card, Field, FieldGrid, Spinner } from '@integrata/ui';

export function Loading({ state, children }: { state: { loading: boolean; error?: string; data?: unknown }; children: () => ReactNode }) {
  if (state.error) return <Alert kind="error">{state.error}</Alert>;
  if (state.loading && !state.data) return <Spinner />;
  return <>{state.data ? children() : null}</>;
}

export function PeriodPicker({ from, to, onChange }: { from: string; to: string; onChange: (p: { from: string; to: string }) => void }) {
  return (
    <Card className="section-card">
      <FieldGrid cols={4}>
        <Field label="From"><input type="date" value={from} max={to} onChange={(e) => e.target.value && onChange({ from: e.target.value, to })} /></Field>
        <Field label="To"><input type="date" value={to} min={from} onChange={(e) => e.target.value && onChange({ from, to: e.target.value })} /></Field>
      </FieldGrid>
    </Card>
  );
}

export function AsOnPicker({ asOn, onChange }: { asOn: string; onChange: (d: string) => void }) {
  return (
    <Card className="section-card">
      <FieldGrid cols={4}>
        <Field label="As on"><input type="date" value={asOn} onChange={(e) => e.target.value && onChange(e.target.value)} /></Field>
      </FieldGrid>
    </Card>
  );
}

/** A statement's bottom line: the label on the left, the amount on the right. */
export function TotalCard({ label, amount }: { label: ReactNode; amount: ReactNode }) {
  return <Card className="section-card"><div className="row-between"><strong>{label}</strong><strong>{amount}</strong></div></Card>;
}
