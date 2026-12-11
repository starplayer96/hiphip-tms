import Link from 'next/link';
import { requireRole, ACCOUNTING } from '@/lib/supabase/server';
import { Shell, Flash } from '../shell';
import { approve } from './actions';
import { partMonthNote } from '@/lib/statement';
import { rm, period, monthName, shiftMonth, thisMonth } from '@/lib/format';

export default async function Statements({ searchParams }: { searchParams: Promise<{ p?: string; ok?: string; err?: string }> }) {
  const q = await searchParams;
  const p = period(q.p);
  const { db, staff } = await requireRole(ACCOUNTING);
  const partNote = await partMonthNote(db, p);
  const { data } = await db.from('statement').select('*, unit:unit_id(code, owner:owner_id(display_name))').eq('period', p).order('unit_id');
  const rows = (data ?? []) as any[];
  const waiting = rows.filter(r => !r.approved_at);
  return (
    <Shell staff={staff} title={`Owner statements · ${monthName(p)}`} actions={<>
      <Link className="btn sm" href={`/statements?p=${shiftMonth(p, -1)}`}>← Prev</Link>
      {shiftMonth(p, 1) <= thisMonth() && <Link className="btn sm" href={`/statements?p=${shiftMonth(p, 1)}`}>Next →</Link>}</>}>
      <Flash ok={q.ok} err={q.err} />
      {partNote && rows.length > 0 && <div className="warnbox">{partNote}</div>}
      <p className="note">Built on the Month-end page. Each statement shows money in, everything deducted, the payout (only what is above zero) and the balance carried forward. No IC, phone or bank numbers appear on them.</p>
      {staff.role === 'admin' && waiting.length > 0 && (
        <form action={approve} className="row" style={{ marginBottom: 12 }}>
          <input type="hidden" name="period" value={p} /><input type="hidden" name="units" value={waiting.map(r => r.unit_id).join(',')} />
          <button className="btn pri">Approve all {waiting.length} drafts</button>
          <span className="note" style={{ margin: 0 }}>Open a few PDFs first. A statement whose figures changed since it was built is refused.</span>
        </form>
      )}
      <div className="card">
        <table>
          <thead><tr><th>Unit</th><th>Owner</th><th className="n">Opening</th><th className="n">In</th><th className="n">Out</th><th className="n">Payout</th><th className="n">Carried forward</th><th>Status</th><th></th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.id}>
              <td>{r.unit?.code}</td><td>{r.unit?.owner?.display_name}</td>
              <td className="n">{rm(r.opening)}</td><td className="n">{rm(r.total_in)}</td><td className="n">{rm(r.total_out)}</td>
              <td className="n"><b>{rm(r.payout)}</b></td>
              <td className="n">{Number(r.closing) < 0 ? <span className="tag bad">{rm(r.closing)}</span> : rm(r.closing)}</td>
              <td>{r.approved_at ? <span className="tag">Approved</span> : <span className="tag warn">Draft</span>}</td>
              <td style={{ whiteSpace: 'nowrap' }}><Link className="btn sm" href={`/statements/${r.unit_id}/${p}`}>View</Link>{' '}
                <a className="btn sm" href={`/statements/${r.unit_id}/${p}/pdf`}>PDF</a></td>
            </tr>))}
            {!rows.length && <tr><td colSpan={9} className="mute">No statements for this month yet. Build them on the Month-end page.</td></tr>}</tbody>
        </table>
      </div>
    </Shell>
  );
}
