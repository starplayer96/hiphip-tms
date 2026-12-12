import Link from 'next/link';
import { requireStaff } from '@/lib/supabase/server';
import { Shell, Flash } from '../shell';
import { addUnit } from './actions';

type Q = { q?: string; all?: string; ok?: string; err?: string };

export default async function Units({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams;
  const { db, staff } = await requireStaff();
  const [{ data: units }, { data: projects }, { data: owners }, { data: rooms }, { data: tenancies }] = await Promise.all([
    db.from('unit').select('id, code, managed, archived_on, excluded_reason, is_room_rental, sql_code, project:project_id(name), owner:owner_id(display_name)').order('code'),
    db.from('project').select('id, name').order('name'),
    db.from('owner').select('id, display_name').eq('active', true).order('display_name'),
    db.from('room').select('id, unit_id'),
    db.from('tenancy').select('id, room_id, end_date, holdover_since, actual_move_out'),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const running = (tenancies ?? []).filter(t => !t.actual_move_out && (!t.end_date || t.end_date >= today || t.holdover_since));
  const roomUnit = new Map((rooms ?? []).map(r => [r.id, r.unit_id]));
  const count = (uid: number, list: { room_id: number }[]) => list.filter(t => roomUnit.get(t.room_id) === uid).length;
  const term = (q.q ?? '').toLowerCase();
  const removed = ((units ?? []) as any[]).filter(u => u.archived_on).length;
  const list = ((units ?? []) as any[]).filter(u => (q.all || !u.archived_on)).filter(u => !term || `${u.code} ${u.owner?.display_name ?? ''} ${u.project?.name ?? ''}`.toLowerCase().includes(term));

  return (
    <Shell staff={staff} title="Units and tenancies">
      <Flash ok={q.ok} err={q.err} />
      {staff.role === 'admin' && (
        <details className="add card">
          <summary>+ Add a unit</summary>
          <form action={addUnit} className="form">
            <label>Unit code (as in the Master Log)<input name="code" required placeholder="B12-05 Paradiso" /></label>
            <label>Project<select name="project_id" defaultValue=""><option value="">(new project, type below)</option>{(projects ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label>New project name<input name="new_project" placeholder="only if not in the list" /></label>
            <label>New project area (MCW numbers)<select name="new_project_area" defaultValue=""><option value="">choose</option><option value="DE">DE Desaru</option><option value="JB">JB Johor Bahru</option><option value="KL">KL Kuala Lumpur</option></select></label>
            <label>Owner<select name="owner_id" defaultValue=""><option value="">(new owner, type below)</option>{(owners ?? []).map(o => <option key={o.id} value={o.id}>{o.display_name}</option>)}</select></label>
            <label>New owner full name<input name="new_owner" placeholder="as in the SPA / IC" /></label>
            <label>Owner email<input name="owner_email" type="email" /></label>
            <label>Owner bank<input name="bank_name" placeholder="private, admin only" /></label>
            <label>Owner bank account no.<input name="bank_account" placeholder="never on statements" /></label>
            <label>Owner IC / company no.<input name="owner_ic" placeholder="never on statements" /></label>
            <label>SQL owner code (300-)<input name="sql_code" placeholder="300-T0040" pattern="300-[A-Za-z0-9]+" /></label>
            <label>SQL rent code (305-)<input name="rent_code" placeholder="optional" pattern="305-[A-Za-z0-9]+" /></label>
            <label>Rooms<select name="rooms" defaultValue="0"><option value="0">Whole unit (one tenant)</option>{[1,2,3,4,5,6,7,8].map(n => <option key={n} value={n}>{n} rooms</option>)}</select></label>
            <label>TMS %<input name="tms_rate" type="number" step="0.01" min="0" max="100" defaultValue="10" /></label>
            <label>TMS cap RM (optional)<input name="tms_cap" type="number" step="0.01" min="0" /></label>
            <label>TMS from<input name="tms_from" type="date" defaultValue="2027-01-01" /></label>
            <label>Reason if not 10%<input name="tms_reason" placeholder="e.g. agreed 8% in management agreement" /></label>
            <label>TNB account<input name="tnb_account" /></label>
            <label className="wide">Notes<input name="notes" /></label>
            <div><button className="btn pri">Add unit</button></div>
          </form>
        </details>
      )}
      <form className="row" style={{ marginBottom: 12 }}>
        <input name="q" defaultValue={q.q} placeholder="Search unit, owner or project" style={{ flex: 1, maxWidth: 360 }} />
        <label className="row" style={{ gap: 6 }}><input type="checkbox" name="all" value="1" defaultChecked={!!q.all} style={{ minHeight: 0 }} /> Show removed units ({removed})</label>
        <button className="btn">Search</button>
      </form>
      <div className="card">
        <table>
          <thead><tr><th>Unit</th><th>Project</th><th>Owner</th><th>Type</th><th className="n">Rooms</th><th className="n">Running tenancies</th><th>SQL code</th><th></th></tr></thead>
          <tbody>{list.map(u => (
            <tr key={u.id}>
              <td><Link href={`/units/${u.id}`}>{u.code}</Link></td>
              <td>{u.project?.name}</td>
              <td>{u.owner?.display_name}</td>
              <td>{u.is_room_rental === null ? <span className="tag warn">not set</span> : u.is_room_rental ? 'Rooms' : 'Whole'}</td>
              <td className="n">{(rooms ?? []).filter(r => r.unit_id === u.id).length}</td>
              <td className="n">{count(u.id, running)}</td>
              <td>{u.sql_code ?? <span className="tag warn">missing</span>}</td>
              <td>{u.archived_on ? <span className="tag" title={u.excluded_reason ?? ''}>removed</span> : !u.managed && <span className="tag" title={u.excluded_reason ?? ''}>no TMS</span>}</td>
            </tr>))}
            {!list.length && <tr><td colSpan={8} className="mute">No units found.</td></tr>}</tbody>
        </table>
      </div>
    </Shell>
  );
}
