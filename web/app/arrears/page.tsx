import Link from 'next/link';
import { requireStaff } from '@/lib/supabase/server';
import { Shell, Flash } from '../shell';
import { logContact, setPause } from './actions';
import { rm, ddmmyy, monthName } from '@/lib/format';

export const dynamic = 'force-dynamic';

const KINDS = { reminder: 'Reminder sent', enquiry: 'Enquiry', promise: 'Promise to pay', note: 'Note' } as const;
const CHANNELS = { whatsapp: 'WhatsApp', call: 'Call', sms: 'SMS', email: 'Email', visit: 'Visit', other: 'Other' } as const;

type Row = { tenancy_id: string; unit_id: number; room: string; period: string; owed: number; days_late: number };

export default async function Arrears({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const q = await searchParams;
  const { db, staff } = await requireStaff();
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kuala_Lumpur' })).toLocaleDateString('en-CA');
  const [{ data: arr }, { data: units }, { data: logs }] = await Promise.all([
    db.from('v_arrears').select('tenancy_id, unit_id, room, period, owed, days_late').order('period').limit(2000),
    db.from('unit').select('id, code'),
    db.from('contact_log').select('id, tenancy_id, kind, channel, note, follow_up_on, logged_by, logged_at').order('logged_at', { ascending: false }).limit(1000),
  ]);
  const byTen = new Map<string, Row[]>();
  for (const r of (arr ?? []) as Row[]) byTen.set(r.tenancy_id, [...(byTen.get(r.tenancy_id) ?? []), r]);
  const ids = [...byTen.keys()];
  const { data: tens } = ids.length
    ? await db.from('tenancy').select('id, tenant_id, reminders_paused, reminder_pause_note, tenant:tenant_id(full_name, email)').in('id', ids)
    : { data: [] as any[] };
  const tenantIds = (tens ?? []).map((t: any) => t.tenant_id).filter(Boolean);
  const { data: priv } = tenantIds.length ? await db.from('tenant_private').select('tenant_id, phone').in('tenant_id', tenantIds) : { data: [] as any[] };
  const code = (id: number) => units?.find(u => u.id === id)?.code ?? '';
  const lastLog = (id: string) => (logs ?? []).find(l => l.tenancy_id === id);
  const canEdit = staff.role === 'admin' || staff.role === 'cs';

  const rows = ids.map(id => {
    const list = byTen.get(id)!;
    const t: any = (tens ?? []).find((x: any) => x.id === id) ?? {};
    const phone = (priv ?? []).find((p: any) => p.tenant_id === t.tenant_id)?.phone as string | undefined;
    return { id, unit: code(list[0].unit_id), unitId: list[0].unit_id, room: list[0].room, months: list.map(r => monthName(r.period)).join(', '),
      owed: list.reduce((a, r) => a + Number(r.owed), 0), late: Math.max(...list.map(r => r.days_late)),
      name: t.tenant?.full_name ?? '', email: t.tenant?.email ?? '', phone, paused: !!t.reminders_paused, why: t.reminder_pause_note, last: lastLog(id) };
  }).sort((a, b) => b.late - a.late);
  const due = (logs ?? []).filter(l => l.follow_up_on && l.follow_up_on <= today && lastLog(l.tenancy_id)?.id === l.id);
  const wa = (p?: string) => p ? 'https://wa.me/' + p.replace(/\D/g, '').replace(/^0/, '60') : null;

  return (
    <Shell staff={staff} title="Rent follow-up">
      <Flash ok={q.ok} err={q.err} />
      <div className="stats">
        <div className="card"><div className="mute">Tenants owing rent</div><div className="big">{rows.length}</div></div>
        <div className="card"><div className="mute">Total owed</div><div className="big">RM{rm(rows.reduce((a, r) => a + r.owed, 0))}</div></div>
        <div className="card"><div className="mute">Follow-ups due today or earlier</div><div className="big">{due.length}</div></div>
        <div className="card"><div className="mute">Reminders paused</div><div className="big">{rows.filter(r => r.paused).length}</div></div>
      </div>

      {due.length > 0 && (
        <div className="card">
          <h2>Follow-ups due</h2>
          <table><thead><tr><th>Due</th><th>Tenancy</th><th>Last note</th><th>By</th></tr></thead>
            <tbody>{due.map(l => <tr key={l.id}><td>{ddmmyy(l.follow_up_on)}</td><td>{l.tenancy_id}</td><td>{KINDS[l.kind as keyof typeof KINDS]}: {l.note}</td><td>{l.logged_by}</td></tr>)}</tbody></table>
        </div>
      )}

      <div className="card">
        <h2>Who owes rent <span className="mute" style={{ fontSize: 13 }}>agreed rent due, less what was received; most overdue first</span></h2>
        <p className="note">Rent is only marked paid once the bank line is ticked by Accounts. Log every reminder here so the next person can see it. WhatsApp sending from the app comes later; for now the WhatsApp link opens the chat on your phone or computer.</p>
        <table>
          <thead><tr><th>Unit / room</th><th>Tenant and contact</th><th>Months</th><th className="n">Owed</th><th className="n">Days late</th><th>Last contact</th><th></th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.id}>
              <td><Link href={`/units/${r.unitId}`}>{r.unit}</Link><div className="mute" style={{ fontSize: 12.5 }}>{r.room} · {r.id}</div></td>
              <td>{r.name}
                <div className="mute" style={{ fontSize: 12.5 }}>
                  {r.phone ? <>{r.phone}{wa(r.phone) && <> · <a href={wa(r.phone)!} target="_blank" rel="noreferrer">WhatsApp</a></>}</> : 'no phone on file'}
                  {r.email && <> · {r.email}</>}</div>
                {r.paused && <span className="tag warn" title={r.why ?? ''}>reminders paused{r.why ? `: ${r.why}` : ''}</span>}</td>
              <td style={{ fontSize: 13 }}>{r.months}</td>
              <td className="n"><b>{rm(r.owed)}</b></td>
              <td className="n">{r.late > 30 ? <span className="tag bad">{r.late}</span> : r.late}</td>
              <td style={{ fontSize: 13 }}>{r.last ? <>{ddmmyy(r.last.logged_at.slice(0, 10))} {KINDS[r.last.kind as keyof typeof KINDS]} ({CHANNELS[r.last.channel as keyof typeof CHANNELS]}){r.last.note ? `: ${r.last.note}` : ''}{r.last.follow_up_on && <div className="mute">follow up {ddmmyy(r.last.follow_up_on)}</div>}</> : <span className="mute">none yet</span>}</td>
              <td>
                <details className="add"><summary>Log</summary>
                  <form action={logContact} className="form" style={{ minWidth: 260 }}>
                    <input type="hidden" name="tenancy_id" value={r.id} />
                    <label>What<select name="kind">{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
                    <label>How<select name="channel">{Object.entries(CHANNELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
                    <label className="wide">Note<input name="note" placeholder="e.g. will pay on 15th" /></label>
                    <label>Follow up on<input name="follow_up_on" type="date" /></label>
                    <div><button className="btn pri sm">Save</button></div>
                  </form>
                </details>
                {canEdit && (
                  <form action={setPause} className="row" style={{ marginTop: 6 }}>
                    <input type="hidden" name="tenancy_id" value={r.id} /><input type="hidden" name="pause" value={r.paused ? '0' : '1'} />
                    {!r.paused && <input name="why" placeholder="why pause" style={{ width: 110 }} />}
                    <button className="btn sm">{r.paused ? 'Restart reminders' : 'Pause'}</button>
                  </form>
                )}
              </td>
            </tr>))}
            {!rows.length && <tr><td colSpan={7} className="mute">Nobody owes rent.</td></tr>}</tbody>
        </table>
      </div>
    </Shell>
  );
}
