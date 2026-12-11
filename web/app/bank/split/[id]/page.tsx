import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireRole, ACCOUNTING } from '@/lib/supabase/server';
import { Shell } from '../../../shell';
import { SplitForm } from './split-form';
import { rm, ddmmyy } from '@/lib/format';

export default async function Split({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ t?: string }> }) {
  const { id } = await params;
  const q = await searchParams;
  const { db, staff } = await requireRole(ACCOUNTING);
  const { data: line } = await db.from('v_bank_queue').select('*').eq('id', Number(id)).maybeSingle();
  if (!line) notFound();
  const tenancy = q.t ?? line.tenancy_id ?? '';
  const [{ data: tens }, { data: owed }, { data: fees }] = await Promise.all([
    db.from('tenancy').select('id, room:room_id(label, unit:unit_id(code))').order('id'),
    tenancy ? db.from('v_arrears').select('period, owed, tenancy_id').eq('tenancy_id', tenancy).order('period') : Promise.resolve({ data: [] as any[] }),
    db.from('fee_type').select('code, name, income_to').eq('charged_to', 'tenant').order('name'),
  ]);
  const { data: dues } = tenancy
    ? await db.from('rent_due').select('id, period').eq('tenancy_id', tenancy)
    : { data: [] as { id: number; period: string }[] };
  const months = (owed ?? []).map((o: any) => ({ period: o.period, owed: Number(o.owed), rent_due_id: dues?.find(d => d.period === o.period)?.id ?? null }));

  return (
    <Shell staff={staff} title="Split a receipt" actions={<Link className="btn" href="/bank">Back to bank lines</Link>}>
      <div className="card">
        <p style={{ margin: 0 }}><b>{ddmmyy(line.txn_date)}</b> · {line.description} · <b>RM{rm(line.amount)}</b> {line.direction}</p>
        {line.status === 'Posted' && <div className="okmsg" style={{ marginTop: 10 }}>Already posted as {line.posted_doc}.</div>}
      </div>
      {line.status !== 'Posted' && (
        <>
          <form className="card row">
            <label>Tenancy <input name="t" list="tenancies" defaultValue={tenancy} required /></label>
            <datalist id="tenancies">{(tens ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.room?.unit?.code} · {t.room?.label}</option>)}</datalist>
            <button className="btn">Show what this tenant owes</button>
          </form>
          {tenancy && <SplitForm lineId={line.id} amount={Number(line.amount)} isAgent={line.category_code === 'agent_remittance'} tenancy={tenancy}
            months={months} fees={(fees ?? []).map(f => ({ code: f.code, name: f.name, toConfirm: f.income_to === 'to_confirm' }))} />}
        </>
      )}
    </Shell>
  );
}
