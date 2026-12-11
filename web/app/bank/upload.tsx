'use client';
import { useState, useTransition } from 'react';
import { parseBankFile, type BankRow } from '@/lib/bank-file.mjs';
import { importRows } from './actions';

export function Upload() {
  const [file, setFile] = useState<{ name: string; rows: BankRow[]; problems: { line: number; reason: string }[] } | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({});
  const [busy, start] = useTransition();

  async function pick(f: File | undefined) {
    setMsg({}); setFile(null);
    if (!f) return;
    if (!/\.csv$/i.test(f.name)) { setMsg({ error: 'Please export the Public Bank statement as CSV (Excel: File > Save As > CSV).' }); return; }
    try { const p = parseBankFile(await f.text()); setFile({ name: f.name, rows: p.rows, problems: p.problems }); }
    catch (e) { setMsg({ error: (e as Error).message }); }
  }
  const ins = file?.rows.filter(r => r.direction === 'IN') ?? [];
  const outs = file?.rows.filter(r => r.direction === 'OUT') ?? [];
  const sum = (rs: BankRow[]) => rs.reduce((a, r) => a + Number(r.amount), 0).toLocaleString('en-MY', { minimumFractionDigits: 2 });

  return (
    <div className="card">
      <h2>Import a Public Bank statement</h2>
      <p className="note">Lines already imported are skipped, so it is safe to import an overlapping file.</p>
      {msg.error && <div className="err">{msg.error}</div>}
      {msg.ok && <div className="okmsg">{msg.ok}</div>}
      <div className="row">
        <input type="file" accept=".csv,text/csv" onChange={e => pick(e.target.files?.[0])} />
        {file && (
          <button className="btn pri" disabled={busy || !file.rows.length}
            onClick={() => start(async () => { const r = await importRows(file.name, file.rows); setMsg(r.error ? { error: r.error } : { ok: r.ok }); if (!r.error) setFile(null); })}>
            {busy ? 'Importing…' : `Import ${file.rows.length} lines`}
          </button>
        )}
      </div>
      {file && (
        <p className="note" style={{ marginTop: 10 }}>
          {file.rows[0]?.txn_date} to {file.rows.at(-1)?.txn_date}: {ins.length} in (RM{sum(ins)}), {outs.length} out (RM{sum(outs)}).
          {file.problems.length > 0 && <> {file.problems.length} rows skipped: {file.problems.slice(0, 3).map(p => `line ${p.line} ${p.reason}`).join('; ')}.</>}
        </p>
      )}
    </div>
  );
}
