import Link from 'next/link';
import { requireStaff } from '@/lib/supabase/server';
import { Shell } from '../shell';
import { rm, ddmmyy } from '@/lib/format';

export const dynamic = 'force-dynamic';

type T = {
  id: string; start_date: string | null; end_date: string | null; actual_move_out: string | null; holdover_since: string | null;
  agreed_rent: number | null; security_deposit: number; utility_deposit: number; renewal_of: string | null;
  tenant: { full_name: string } | null; room: { label: string; unit: { id: number; code: string } | null } | null;
};

const todayMYT = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kuala_Lumpur' })).toLocaleDateString('en-CA');
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

export default async function Deposits({ searchParams }: { searchParams: Promise<{ w?: string }> }) {
  const q = await searchParams;
  const within = [30, 60, 90, 180].includes(Number(q.w)) ? Number(q.w) : 90;
  const { db, staff } = await requireStaff();
  const today = todayMYT();
  const [{ data: tens }, { data: moves }] = await Promise.all([
    db.from('tenancy').select('id, start_date, end_date, actual_move_out, holdover_since, agreed_rent, security_deposit, utility_deposit, renewal_of, tenant:tenant_id(full_name), room:room_id(label, unit:unit_id(id, code))').limit(5000),
    db.from('deposit_movement').select('tenancy_id, kind, amount').limit(10000),
  ]);
  const all = (tens ?? []) as unknown as T[];
  const renewedIds = new Set(all.map(t => t.renewal_of).filter(Boolean));
  const held = new Map<string, { received: number; refunded: number }>();
  for (const m of moves ?? []) {
    const h = held.get(m.tenancy_id) ?? { received: 0, refunded: 0 };
    if (Number(m.amount) >= 0) h.received += Number(m.amount); else h.refunded += -Number(m.amount);
    held.set(m.tenancy_id, h);
  }
  const agreed = (t: T) => Number(t.security_deposit) + Number(t.utility_deposit);
  const unitCell = (t: T) => t.room?.unit ? <Link href={`/units/${t.room.unit.id}`}>{t.room.unit.code}</Link> : '—';

  // Renewals: still living there, not yet renewed, agreement ends within the window or has already ended (holdover).
  const running = all.filter(t => !t.actual_move_out);
  const renewals = running
    .filter(t => t.end_date && !renewedIds.has(t.id) && days(today, t.end_date) <= within)
    .sort((a, b) => a.end_date!.localeCompare(b.end_date!));

  // Deposit refunds: tenant moved out, and less has gone back than the agreed deposits.
  const refunds = all
    .filter(t => t.actual_move_out && agreed(t) > (held.get(t.id)?.refunded ?? 0))
    .sort((a, b) => b.actual_move_out!.localeCompare(a.actual_move_out!));

  const totalAgreed = running.reduce((s, t) => s + agreed(t), 0);
  const totalHeld = running.reduce((s, t) => { const h = held.get(t.id); return s + (h ? h.received - h.refunded : 0); }, 0);
  const overdue = renewals.filter(t => t.end_date! < today).length;

  return (
    <Shell staff={staff} title="Deposits and renewals">
      <div className="stats">
        <div className="card"><div className="mute">Agreements ending in {within} days</div><b>{renewals.length - overdue}</b></div>
        <div className="card"><div className="mute">Past end date, not renewed</div><b>{overdue}</b></div>
        <div className="card"><div className="mute">Deposits to refund or settle</div><b>{refunds.length}</b></div>
        <div className="card"><div className="mute">Deposits per agreements (current tenants)</div><b>RM{rm(totalAgreed)}</b>
          <div className="mute">Received through the bank since go-live: RM{rm(totalHeld)}</div></div>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>Renewals due</h2>
          <div className="tabs" style={{ margin: 0 }}>
            {[30, 60, 90, 180].map(w => <Link key={w} href={`/deposits?w=${w}`} className={w === within ? 'on' : ''}>{w} days</Link>)}
          </div>
        </div>
        <p className="note">To renew, open the unit and add the new tenancy with "Renewal of" set to the old one. It then drops off this list.</p>
        <table>
          <thead><tr><th>Unit</th><th>Room</th><th>Tenant</th><th>Tenancy</th><th>Ends</th><th>When</th><th className="n">Rent</th><th className="n">Deposits</th></tr></thead>
          <tbody>
            {renewals.map(t => {
              const d = days(today, t.end_date!);
              return (
                <tr key={t.id}>
                  <td>{unitCell(t)}</td><td>{t.room?.label}</td><td>{t.tenant?.full_name}</td><td>{t.id}</td><td>{ddmmyy(t.end_date)}</td>
                  <td>{d < 0 ? <span className="tag bad">Ended {-d} days ago</span> : d <= 30 ? <span className="tag warn">In {d} days</span> : `In ${d} days`}</td>
                  <td className="n">{rm(t.agreed_rent)}</td><td className="n">{rm(agreed(t))}</td>
                </tr>
              );
            })}
            {!renewals.length && <tr><td colSpan={8} className="mute">No agreements end in the next {within} days.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>Deposits to refund or settle</h2>
        <p className="note">Tenants who have moved out where less has been paid back than the deposits in the agreement. Deposits are held by Hip Hip and never go to the owner. Refunds are posted from the bank line (category "Deposit refund"); any amount kept for damage or unpaid bills needs a note.</p>
        <table>
          <thead><tr><th>Unit</th><th>Room</th><th>Tenant</th><th>Tenancy</th><th>Moved out</th><th className="n">Security</th><th className="n">Utility</th><th className="n">Refunded so far</th><th className="n">Still to settle</th></tr></thead>
          <tbody>
            {refunds.map(t => {
              const refunded = held.get(t.id)?.refunded ?? 0;
              const left = agreed(t) - refunded;
              const age = days(t.actual_move_out!, today);
              return (
                <tr key={t.id}>
                  <td>{unitCell(t)}</td><td>{t.room?.label}</td><td>{t.tenant?.full_name}</td><td>{t.id}</td>
                  <td>{ddmmyy(t.actual_move_out)} {age > 30 && <span className="tag bad">{age} days</span>}</td>
                  <td className="n">{rm(t.security_deposit)}</td><td className="n">{rm(t.utility_deposit)}</td>
                  <td className="n">{rm(refunded)}</td><td className="n"><b>{rm(left)}</b></td>
                </tr>
              );
            })}
            {!refunds.length && <tr><td colSpan={9} className="mute">No deposits waiting to be refunded.</td></tr>}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}
