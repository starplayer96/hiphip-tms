import Link from 'next/link';
import { currentView, type Staff } from '@/lib/supabase/server';

const MENU = {
  cs: [['/', 'Today'], ['/arrears', 'Rent follow-up'], ['/deposits', 'Deposits and renewals'], ['/repairs', 'Repairs'], ['/units', 'Units and tenancies']],
  accounts: [['/', 'Today'], ['/units', 'Units and tenancies'], ['/owners', 'Owners'], ['/deposits', 'Deposits and renewals'], ['/repairs', 'Repairs'], ['/bank', 'Bank lines'],
             ['/receipts', 'Receipts and arrears'], ['/statements', 'Owner statements'], ['/month-end', 'Month-end']],
} as const;

export async function Shell({ staff, title, actions, children }: { staff: Staff; title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  const view = await currentView(staff);
  return (
    <div className="app">
      <aside className="side">
        <div className="brand"><b>Hip Hip TMS</b><span>{view === 'cs' ? 'Customer Service' : 'Accounts'}</span></div>
        {staff.role === 'admin' && (
          <div className="switch">
            <a href="/view?to=accounts" className={view === 'accounts' ? 'on' : ''}>Accounts</a>
            <a href="/view?to=cs" className={view === 'cs' ? 'on' : ''}>Customer Service</a>
          </div>
        )}
        <nav className="nav">
          {MENU[view].map(([href, label]) => <Link key={href} href={href}>{label}</Link>)}
        </nav>
        <div className="who">{staff.full_name} · {staff.role}<br /><a href="/password" style={{ color: '#e9f3ee' }}>Change password</a> · <a href="/auth/signout" style={{ color: '#e9f3ee' }}>Sign out</a></div>
      </aside>
      <main className="main">
        <div className="top"><h1>{title}</h1><div className="row">{actions}</div></div>
        {children}
      </main>
    </div>
  );
}

export function Flash({ ok, err }: { ok?: string; err?: string }) {
  return (<>{err && <div className="err" role="alert">{err}</div>}{ok && <div className="okmsg" role="status">{ok}</div>}</>);
}
