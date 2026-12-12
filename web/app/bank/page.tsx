import Link from 'next/link';
import { requireRole, ACCOUNTING } from '@/lib/supabase/server';
import { Shell, Flash } from '../shell';
import { Upload } from './upload';
import { TnbUpload } from './tnb-upload';
import { tick, tickAll, setLine, undoLine } from './actions';
import { rm, ddmmyy } from '@/lib/format';

export const dynamic = 'force-dynamic';

const TABS = { attention: 'Needs attention', tick: 'Waiting for tick', posted: 'Posted' } as const;
type Q = { s?: keyof typeof TABS; m?: string; f?: string; t?: string; k?: string; p?: string; edit?: string; undo?: string; ok?: string; err?: string };
const PER_PAGE = 100;

export default async function Bank({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams;
  const { db, staff } = await requireRole(ACCOUNTING);
  const tab = q.s && q.s in TABS ? q.s : 'attention';
  const keep: Record<string, string> = { s: tab };
  for (const k of ['m', 'f', 't', 'k'] as const) if (q[k]) keep[k] = String(q[k]);
  const page = Math.max(1, Number(q.p) || 1);
  const qs = new URLSearchParams({ ...keep, ...(page > 1 ? { p: String(page) } : {}) }).toString();
  const link = (extra: Record<string, string>) => '/bank?' + new URLSearchParams({ ...keep, ...extra }).toString();

  // Search: words in the description, reference, payer, unit, tenancy, document number, note, or the amount (e.g. 1500 or 1500.00)
  const words = (q.k ?? '').toLowerCase().replace(/[,%_]/g, ' ').split(/\s+/).filter(Boolean);
  let lines = db.from('v_bank_queue').select('*', { count: 'exact' }).eq('status', TABS[tab]);
  if (q.m) lines = lines.gte('txn_date', q.m + '-01').lt('txn_date', nextMonth(q.m));
  if (q.f) lines = lines.gte('txn_date', q.f);
  if (q.t) lines = lines.lte('txn_date', q.t);
  for (const w of words) lines = lines.ilike('search_text', `%${w}%`);
  lines = (tab === 'posted' ? lines.order('txn_date', { ascending: false }).order('id', { ascending: false }) : lines.order('txn_date').order('id'))
    .range((page - 1) * PER_PAGE, page * PER_PAGE - 1);
  const countOf = (status: string) => db.from('bank_line').select('id', { count: 'exact', head: true }).eq('status', status);
  const [{ data: rows, count: found }, cAtt, cTick, cPosted, { data: cats }, { data: units }, { data: tens }, { data: lastTnb }] = await Promise.all([
    lines,
    countOf(TABS.attention), countOf(TABS.tick), countOf(TABS.posted),
    db.from('category').select('code, name, direction, owner_side').order('name'),
    db.from('unit').select('id, code').eq('managed', true).order('code'),
    db.from('tenancy').select('id, room:room_id(label, unit:unit_id(code))').order('id'),
    db.from('tnb_snapshot').select('taken_on').order('taken_on', { ascending: false }).limit(1).maybeSingle(),
  ]);
  // Exact counts straight from the database (not limited to the first 1,000 lines), read fresh on every visit.
  const counts: Record<string, number> = { [TABS.attention]: cAtt.count ?? 0, [TABS.tick]: cTick.count ?? 0, [TABS.posted]: cPosted.count ?? 0 };
  const n = (s: string) => counts[s] ?? 0;
  const canPost = staff.role === 'admin' || staff.role === 'accounts';
  const tickIds = (rows ?? []).map(r => r.id).join(',');

  return (
    <Shell staff={staff} title="Bank lines">
      <Flash ok={q.ok} err={q.err} />
      {canPost && <Upload />}
      {canPost && <TnbUpload last={(lastTnb as { taken_on: string } | null)?.taken_on ?? null} />}
      <div className="tabs">
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map(k => (
          <Link key={k} href={'/bank?' + new URLSearchParams({ ...keep, s: k }).toString()} className={k === tab ? 'on' : ''}>{TABS[k]} ({n(TABS[k])})</Link>
        ))}
      </div>
      <form className="row" style={{ marginBottom: 12 }}>
        <input type="hidden" name="s" value={tab} />
        <input name="k" defaultValue={q.k} placeholder="Search: name, reference, unit, OR/PV number or amount" style={{ flex: 1, minWidth: 260 }} aria-label="Search" />
        <label className="row" style={{ gap: 4 }}>Month<input type="month" name="m" defaultValue={q.m} aria-label="Month" /></label>
        <label className="row" style={{ gap: 4 }}>or from<input type="date" name="f" defaultValue={q.f} aria-label="From" /></label>
        <label className="row" style={{ gap: 4 }}>to<input type="date" name="t" defaultValue={q.t} aria-label="To" /></label>
        <button className="btn sm">Search</button>
        {(q.k || q.m || q.f || q.t) && <Link className="btn sm" href={`/bank?s=${tab}`}>Clear</Link>}
      </form>
      <datalist id="tenancies">
        {(tens ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.room?.unit?.code} · {t.room?.label}</option>)}
      </datalist>
      <div className="card">
        {tab === 'tick' && canPost && (rows?.length ?? 0) > 0 && (
          <form action={tickAll} className="row" style={{ marginBottom: 10 }}>
            <input type="hidden" name="q" value={qs} /><input type="hidden" name="ids" value={tickIds} />
            <span className="note" style={{ margin: 0 }}>Check each suggestion first. Ticking posts the line and makes the document number.</span>
            <button className="btn pri sm">Tick all {rows!.length} shown</button>
          </form>
        )}
        <div className="mute" style={{ marginBottom: 8, fontSize: 13 }}>{found ?? 0} line{found === 1 ? '' : 's'} found{(found ?? 0) > PER_PAGE && <>, showing {(page - 1) * PER_PAGE + 1} to {Math.min(page * PER_PAGE, found ?? 0)}</>}.</div>
        <table>
          <thead><tr><th>Date</th><th>Description</th><th className="n">In</th><th className="n">Out</th><th>{tab === 'posted' ? 'Posted as' : 'Suggestion / reason'}</th><th></th></tr></thead>
          <tbody>
            {(rows ?? []).map(r => (
              <tr key={r.id}>
                <td>{ddmmyy(r.txn_date)}</td>
                <td>{r.description}{r.reference && <div className="mute" style={{ fontSize: 12 }}>{r.reference}</div>}</td>
                <td className="n">{r.direction === 'IN' ? rm(r.amount) : ''}</td>
                <td className="n">{r.direction === 'OUT' ? rm(r.amount) : ''}</td>
                <td>
                  {r.category_name && <div>{r.category_name}{r.unit_code && <> · <b>{r.unit_code}</b></>}{r.tenancy_id && <> · {r.tenancy_id}</>}</div>}
                  {r.attention_reason && <span className="tag bad">{r.attention_reason}</span>}
                  {r.match_note && tab === 'tick' && <div className="mute" style={{ fontSize: 12 }}>{r.match_note}</div>}
                  {r.posted_doc && <span className="tag">{r.posted_doc}</span>}
                  {String(q.edit) === String(r.id) && canPost && (
                    <form action={setLine} className="row" style={{ marginTop: 8 }}>
                      <input type="hidden" name="id" value={r.id} /><input type="hidden" name="q" value={qs} />
                      <select name="category" defaultValue={r.category_code ?? ''} required aria-label="Category">
                        <option value="">Category…</option>
                        {(cats ?? []).filter(c => c.direction === r.direction || c.direction === 'BOTH').map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                      </select>
                      <select name="unit" defaultValue={r.unit_id ?? ''} aria-label="Unit">
                        <option value="">Unit…</option>
                        {(units ?? []).map(u => <option key={u.id} value={u.id}>{u.code}</option>)}
                      </select>
                      <input name="tenancy" list="tenancies" defaultValue={r.tenancy_id ?? ''} placeholder="Tenancy (rent, deposit)" aria-label="Tenancy" />
                      <input name="for_period" type="month" defaultValue={r.for_period?.slice(0, 7) ?? ''} aria-label="Payout for month" title="Payout: which statement month" />
                      <input name="note" defaultValue={r.note ?? ''} placeholder="Note (required for Other)" aria-label="Note" />
                      <button className="btn pri sm">Save</button>
                    </form>
                  )}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {canPost && r.status === 'Waiting for tick' && (
                    <form action={tick} style={{ display: 'inline' }}>
                      <input type="hidden" name="id" value={r.id} /><input type="hidden" name="q" value={qs} />
                      <button className="btn pri sm">Tick</button>
                    </form>
                  )}{' '}
                  {canPost && r.status !== 'Posted' && <Link className="btn sm" href={`/bank?${qs}&edit=${r.id}`}>Change</Link>}{' '}
                  {canPost && r.status !== 'Posted' && r.direction === 'IN' && <Link className="btn sm" href={`/bank/split/${r.id}`}>Split</Link>}
                  {canPost && r.status === 'Posted' && String(q.undo) !== String(r.id) && <Link className="btn sm" href={`/bank?${qs}&undo=${r.id}`}>Undo</Link>}
                  {canPost && r.status === 'Posted' && String(q.undo) === String(r.id) && (
                    <form action={undoLine} className="row" style={{ maxWidth: 320 }}>
                      <input type="hidden" name="id" value={r.id} /><input type="hidden" name="q" value={qs} />
                      <input name="reason" required placeholder="Why? e.g. wrong unit" aria-label="Reason for undo" />
                      <button className="btn sm">Confirm undo</button>
                      <span className="mute" style={{ fontSize: 12 }}>Cancels {r.posted_doc ?? 'the posting'} (number kept, not reused). Open months only; for a closed month use a credit note.</span>
                    </form>
                  )}
                </td>
              </tr>
            ))}
            {!rows?.length && <tr><td colSpan={6} className="mute">Nothing here.</td></tr>}
          </tbody>
        </table>
        {(found ?? 0) > PER_PAGE && (
          <div className="row" style={{ marginTop: 10 }}>
            {page > 1 && <Link className="btn sm" href={link({ p: String(page - 1) })}>← Previous</Link>}
            <span className="mute">Page {page} of {Math.ceil((found ?? 0) / PER_PAGE)}</span>
            {page * PER_PAGE < (found ?? 0) && <Link className="btn sm" href={link({ p: String(page + 1) })}>Next →</Link>}
          </div>
        )}
      </div>
    </Shell>
  );
}

function nextMonth(m: string) { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`; }
