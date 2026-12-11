import { signIn, sendLink } from './actions';

export default async function Login({ searchParams }: { searchParams: Promise<{ e?: string; sent?: string }> }) {
  const q = await searchParams;
  return (
    <main className="main" style={{ maxWidth: 420, margin: '10vh auto' }}>
      <div className="card">
        <h2>Hip Hip TMS: sign in</h2>
        <p className="note">Staff only.</p>
        {q.e === 'not-staff' && <div className="err">This email is not on the Hip Hip staff list. Ask Kelly to add you.</div>}
        {q.e === 'bad' && <div className="err">Wrong email or password.</div>}
        {q.e === 'link' && <div className="err">That link has expired. Sign in with your password, or send a new link.</div>}
        <form action={signIn} style={{ display: 'grid', gap: 8 }}>
          <input name="email" type="email" required placeholder="Email" autoComplete="email" />
          <input name="password" type="password" required placeholder="Password" autoComplete="current-password" />
          <button className="btn pri">Sign in</button>
        </form>
        <details style={{ marginTop: 16 }}>
          <summary className="note">Forgot password? Email me a sign-in link</summary>
          {q.sent ? <div className="okmsg">Check your email for the sign-in link.</div> : (
            <form action={sendLink} className="row" style={{ marginTop: 8 }}>
              <input name="email" type="email" required placeholder="you@hiphip…" style={{ flex: 1 }} autoComplete="email" />
              <button className="btn">Send link</button>
            </form>
          )}
        </details>
      </div>
    </main>
  );
}
