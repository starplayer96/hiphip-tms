import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireStaff } from '@/lib/supabase/server';
import { Shell, Flash } from '../../shell';
import { addRoom, addTenancy, endTenancy, editTenancy } from '../actions';
import { rm, ddmmyy } from '@/lib/format';

type Q = { ok?: string; err?: string };

export default async function Unit({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Q> }) {
  const { id } = await params;
  const q = await searchParams;
  const { db, staff } = await requireStaff();
  const uid = Number(id);
  const { data: u } = await db.from('unit').select('*, project:project_id(name), owner:owner_id(display_name, email)').eq('id', uid).maybeSingle();
  if (!u) notFound();
  const [{ data: rooms }, { data: rules }] = await Promise.all([
    db.from('room').select('id, label').eq('unit_id', uid).order('label'),
    db.from('tms_rule').select('effective_from, rate, cap, reason').eq('unit_id', uid).order('effective_from', { ascending: false }),
  ]);
  const roomIds = (rooms ?? []).map(r => r.id);
  const { data: tens } = roomIds.length
    ? await db.from('tenancy').select('*, tenant:tenant_id(full_name, email)').in('room_id', roomIds).order('start_date', { ascending: false })
    : { data: [] as any[] };
  const tenantIds = (tens ?? []).map((t: any) => t.tenant_id).filter(Boolean);
  // Contacts: only admin and Customer Service can read them (database rule); others get none.
  const { data: contacts } = tenantIds.length ? await db.from('tenant_private').select('tenant_id, phone, ic_passport').in('tenant_id', tenantIds) : { data: [] as any[] };
  const contact = (tid: number) => (contacts ?? []).find((c: any) => c.tenant_id === tid) as { phone: string | null; ic_passport: string | null } | undefined;
  const today = new Date().toISOString().slice(0, 10);
  const isRunning = (t: any) => !t.actual_move_out && (!t.end_date || t.end_date >= today || t.holdover_since);
  const roomName = (rid: number) => rooms?.find(r => r.id === rid)?.label ?? '';
  const admin = staff.role === 'admin';
  const canTen = admin || staff.role === 'cs';
  const unit = u as any;
  const rule = rules?.[0];
  // TNB: Hip Hip pays it only for room rentals; for whole units the tenant pays and staff check the balance at move-in / move-out.
  const tnbAcct = String(unit.tnb_account ?? '').replace(/\D/g, '');
  const { data: tnb } = tnbAcct
    ? await db.from('tnb_snapshot').select('payable, taken_on').eq('account', tnbAcct).order('taken_on', { ascending: false }).limit(1).maybeSingle()
    : { data: null };

  return (
    <Shell staff={staff} title={unit.code} actions={<Link className="btn sm" href="/units">← All units</Link>}>
      <Flash ok={q.ok} err={q.err} />
      <div className="stats">
        <div className="card"><div className="mute">Owner</div><b>{unit.owner?.display_name}</b></div>
        <div className="card"><div className="mute">Project</div><b>{unit.project?.name ?? '—'}</b></div>
        <div className="card"><div className="mute">TMS</div>{unit.managed
          ? <b>{rule ? `${Number(rule.rate) * 100}%${rule.cap ? `, max RM${rm(rule.cap)}` : ''}` : '10% (default)'}</b>
          : <><b>No TMS charged</b>{unit.excluded_reason && <div className="mute">{unit.excluded_reason}</div>}</>}</div>
        <div className="card"><div className="mute">TNB {unit.tnb_account ? <span>· {unit.tnb_account}</span> : ''}</div>
          {unit.tnb_account
            ? <b>{tnb ? `RM${rm(tnb.payable)} on ${ddmmyy(tnb.taken_on)}` : 'no myTNB list yet'}</b>
            : <b>—</b>}
          <div className="mute" style={{ fontSize: 12.5 }}>{unit.is_room_rental ? 'Room rental: Hip Hip pays TNB' : 'Tenant pays TNB: check the balance at move-in / move-out'}</div></div>
        <div className="card"><div className="mute">SQL codes</div><b>{unit.sql_code ?? '—'}</b> {unit.rent_code && <span className="mute">/ {unit.rent_code}</span>}</div>
      </div>

      <div className="card">
        <h2>Tenancies</h2>
        <table>
          <thead><tr><th>Tenancy</th><th>Room</th><th>Tenant</th><th>Start</th><th>End</th><th className="n">Rent</th><th className="n">Deposit</th><th>Status</th>{canTen && <th>Move out</th>}</tr></thead>
          <tbody>{(tens ?? []).map((t: any) => (
            <tr key={t.id}>
              <td>{t.id}</td><td>{roomName(t.room_id)}</td><td>{t.tenant?.full_name}
                {canTen && contact(t.tenant_id)?.phone && <div className="mute" style={{ fontSize: 12.5 }}>{contact(t.tenant_id)!.phone}</div>}
                {t.reminders_paused && <span className="tag warn" title={t.reminder_pause_note ?? ''}>reminders paused</span>}</td>
              <td>{ddmmyy(t.start_date)}</td><td>{ddmmyy(t.end_date)}</td>
              <td className="n">{rm(t.agreed_rent)}</td><td className="n">{rm(Number(t.security_deposit) + Number(t.utility_deposit))}</td>
              <td>{t.actual_move_out ? <span className="tag">moved out {ddmmyy(t.actual_move_out)}</span>
                : t.holdover_since ? <span className="tag warn">holdover</span>
                : isRunning(t) ? <span className="tag">running</span> : <span className="tag warn">ended, no move-out date</span>}</td>
              {canTen && <td>{!t.actual_move_out && (
                <form action={endTenancy} className="row">
                  <input type="hidden" name="unit_id" value={uid} /><input type="hidden" name="tenancy_id" value={t.id} />
                  <input type="date" name="move_out" required /><button className="btn sm">End</button>
                </form>)}</td>}
            </tr>))}
            {!tens?.length && <tr><td colSpan={9} className="mute">No tenancies yet.</td></tr>}</tbody>
        </table>
      </div>

      {canTen && (tens ?? []).filter((t: any) => !t.actual_move_out).map((t: any) => {
        const c = contact(t.tenant_id);
        return (
          <details key={'e' + t.id} className="add card">
            <summary>Edit {t.id} · {t.tenant?.full_name}</summary>
            <form action={editTenancy} className="form">
              <input type="hidden" name="unit_id" value={uid} /><input type="hidden" name="tenancy_id" value={t.id} />
              <label>Tenant full name<input name="tenant_name" defaultValue={t.tenant?.full_name ?? ''} /></label>
              <label>Tenant email<input name="tenant_email" type="email" defaultValue={t.tenant?.email ?? ''} /></label>
              <label>Phone (private)<input name="phone" defaultValue={c?.phone ?? ''} /></label>
              {admin && <label>IC / passport (private)<input name="ic_passport" defaultValue={c?.ic_passport ?? ''} /></label>}
              <label>End date<input name="end_date" type="date" defaultValue={t.end_date ?? ''} /></label>
              {admin && <label>Agreed rent RM / month<input name="agreed_rent" type="number" step="0.01" min="0" defaultValue={t.agreed_rent ?? ''} /></label>}
              {admin && <label>Rent due day<input name="rent_due_day" type="number" min="1" max="28" defaultValue={t.rent_due_day} /></label>}
              <label className="wide">Agreement link (Google Drive)<input name="agreement_url" type="url" defaultValue={t.agreement_url ?? ''} /></label>
              <label className="wide">Notes<input name="notes" defaultValue={t.notes ?? ''} /></label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" name="reminders_paused" defaultChecked={t.reminders_paused} style={{ minHeight: 0 }} /> Pause rent reminders</label>
              <label>Why paused<input name="reminder_pause_note" defaultValue={t.reminder_pause_note ?? ''} placeholder="e.g. owner collecting directly" /></label>
              <div><button className="btn pri">Save</button></div>
            </form>
            {!admin && <p className="note">Rent and deposit changes are done by an admin.</p>}
          </details>
        );
      })}

      {canTen && (
        <details className="add card" open={!tens?.length}>
          <summary>+ Add a tenancy agreement</summary>
          <form action={addTenancy} className="form">
            <input type="hidden" name="unit_id" value={uid} />
            <label>Room<select name="room_id" required>{(rooms ?? []).map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select></label>
            <label>Tenant full name<input name="tenant_name" required placeholder="as in IC / passport" /></label>
            <label>Tenant email<input name="tenant_email" type="email" /></label>
            <label>IC / passport (private)<input name="ic_passport" placeholder="never on owner statements" /></label>
            <label>Phone (private)<input name="phone" placeholder="never on owner statements" /></label>
            <label>Start date<input name="start_date" type="date" required /></label>
            <label>End date<input name="end_date" type="date" /></label>
            <label>Agreed rent RM / month<input name="agreed_rent" type="number" step="0.01" min="0" required /></label>
            <label>Rent due day<input name="rent_due_day" type="number" min="1" max="28" defaultValue="1" /></label>
            <label>Security deposit RM<input name="security_deposit" type="number" step="0.01" min="0" defaultValue="0" /></label>
            <label>Utility deposit RM<input name="utility_deposit" type="number" step="0.01" min="0" defaultValue="0" /></label>
            <label>Renewal of (old tenancy)<select name="renewal_of" defaultValue=""><option value="">— new tenant —</option>{(tens ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.id} {t.tenant?.full_name}</option>)}</select></label>
            <label className="wide">Agreement link (Google Drive)<input name="agreement_url" type="url" placeholder="https://drive.google.com/…" /></label>
            <label className="wide">Notes<input name="notes" /></label>
            <label className="wide" style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" name="replace_ok" style={{ minHeight: 0 }} /> This replaces the current tenancy in that room (renewal or new tenant from the same date)</label>
            <div><button className="btn pri">Add tenancy</button></div>
          </form>
          <p className="note">Rent is due every month from the start date (part month at the start and at move-out). Deposits are held, never paid to the owner.</p>
        </details>
      )}

      {admin && (
        <details className="add card">
          <summary>+ Add a room</summary>
          <form action={addRoom} className="row">
            <input type="hidden" name="unit_id" value={uid} />
            <input name="label" required placeholder="Room 6 or Master Room" />
            <button className="btn">Add room</button>
          </form>
        </details>
      )}
    </Shell>
  );
}
