import Link from 'next/link';
import { requireRole, ACCOUNTING } from '@/lib/supabase/server';
import { Shell, Flash } from '../shell';
import { runStep } from './actions';
import { period, monthName, shiftMonth, thisMonth } from '@/lib/format';
import { SHEETS, type SheetKey, type PaymentRow } from '@/lib/sql-import';

export default async function MonthEnd({ searchParams }: { searchParams: Promise<{ p?: string; ok?: string; err?: string }> }) {
  const q = await searchParams;
  const p = period(q.p);
  const { db, staff } = await requireRole(ACCOUNTING);
  const monthEnd = new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const [{ data: checks }, { data: lock }, { data: inv }, { data: pays }] = await Promise.all([
    db.rpc('month_end_checks', { p_period: p }),
    db.from('month_lock').select('locked_by, locked_at').eq('period', p).maybeSingle(),
    db.rpc('sql_invoice_export', { p_period: p }),
    db.rpc('sql_payment_export', { p_from: p, p_to: monthEnd }),
  ]);
  const payments = (pays ?? []) as PaymentRow[];
  const payProblems = payments.filter(r => r.problem);
  const invoices = (inv ?? []) as { doc_no: string; company_name: string; amount: number; problem: string | null }[];
  const invProblems = invoices.filter(r => r.problem);
  const rows = (checks ?? []) as { check_name: string; items: number; blocking: boolean; detail: string }[];
  const blocking = rows.filter(c => c.blocking && c.items > 0).length;
  const canRun = staff.role === 'admin' || staff.role === 'accounts';
  const Step = ({ n, step, label, note, admin }: { n: number; step: string; label: string; note: string; admin?: boolean }) => (
    <tr><td>{n}</td><td><b>{label}</b><div className="mute" style={{ fontSize: 13 }}>{note}</div></td>
      <td>{!lock && (admin ? staff.role === 'admin' : canRun) && (
        <form action={runStep}><input type="hidden" name="period" value={p} /><input type="hidden" name="step" value={step} />
          <button className={'btn sm' + (step === 'close' ? ' pri' : '')} disabled={step === 'close' && blocking > 0}>Run</button></form>)}</td></tr>
  );
  return (
    <Shell staff={staff} title={`Month-end · ${monthName(p)}`} actions={<>
      <Link className="btn sm" href={`/month-end?p=${shiftMonth(p, -1)}`}>← Prev</Link>
      {shiftMonth(p, 1) <= thisMonth() && <Link className="btn sm" href={`/month-end?p=${shiftMonth(p, 1)}`}>Next →</Link>}</>}>
      <Flash ok={q.ok} err={q.err} />
      {lock && <div className="okmsg">Closed by {lock.locked_by} on {new Date(lock.locked_at).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' })}. Corrections go into the next month as adjustments.</div>}
      <div className="card">
        <h2>Steps</h2>
        <table><tbody>
          <Step n={1} step="rentroll" label="Rent roll" note="Creates each tenancy's rent-due line for the month from the agreed rent (safe to run again)." />
          <Step n={2} step="tms" label="Post TMS" note="10% (or the unit's own rate and cap) of the agreed rent, one charge per unit, dated the last day of the month." />
          <Step n={3} step="build" label="Build statements" note="Deducts everything first; payout is only what is above zero. Rebuild after any change." />
          <tr><td>4</td><td><b>Approve statements</b><div className="mute" style={{ fontSize: 13 }}>Kelly checks and approves on the statements page.</div></td>
            <td><Link className="btn sm" href={`/statements?p=${p}`}>Open</Link></td></tr>
          <tr><td>5</td><td><b>Export invoices to SQL Account</b><div className="mute" style={{ fontSize: 13 }}>
            {invoices.length - invProblems.length} of {invoices.length} invoices ready (TMS, reimbursements, repairs, agent fees). Rows with a problem are left out of the file and listed below.</div></td>
            <td>{invoices.length > invProblems.length && <a className="btn sm" href={`/month-end/sql-export?p=${p}`}>Download CSV</a>}</td></tr>
          <tr><td>6</td><td><b>Export bank payments to SQL Account</b><div className="mute" style={{ fontSize: 13 }}>
            Posted bank lines of the month, one file per import screen, in this order (as in the v6.9 sheet). Back up SQL and test one row first.</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>{(Object.keys(SHEETS) as SheetKey[]).map(k => {
              const n = payments.filter(r => r.sheet === SHEETS[k].sheet && !r.problem).length;
              return <a key={k} className="btn sm" href={`/month-end/sql-payments?p=${p}&sheet=${k}`} title={`File > Import > ${SHEETS[k].menu}`}>{SHEETS[k].title} ({n})</a>;
            })}</div></td><td></td></tr>
          <Step n={7} step="close" label="Close the month" note="Locks the month. Only possible when every check below is zero." admin />
        </tbody></table>
      </div>
      {payProblems.length > 0 && <div className="card">
        <h2>Bank payments not in the SQL files <span className="tag bad">{payProblems.length}</span></h2>
        <table><thead><tr><th>Doc</th><th>Date</th><th className="n">RM</th><th>Why</th></tr></thead>
          <tbody>{payProblems.map(r => <tr key={r.bank_line_id}><td>{r.doc_no}</td><td>{r.doc_date}</td><td className="n">{Number(r.amount).toFixed(2)}</td><td className="mute">{r.problem}</td></tr>)}</tbody></table>
      </div>}
      {invProblems.length > 0 && <div className="card">
        <h2>Invoices not in the SQL file <span className="tag bad">{invProblems.length}</span></h2>
        <table><thead><tr><th>Doc</th><th>Customer</th><th className="n">RM</th><th>Why</th></tr></thead>
          <tbody>{invProblems.map(r => <tr key={r.doc_no}><td>{r.doc_no}</td><td>{r.company_name}</td><td className="n">{Number(r.amount).toFixed(2)}</td><td className="mute">{r.problem}</td></tr>)}</tbody></table>
      </div>}
      <div className="card">
        <h2>Checks {blocking > 0 ? <span className="tag bad">{blocking} stopping the close</span> : <span className="tag">Ready to close</span>}</h2>
        <table>
          <thead><tr><th>Check</th><th className="n">Items</th><th>What to do</th></tr></thead>
          <tbody>{rows.map(c => (
            <tr key={c.check_name}><td>{c.check_name}{!c.blocking && <span className="mute"> (for information)</span>}</td>
              <td className="n">{c.items > 0 && c.blocking ? <span className="tag bad">{c.items}</span> : c.items}</td><td className="mute">{c.detail}</td></tr>))}</tbody>
        </table>
      </div>
    </Shell>
  );
}
