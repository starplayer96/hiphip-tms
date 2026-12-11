import Link from 'next/link';
import { requireStaff, currentView } from '@/lib/supabase/server';
import { Shell, Flash } from './shell';
import { rm, period, monthName } from '@/lib/format';

export const dynamic = 'force-dynamic';

export default async function Today({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const q = await searchParams;
  const { db, staff } = await requireStaff();
  const view = await currentView(staff);
  const tile = (label: string, value: string, href: string) => (
    <Link href={href} className="card" style={{ textDecoration: 'none', color: 'inherit' }}><div className="mute">{label}</div><div className="big">{value}</div></Link>);
  const title = `Good day, ${staff.full_name.split(' ')[0]}`;

  if (view === 'cs') {
    const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kuala_Lumpur' })).toLocaleDateString('en-CA');
    const in30 = new Date(Date.parse(today) + 30 * 86400000).toISOString().slice(0, 10);
    const [{ data: arrears }, { count: followUps }, { count: ending }] = await Promise.all([
      db.from('v_arrears').select('tenancy_id, owed').limit(5000),
      db.from('contact_log').select('id', { count: 'exact', head: true }).lte('follow_up_on', today),
      db.from('tenancy').select('id', { count: 'exact', head: true }).is('actual_move_out', null).gte('end_date', today).lte('end_date', in30),
    ]);
    const owing = new Set((arrears ?? []).map(a => a.tenancy_id)).size;
    return (
      <Shell staff={staff} title={title}>
        <Flash err={q.err} />
        <div className="stats">
          {tile('Tenants owing rent', String(owing), '/arrears')}
          {tile('Rent owed', 'RM' + rm((arrears ?? []).reduce((a, r) => a + Number(r.owed), 0)), '/arrears')}
          {tile('Follow-up notes dated today or earlier', String(followUps ?? 0), '/arrears')}
          {tile('Agreements ending in 30 days', String(ending ?? 0), '/deposits?w=30')}
        </div>
      </Shell>
    );
  }

  const p = period();
  const countOf = (status: string) => db.from('bank_line').select('id', { count: 'exact', head: true }).eq('status', status);
  const [cAtt, cTick, { data: arrears }, { data: checks }, { data: lock }] = await Promise.all([
    countOf('Needs attention'), countOf('Waiting for tick'),
    db.from('v_arrears').select('owed').limit(5000),
    db.rpc('month_end_checks', { p_period: p }),
    db.from('month_lock').select('locked_at').eq('period', p).maybeSingle(),
  ]);
  const blocking = ((checks ?? []) as any[]).filter(c => c.blocking && c.items > 0).length;
  return (
    <Shell staff={staff} title={title}>
      <Flash err={q.err} />
      <div className="stats">
        {tile('Bank lines needing attention', String(cAtt.count ?? 0), '/bank?s=attention')}
        {tile('Waiting for tick', String(cTick.count ?? 0), '/bank?s=tick')}
        {tile('Rent owed by tenants', 'RM' + rm((arrears ?? []).reduce((a, r) => a + Number(r.owed), 0)), '/receipts')}
        {tile(`${monthName(p)} month-end`, lock ? 'Closed' : blocking ? `${blocking} checks open` : 'Ready to close', `/month-end?p=${p}`)}
      </div>
    </Shell>
  );
}
