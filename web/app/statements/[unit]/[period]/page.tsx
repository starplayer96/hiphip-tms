import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireRole, ACCOUNTING } from '@/lib/supabase/server';
import { loadStatement } from '@/lib/statement';
import { Shell } from '../../../shell';
import { rm, ddmmyy, monthName } from '@/lib/format';

export default async function StatementView({ params }: { params: Promise<{ unit: string; period: string }> }) {
  const { unit, period } = await params;
  const { db, staff } = await requireRole(ACCOUNTING);
  const s = await loadStatement(db, Number(unit), period);
  if (!s) notFound();
  return (
    <Shell staff={staff} title={`${s.unitCode} · ${monthName(period)}`} actions={<>
      <Link className="btn sm" href={`/statements?p=${period}`}>All statements</Link>
      <a className="btn pri sm" href={`/statements/${unit}/${period}/pdf`}>PDF</a></>}>
      {s.partNote && <div className="warnbox">{s.partNote}</div>}
      <div className="card">
        <p style={{ marginTop: 0 }}>Owner: <b>{s.ownerName}</b> {s.approved ? <span className="tag">Approved</span> : <span className="tag warn">Draft</span>}</p>
        <table>
          <thead><tr><th>Date</th><th>Document</th><th>Description</th><th className="n">In</th><th className="n">Out</th></tr></thead>
          <tbody>
            <tr><td></td><td></td><td><b>Balance brought forward</b></td><td className="n">{s.opening >= 0 ? rm(s.opening) : ''}</td><td className="n">{s.opening < 0 ? rm(-s.opening) : ''}</td></tr>
            {s.lines.map((l, i) => (<tr key={i}><td>{ddmmyy(l.line_date)}</td><td>{l.doc_no}</td><td>{l.description}</td><td className="n">{rm(l.money_in)}</td><td className="n">{rm(l.money_out)}</td></tr>))}
            <tr><td colSpan={3} className="n">Total in / deducted</td><td className="n">{rm(s.totalIn)}</td><td className="n">{rm(s.totalOut)}</td></tr>
            <tr><td colSpan={4} className="n"><b>Paid to owner</b></td><td className="n"><b>{rm(s.payout)}</b></td></tr>
            <tr><td colSpan={4} className="n"><b>{s.closing < 0 ? 'Owed by owner, carried forward' : 'Carried forward'}</b></td><td className="n"><b>{rm(s.closing)}</b></td></tr>
          </tbody>
        </table>
      </div>
    </Shell>
  );
}
