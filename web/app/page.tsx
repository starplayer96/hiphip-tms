import Link from 'next/link';
import { requireStaff } from '@/lib/supabase/server';
import { Shell, Flash } from './shell';
import { rm, period, monthName } from '@/lib/format';

export const dynamic = 'force-dynamic';

export default async function Today({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const q = await searchParams;
  const { db, staff } = await requireStaff();
  const p = period();
  const countOf = (status: string) => db.from('bank_line').select('id', { count: 'exact', head: true }).eq('status', status);
  const [cAtt, cTick, { data: arrears }, { data: checks }, { data: lock }] = await Promise.all([
    countOf('Needs attention'), countOf('Waiting for tick'),
    db.from('v_arrears').select('owed'),
    db.rpc('month_end_checks', { p_period: p }),
    db.from('month_lock').select('locked_at').eq('period', p).maybeSingle(),
  ]);
  const n = (s: string) => String((s === 'Needs attention' ? cAtt.count : cTick.count) ?? 0);
  const blocking = ((checks ?? []) as any[]).filter(c => c.blocking && c.items > 0).length;
  const tile = (label: string, value: string, href: string) => (
    <Link href={href} className="card" style={{ textDecoration: 'none', color: 'inherit' }}><div className="mute">{label}</div><div className="big">{value}</div></Link>);
  return (
    <Shell staff={staff} title={`Good day, ${staff.full_name.split(' ')[0]}`}>
      <Flash err={q.err} />
      <div className="stats">
        {tile('Bank lines needing attention', n('Needs attention'), '/bank?s=attention')}
        {tile('Waiting for tick', n('Waiting for tick'), '/bank?s=tick')}
        {tile('Rent owed by tenants', 'RM' + rm((arrears ?? []).reduce((a, r) => a + Number(r.owed), 0)), '/receipts')}
        {(staff.role === 'admin' || staff.role === 'accounts') &&
          tile(`${monthName(p)} month-end`, lock ? 'Closed' : blocking ? `${blocking} checks open` : 'Ready to close', `/month-end?p=${p}`)}
      </div>
    </Shell>
  );
}
