import { changePassword } from '../login/actions';

export default async function Password({ searchParams }: { searchParams: Promise<{ e?: string; ok?: string }> }) {
  const q = await searchParams;
  return (
    <main className="main" style={{ maxWidth: 420, margin: '10vh auto' }}>
      <div className="card">
        <h2>Change password</h2>
        {q.ok && <div className="okmsg">Password changed.</div>}
        {q.e === 'short' && <div className="err">Use at least 8 characters.</div>}
        {q.e === 'match' && <div className="err">The two passwords don&apos;t match.</div>}
        {q.e === 'fail' && <div className="err">Could not change the password. Try again.</div>}
        <form action={changePassword} style={{ display: 'grid', gap: 8 }}>
          <input name="password" type="password" required minLength={8} placeholder="New password" autoComplete="new-password" />
          <input name="again" type="password" required minLength={8} placeholder="New password again" autoComplete="new-password" />
          <button className="btn pri">Save</button>
        </form>
        <p className="note" style={{ marginTop: 12 }}><a href="/">Back to the app</a></p>
      </div>
    </main>
  );
}
