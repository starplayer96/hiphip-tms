import Link from 'next/link';
import { requireStaff } from '@/lib/supabase/server';
import { Shell } from './shell';
import { rm, period, monthName } from '@/lib/format';

export default async function Today() {
  const { db, staff } = await requireStaff();
  const p = period();
  const [{ data: lines }, { data: arrears }, { data: checks }] = await Promise.all([
    db.from('bank_line').select('status'),
    db.from('v_arrears').select('owed'),
    db.rpc('month_end_checks', { p_period: p }),
  ]);
  const n = (s: string) => (lines ?? []).filter(l => l.status === s).length;
  const blocking = ((checks ?? []) as any[]).filter(c => c.blocking && c.items > 0).length;
  const tile = (label: string, value: string, href: string) => (
    <Link href={href} className="card" style={{ textDecoration: 'none', color: 'inherit' }}><div className="mute">{label}</div><div className="big">{value}</div></Link>);
  return (
    <Shell staff={staff} title={`Good day, ${staff.full_name.split(' ')[0]}`}>
      <div className="stats">
        {tile('Bank lines needing attention', String(n('Needs attention')), '/bank?s=attention')}
        {tile('Waiting for tick', String(n('Waiting for tick')), '/bank?s=tick')}
        {tile('Rent owed by tenants', 'RM' + rm((arrears ?? []).reduce((a, r) => a + Number(r.owed), 0)), '/receipts')}
        {tile(`${monthName(p)} month-end`, blocking ? `${blocking} checks open` : 'Ready', `/month-end?p=${p}`)}
      </div>
    </Shell>
  );
}
