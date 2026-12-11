import Link from 'next/link';
import { requireStaff } from '@/lib/supabase/server';
import { Shell, Flash } from '../shell';
import { addJob, updateJob, invoiceJob, linkPayment } from './actions';
import { rm, ddmmyy } from '@/lib/format';

export const dynamic = 'force-dynamic';

const STATUS: Record<string, [string, string]> = {
  reported: ['Reported: get a price', 'warn'], waiting_owner: ['Waiting for owner approval', 'warn'], approved: ['Owner approved', ''],
  done: ['Work done: invoice the owner', 'warn'], invoiced: ['Invoiced: pay the contractor', ''], paid: ['Contractor paid', ''],
  closed: ['Closed', ''], cancelled: ['Cancelled', ''],
};
const PAYER = { hiphip: 'Hip Hip pays contractor (client account)', owner: 'Owner pays contractor directly', tenant: 'Tenant pays, deducts from rent' } as const;

export default async function Repairs({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; all?: string }> }) {
  const q = await searchParams;
  const { db, staff } = await requireStaff();
  const acc = staff.role === 'admin' || staff.role === 'accounts';
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kuala_Lumpur' })).toLocaleDateString('en-CA');
  let jobsQ = db.from('repair_job').select('*').order('reported_on', { ascending: false }).limit(300);
  if (!q.all) jobsQ = jobsQ.not('status', 'in', '(paid,closed,cancelled)');
  const [{ data: jobs }, { data: units }, { data: tens }, { data: outs }] = await Promise.all([
    jobsQ,
    db.from('unit').select('id, code').order('code'),
    db.from('tenancy').select('id, room:room_id(unit_id, label), tenant:tenant_id(full_name)').is('actual_move_out', null),
    acc ? db.from('bank_line').select('id, txn_date, amount, description, unit_id').eq('direction', 'OUT').neq('status', 'Posted').order('txn_date', { ascending: false }).limit(300) : Promise.resolve({ data: [] as any[] }),
  ]);
  const code = (id: number) => units?.find(u => u.id === id)?.code ?? '';
  const fee = (j: any) => Number(j.markup) + (j.payer === 'hiphip' ? Number(j.cost ?? 0) : 0);

  return (
    <Shell staff={staff} title="Repairs (MCW)">
      <Flash ok={q.ok} err={q.err} />
      <p className="note">Steps: report → contractor price → <b>owner approves</b> → work done → <b>invoice the owner (MCW)</b> → pay the contractor. The MCW invoice goes on the owner&apos;s statement and to SQL Account (GL 500-002). If the owner or the tenant pays the contractor, only Hip Hip&apos;s handling fee (if any) is invoiced.</p>

      <details className="add card">
        <summary>+ Report a repair</summary>
        <form action={addJob} className="form">
          <label>Unit<select name="unit_id" required defaultValue=""><option value="" disabled>Choose…</option>{(units ?? []).map(u => <option key={u.id} value={u.id}>{u.code}</option>)}</select></label>
          <label>Tenancy (optional)<select name="tenancy_id" defaultValue=""><option value="">—</option>{(tens ?? []).map((t: any) => <option key={t.id} value={t.id}>{code(t.room?.unit_id)} · {t.room?.label} · {t.tenant?.full_name}</option>)}</select></label>
          <label className="wide">What needs repairing<input name="description" required placeholder="e.g. aircond not cold, master room" /></label>
          <label>Contractor<input name="contractor" /></label>
          <label>Contractor price RM<input name="cost" type="number" step="0.01" min="0" /></label>
          <label>Hip Hip handling fee RM<input name="markup" type="number" step="0.01" min="0" defaultValue="0" /></label>
          <label>Who pays the contractor<select name="payer" defaultValue="hiphip">{Object.entries(PAYER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="wide">Note<input name="note" /></label>
          <div><button className="btn pri">Add repair</button></div>
        </form>
      </details>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>{q.all ? 'All repairs' : 'Open repairs'}</h2>
          <Link className="btn sm" href={q.all ? '/repairs' : '/repairs?all=1'}>{q.all ? 'Open only' : 'Show all'}</Link>
        </div>
        <table>
          <thead><tr><th>#</th><th>Unit</th><th>Repair</th><th className="n">Price</th><th className="n">Fee</th><th className="n">Owner pays</th><th>Status</th><th></th></tr></thead>
          <tbody>{(jobs ?? []).map((j: any) => {
            const [label, tone] = STATUS[j.status] ?? [j.status, ''];
            const open = !['invoiced', 'paid', 'closed', 'cancelled'].includes(j.status);
            const candidates = (outs ?? []).filter((l: any) => Number(l.amount) === Number(j.cost) && (!l.unit_id || l.unit_id === j.unit_id));
            return (
              <tr key={j.id}>
                <td>{j.id}</td>
                <td><Link href={`/units/${j.unit_id}`}>{code(j.unit_id)}</Link><div className="mute" style={{ fontSize: 12.5 }}>{ddmmyy(j.reported_on)}</div></td>
                <td>{j.description}<div className="mute" style={{ fontSize: 12.5 }}>{j.contractor ?? 'no contractor yet'} · {PAYER[j.payer as keyof typeof PAYER]}
                  {j.owner_approved_on && <> · approved {ddmmyy(j.owner_approved_on)}{j.approval_note ? ` (${j.approval_note})` : ''}</>}{j.mcw_doc && <> · <b>{j.mcw_doc}</b></>}</div></td>
                <td className="n">{rm(j.cost)}</td><td className="n">{rm(j.markup)}</td><td className="n"><b>{j.cost !== null ? rm(fee(j)) : ''}</b></td>
                <td><span className={'tag ' + tone}>{label}</span></td>
                <td style={{ minWidth: 220 }}>
                  {open && (
                    <details className="add"><summary>Edit price / payer</summary>
                      <form action={updateJob} className="form">
                        <input type="hidden" name="id" value={j.id} /><input type="hidden" name="step" value="save" />
                        <label>Contractor<input name="contractor" defaultValue={j.contractor ?? ''} /></label>
                        <label>Price RM<input name="cost" type="number" step="0.01" min="0" defaultValue={j.cost ?? ''} /></label>
                        <label>Handling fee RM<input name="markup" type="number" step="0.01" min="0" defaultValue={j.markup} /></label>
                        <label>Who pays<select name="payer" defaultValue={j.payer}>{Object.entries(PAYER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
                        <label className="wide">Note<input name="note" defaultValue={j.note ?? ''} /></label>
                        <div><button className="btn sm">Save</button></div>
                      </form>
                    </details>)}
                  {(j.status === 'reported') && <form action={updateJob}><input type="hidden" name="id" value={j.id} /><input type="hidden" name="step" value="ask_owner" /><button className="btn sm">Sent to owner for approval</button></form>}
                  {(j.status === 'reported' || j.status === 'waiting_owner') && (
                    <form action={updateJob} className="row" style={{ marginTop: 6 }}>
                      <input type="hidden" name="id" value={j.id} /><input type="hidden" name="step" value="approved" />
                      <input type="date" name="approved_on" defaultValue={today} max={today} required aria-label="Approved on" />
                      <input name="approval_note" placeholder="how (WhatsApp…)" style={{ width: 110 }} />
                      <button className="btn sm pri">Owner approved</button>
                    </form>)}
                  {j.status === 'approved' && <form action={updateJob} className="row" style={{ marginTop: 6 }}><input type="hidden" name="id" value={j.id} /><input type="hidden" name="step" value="done" /><input type="date" name="done_on" defaultValue={today} max={today} aria-label="Done on" /><button className="btn sm">Work done</button></form>}
                  {acc && (j.status === 'approved' || j.status === 'done') && <form action={invoiceJob} style={{ marginTop: 6 }}><input type="hidden" name="id" value={j.id} /><button className="btn sm pri">Invoice owner RM{rm(fee(j))}</button></form>}
                  {acc && j.status === 'invoiced' && (candidates.length
                    ? <form action={linkPayment} className="row" style={{ marginTop: 6 }}><input type="hidden" name="id" value={j.id} />
                        <select name="line_id">{candidates.map((l: any) => <option key={l.id} value={l.id}>{ddmmyy(l.txn_date)} RM{rm(l.amount)}</option>)}</select>
                        <button className="btn sm">This is the contractor payment</button></form>
                    : <div className="mute" style={{ fontSize: 12.5, marginTop: 6 }}>Pay RM{rm(j.cost)} to the contractor; the bank line is matched by unit and amount when ticked.</div>)}
                  {open && <form action={updateJob} style={{ marginTop: 6 }}><input type="hidden" name="id" value={j.id} /><input type="hidden" name="step" value="cancel" /><button className="btn sm">Cancel</button></form>}
                </td>
              </tr>);
          })}
            {!jobs?.length && <tr><td colSpan={8} className="mute">No repairs.</td></tr>}</tbody>
        </table>
      </div>
    </Shell>
  );
}
