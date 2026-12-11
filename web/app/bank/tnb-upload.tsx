'use client';
import { useState, useTransition } from 'react';
import { readFirstSheet, parseTnbAccountList } from '@/lib/xlsx-lite.mjs';
import { importTnbList } from './actions';

type Acct = { account: string; nickname: string; payable: number };

export function TnbUpload({ last }: { last: string | null }) {
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kuala_Lumpur' })).toLocaleDateString('en-CA');
  const [rows, setRows] = useState<Acct[] | null>(null);
  const [taken, setTaken] = useState(today);
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({});
  const [busy, start] = useTransition();

  async function pick(f: File | undefined) {
    setMsg({}); setRows(null);
    if (!f) return;
    try { setRows(parseTnbAccountList(await readFirstSheet(await f.arrayBuffer()))); }
    catch (e) { setMsg({ error: (e as Error).message }); }
  }
  const owing = rows?.filter(r => r.payable > 0) ?? [];

  return (
    <details className="add card">
      <summary>myTNB account list (matches TNB payments to units){last && <span className="mute" style={{ fontWeight: 400 }}> · last list {last.split('-').reverse().join('/')}</span>}</summary>
      <p className="note">The bank does not show which TNB account was paid. On the day you pay TNB, <b>before paying</b>: myTNB &gt; Manage Account &gt; export the list, and import it here. Each TNB payment that equals one account&apos;s Total Payable is then matched to that unit.</p>
      {msg.error && <div className="err">{msg.error}</div>}
      {msg.ok && <div className="okmsg">{msg.ok}</div>}
      <div className="row">
        <input type="file" accept=".xlsx" onChange={e => pick(e.target.files?.[0])} />
        <label className="row" style={{ gap: 6 }}>List downloaded on <input type="date" value={taken} max={today} onChange={e => setTaken(e.target.value)} /></label>
        {rows && (
          <button className="btn pri" disabled={busy}
            onClick={() => start(async () => { const r = await importTnbList(taken, rows); setMsg(r.error ? { error: r.error } : { ok: r.ok }); if (!r.error) setRows(null); })}>
            {busy ? 'Saving…' : `Save ${rows.length} accounts`}
          </button>
        )}
      </div>
      {rows && <p className="note" style={{ marginTop: 10 }}>{rows.length} accounts, {owing.length} with money to pay (RM{owing.reduce((a, r) => a + r.payable, 0).toLocaleString('en-MY', { minimumFractionDigits: 2 })}).</p>}
    </details>
  );
}
