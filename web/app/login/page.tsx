import { sendLink } from './actions';

export default async function Login({ searchParams }: { searchParams: Promise<{ e?: string; sent?: string }> }) {
  const q = await searchParams;
  return (
    <main className="main" style={{ maxWidth: 420, margin: '10vh auto' }}>
      <div className="card">
        <h2>Hip Hip TMS: sign in</h2>
        <p className="note">Staff only. We email you a sign-in link; no password.</p>
        {q.e === 'not-staff' && <div className="err">This email is not on the Hip Hip staff list. Ask Kelly to add you.</div>}
        {q.e === 'link' && <div className="err">That link has expired. Send a new one.</div>}
        {q.sent ? <div className="okmsg">Check your email for the sign-in link.</div> : (
          <form action={sendLink} className="row">
            <input name="email" type="email" required placeholder="you@hiphip…" style={{ flex: 1 }} autoComplete="email" />
            <button className="btn pri">Send link</button>
          </form>
        )}
      </div>
    </main>
  );
}
