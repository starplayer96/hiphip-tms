import { requireRole, ACCOUNTING } from '@/lib/supabase/server';
import { Shell } from '../shell';
import { rm, ddmmyy, monthName } from '@/lib/format';

export default async function Receipts() {
  const { db, staff } = await requireRole(ACCOUNTING);
  const [{ data: arrears }, { data: receipts }, { data: deposits }, { data: units }] = await Promise.all([
    db.from('v_arrears').select('*').order('days_late', { ascending: false }).limit(300),
    db.from('receipt').select('id, doc_no, received_on, total, payer_name, unit_id, tenancy_id').order('received_on', { ascending: false }).limit(50),
    db.from('v_deposits_held').select('*').order('unit_code'),
    db.from('unit').select('id, code'),
  ]);
  const code = (id: number) => units?.find(u => u.id === id)?.code ?? '';
  const owedTotal = (arrears ?? []).reduce((a, r) => a + Number(r.owed), 0);
  const depTotal = (deposits ?? []).reduce((a, r) => a + Number(r.security_held ?? 0) + Number(r.utility_held ?? 0), 0);

  return (
    <Shell staff={staff} title="Receipts and arrears">
      <div className="stats">
        <div className="card"><div className="mute">Rent owed by tenants</div><div className="big">RM{rm(owedTotal)}</div></div>
        <div className="card"><div className="mute">Deposits held</div><div className="big">RM{rm(depTotal)}</div></div>
      </div>
      <div className="card">
        <h2>Arrears <span className="mute" style={{ fontSize: 13 }}>agreed rent due, less what was received</span></h2>
        <table>
          <thead><tr><th>Unit</th><th>Room</th><th>Tenancy</th><th>Month</th><th className="n">Due</th><th className="n">Paid</th><th className="n">Owed</th><th className="n">Days late</th></tr></thead>
          <tbody>{(arrears ?? []).map(a => (
            <tr key={a.tenancy_id + a.period}>
              <td>{code(a.unit_id)}</td><td>{a.room}</td><td>{a.tenancy_id}</td><td>{monthName(a.period)}</td>
              <td className="n">{rm(a.due)}</td><td className="n">{rm(a.paid)}</td><td className="n"><b>{rm(a.owed)}</b></td>
              <td className="n">{a.days_late > 30 ? <span className="tag bad">{a.days_late}</span> : a.days_late}</td>
            </tr>))}
            {!arrears?.length && <tr><td colSpan={8} className="mute">No arrears.</td></tr>}</tbody>
        </table>
      </div>
      <div className="card">
        <h2>Latest receipts</h2>
        <table>
          <thead><tr><th>Date</th><th>Receipt</th><th>Unit</th><th>Tenancy</th><th>From</th><th className="n">Amount</th></tr></thead>
          <tbody>{(receipts ?? []).map(r => (
            <tr key={r.id}><td>{ddmmyy(r.received_on)}</td><td>{r.doc_no}</td><td>{code(r.unit_id)}</td><td>{r.tenancy_id}</td><td>{r.payer_name}</td><td className="n">{rm(r.total)}</td></tr>))}</tbody>
        </table>
      </div>
      <div className="card">
        <h2>Deposits held <span className="mute" style={{ fontSize: 13 }}>never owner income, never paid out</span></h2>
        <table>
          <thead><tr><th>Unit</th><th>Room</th><th>Tenancy</th><th className="n">Security</th><th className="n">Utility</th></tr></thead>
          <tbody>{(deposits ?? []).map(d => (
            <tr key={d.tenancy_id}><td>{d.unit_code}</td><td>{d.room}</td><td>{d.tenancy_id}</td><td className="n">{rm(d.security_held)}</td><td className="n">{rm(d.utility_held)}</td></tr>))}</tbody>
        </table>
      </div>
    </Shell>
  );
}
