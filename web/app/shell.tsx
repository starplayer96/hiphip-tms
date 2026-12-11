import Link from 'next/link';
import type { Staff } from '@/lib/supabase/server';

export function Shell({ staff, title, actions, children }: { staff: Staff; title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="app">
      <aside className="side">
        <div className="brand"><b>Hip Hip TMS</b><span>Hip Hip Management Sdn Bhd</span></div>
        <nav className="nav">
          <Link href="/">Today</Link>
          <Link href="/units">Units and tenancies</Link>
          <Link href="/deposits">Deposits and renewals</Link>
          <Link href="/bank">Bank lines</Link>
          <Link href="/receipts">Receipts and arrears</Link>
          <Link href="/statements">Owner statements</Link>
          {(staff.role === 'admin' || staff.role === 'accounts') && <Link href="/month-end">Month-end</Link>}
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
