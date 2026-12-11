'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { postSplit } from './actions';

type Month = { period: string; owed: number; rent_due_id: number | null };
type Line = { fee_code: string; amount: string; rent_due_id: string; note: string };

export function SplitForm({ lineId, amount, isAgent, tenancy, months, fees }:
  { lineId: number; amount: number; isAgent: boolean; tenancy: string; months: Month[]; fees: { code: string; name: string; toConfirm: boolean }[] }) {
  // Start with the oldest unpaid months filled in
  const start: Line[] = []; let left = amount;
  for (const m of months) { if (left <= 0) break; const a = Math.min(left, m.owed); start.push({ fee_code: 'rent', amount: a.toFixed(2), rent_due_id: String(m.rent_due_id ?? ''), note: '' }); left -= a; }
  if (!start.length) start.push({ fee_code: 'rent', amount: amount.toFixed(2), rent_due_id: '', note: '' });
  const [lines, setLines] = useState<Line[]>(start);
  const [agentFee, setAgentFee] = useState('0.00');
  const [err, setErr] = useState('');
  const [busy, go] = useTransition();
  const router = useRouter();

  const total = lines.reduce((a, l) => a + (Number(l.amount) || 0), 0);
  const toSplit = Math.round((amount + (Number(agentFee) || 0) - total) * 100) / 100;
  const set = (i: number, k: keyof Line, v: string) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const label = (p: string) => new Date(p + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });

  return (
    <div className="card">
      <h2>Lines {isAgent && <span className="tag warn">Agent remittance: enter the agent fee they kept</span>}</h2>
      {err && <div className="err">{err}</div>}
      <table>
        <thead><tr><th>Fee</th><th>For month</th><th className="n">Amount (RM)</th><th>Note</th><th></th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td><select value={l.fee_code} onChange={e => set(i, 'fee_code', e.target.value)} aria-label="Fee">
                {fees.map(f => <option key={f.code} value={f.code}>{f.name}{f.toConfirm ? ' (Kelly to confirm: owner or Hip Hip income)' : ''}</option>)}</select></td>
              <td>{l.fee_code === 'rent' || l.fee_code === 'tenant_paid_repair' ? (
                <select value={l.rent_due_id} onChange={e => set(i, 'rent_due_id', e.target.value)} aria-label="Month">
                  <option value="">Not a billed month (advance / credit)</option>
                  {months.map(m => <option key={m.period} value={m.rent_due_id ?? ''}>{label(m.period)}: owes RM{m.owed.toFixed(2)}</option>)}
                </select>) : <span className="mute">—</span>}</td>
              <td className="n"><input inputMode="decimal" value={l.amount} onChange={e => set(i, 'amount', e.target.value)} style={{ width: 110, textAlign: 'right' }} aria-label="Amount" /></td>
              <td><input value={l.note} onChange={e => set(i, 'note', e.target.value)} placeholder={l.rent_due_id ? '' : 'Required: e.g. credit for next month'} aria-label="Note" /></td>
              <td><button className="btn sm" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} disabled={lines.length === 1}>Remove</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 10, justifyContent: 'space-between' }}>
        <button className="btn sm" onClick={() => setLines(ls => [...ls, { fee_code: 'rent', amount: toSplit > 0 ? toSplit.toFixed(2) : '0.00', rent_due_id: '', note: '' }])}>Add a line</button>
        <label>Agent fee kept (RM) <input inputMode="decimal" value={agentFee} onChange={e => setAgentFee(e.target.value)} style={{ width: 100, textAlign: 'right' }} /></label>
        <span className={toSplit === 0 ? 'tag' : 'tag bad'} style={{ fontSize: 14 }}>Left to split: RM{toSplit.toFixed(2)}</span>
        <button className="btn pri" disabled={busy || toSplit !== 0} onClick={() => go(async () => {
          setErr('');
          const r = await postSplit(lineId, tenancy, lines.map(l => ({ ...l, amount: Number(l.amount) })), Number(agentFee) || 0);
          if (r.error) setErr(r.error); else { router.push(`/bank?s=posted&ok=${encodeURIComponent('Posted ' + r.doc)}`); router.refresh(); }
        })}>{busy ? 'Posting…' : 'Post receipt'}</button>
      </div>
      <p className="note" style={{ marginTop: 10 }}>The split must reach zero. Deposits go to deposits held, never to the owner. Agent fee posts as money out on the owner statement.</p>
    </div>
  );
}
