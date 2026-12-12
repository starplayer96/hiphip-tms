import Link from 'next/link';
import { requireRole, ACCOUNTING } from '@/lib/supabase/server';
import { Shell, Flash } from '../shell';
import { editOwner, archiveOwner } from '../units/actions';

export const dynamic = 'force-dynamic';
type Q = { q?: string; all?: string; edit?: string; ok?: string; err?: string };

export default async function Owners({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams;
  const { db, staff } = await requireRole(ACCOUNTING);
  const admin = staff.role === 'admin';
  const [{ data: owners }, { data: units }] = await Promise.all([
    db.from('owner').select('id, display_name, legal_name, email, sql_code, active, archived_on, notes').order('display_name'),
    db.from('unit').select('id, code, owner_id, archived_on').order('code'),
  ]);
  const term = (q.q ?? '').toLowerCase();
  const all = (owners ?? []) as any[];
  const list = all.filter(o => q.all || o.active).filter(o => !term || `${o.display_name} ${o.legal_name} ${o.email ?? ''}`.toLowerCase().includes(term));
  const unitsOf = (id: number) => (units ?? []).filter(u => u.owner_id === id);
  const noEmail = all.filter(o => o.active && !o.email).length;

  return (
    <Shell staff={staff} title="Owners">
      <Flash ok={q.ok} err={q.err} />
      <form className="row" style={{ marginBottom: 12 }}>
        <input name="q" defaultValue={q.q} placeholder="Search owner name or email" style={{ flex: 1, maxWidth: 360 }} />
        <label className="row" style={{ gap: 6 }}><input type="checkbox" name="all" value="1" defaultChecked={!!q.all} style={{ minHeight: 0 }} /> Show archived owners</label>
        <button className="btn">Search</button>
      </form>
      {noEmail > 0 && <div className="warnbox">{noEmail} active owner{noEmail === 1 ? ' has' : 's have'} no email yet (needed to send statements).</div>}
      <div className="card">
        <table>
          <thead><tr><th>Owner</th><th>Email</th><th>Units</th><th>Status</th>{admin && <th></th>}</tr></thead>
          <tbody>{list.map(o => (
            <tr key={o.id}>
              <td><b>{o.display_name}</b>{o.legal_name !== o.display_name && <div className="mute" style={{ fontSize: 12.5 }}>{o.legal_name}</div>}
                {admin && String(q.edit) === String(o.id) && (
                  <form action={editOwner} className="form" style={{ marginTop: 8 }}>
                    <input type="hidden" name="owner_id" value={o.id} /><input type="hidden" name="back" value="/owners" />
                    <label>Name on statements<input name="display_name" defaultValue={o.display_name} /></label>
                    <label>Full legal name<input name="legal_name" defaultValue={o.legal_name} /></label>
                    <label>Email<input name="email" type="email" defaultValue={o.email ?? ''} /></label>
                    <label className="wide">Notes<input name="notes" defaultValue={o.notes ?? ''} /></label>
                    <div><button className="btn pri sm">Save</button> <Link className="btn sm" href="/owners">Cancel</Link></div>
                  </form>)}</td>
              <td>{o.email ?? <span className="tag warn">missing</span>}</td>
              <td>{unitsOf(o.id).map(u => <div key={u.id}><Link href={`/units/${u.id}`}>{u.code}</Link>{u.archived_on && <span className="mute"> (removed)</span>}</div>)}</td>
              <td>{o.active ? 'Active' : <span className="tag">archived</span>}</td>
              {admin && <td style={{ whiteSpace: 'nowrap' }}>
                <Link className="btn sm" href={`/owners?edit=${o.id}${q.all ? '&all=1' : ''}`}>Edit</Link>{' '}
                <form action={archiveOwner} style={{ display: 'inline' }}>
                  <input type="hidden" name="owner_id" value={o.id} /><input type="hidden" name="what" value={o.active ? 'archive' : 'restore'} />
                  <button className="btn sm">{o.active ? 'Archive' : 'Restore'}</button>
                </form>{' '}
                {unitsOf(o.id).length === 0 && <form action={archiveOwner} style={{ display: 'inline' }}>
                  <input type="hidden" name="owner_id" value={o.id} /><input type="hidden" name="what" value="delete" />
                  <button className="btn sm">Delete</button>
                </form>}
              </td>}
            </tr>))}
            {!list.length && <tr><td colSpan={5} className="mute">No owners found.</td></tr>}</tbody>
        </table>
        <p className="note">Archive an owner who has left Hip Hip: their statements and history stay. Delete is only offered for an owner with no units. Bank and IC details are edited on the unit page (admin only).</p>
      </div>
    </Shell>
  );
}
