/** Business Partners, read-only (GLOSSARY: Business Partners). */
import { useState } from 'react';
import { Card, Field, FieldGrid, PageHeader, Pager, Table, humanize } from '@integrata/ui';
import { qs } from '../lib/api';
import { useData } from '../lib/session';
import { Loading } from './common';

type Partner = { id: string; code: string; name: string; kind: string; pan: string | null; active: boolean };

export function Partners() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const s = useData<{ items: Partner[]; total: number }>(`/parties${qs({ search, page, pageSize: 50 })}`);
  return (
    <>
      <PageHeader title="Business Partners" sub="Flats, suppliers, banks and others the books name." />
      <Card className="section-card"><FieldGrid cols={3}><Field label="Search"><input value={search} placeholder="Name or code" onChange={(e) => { setPage(1); setSearch(e.target.value); }} /></Field></FieldGrid></Card>
      <Loading state={s}>{() => (
        <Card className="section-card" pad={false}>
          <Table rows={s.data!.items} empty="No business partners match." columns={[
            { label: 'Code', key: 'code' },
            { label: 'Name', key: 'name' },
            { label: 'Kind', key: 'kind', render: (p: Partner) => humanize(p.kind) },
          ]} />
          <Pager page={page} pageSize={50} total={s.data!.total} onPage={setPage} />
        </Card>
      )}</Loading>
    </>
  );
}
