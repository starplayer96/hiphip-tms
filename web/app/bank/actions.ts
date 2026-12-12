'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireRole, ACCOUNTING } from '@/lib/supabase/server';
import type { BankRow } from '@/lib/bank-file.mjs';

const back = (q: string, msg: Record<string, string>) => redirect(`/bank?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(q)), ...msg })}`);

export async function importRows(fileName: string, rows: BankRow[]) {
  const { db, staff } = await requireRole(ACCOUNTING);
  const { data, error } = await db.rpc('import_bank_lines', { p_file: fileName, p_by: staff.email, p_rows: rows });
  if (error) return { error: error.message };
  const { data: tnb } = await db.rpc('match_tnb_lines');   // TNB lines whose amount matches a saved myTNB list
  revalidatePath('/bank');
  const r = (data as { added: number; skipped: number }[])[0];
  return { ok: `${r.added} new lines imported, ${r.skipped} already in the system (skipped).${tnb ? ` ${tnb} TNB payment${tnb === 1 ? '' : 's'} matched from the myTNB list.` : ''}` };
}

export async function tick(form: FormData) {
  const { db, staff } = await requireRole(ACCOUNTING);
  const q = String(form.get('q') || '');
  const { data, error } = await db.rpc('tick_bank_line', { p_line: Number(form.get('id')), p_by: staff.email });
  revalidatePath('/bank');
  back(q, error ? { err: error.message } : { ok: `Posted ${data}` });
}

export async function tickAll(form: FormData) {
  const { db, staff } = await requireRole(ACCOUNTING);
  const q = String(form.get('q') || '');
  const ids = String(form.get('ids') || '').split(',').filter(Boolean).map(Number);
  let done = 0; const failed: string[] = [];
  for (const id of ids) {
    const { error } = await db.rpc('tick_bank_line', { p_line: id, p_by: staff.email });
    if (error) failed.push(`#${id}: ${error.message}`); else done++;
  }
  revalidatePath('/bank');
  back(q, failed.length ? { ok: `${done} posted`, err: `${failed.length} not posted. ${failed.slice(0, 3).join(' · ')}` } : { ok: `${done} posted` });
}

export async function setLine(form: FormData) {
  const { db } = await requireRole(ACCOUNTING);
  const q = String(form.get('q') || '');
  const val = (k: string) => { const v = String(form.get(k) || '').trim(); return v === '' ? null : v; };
  const forMonth = val('for_period');
  const { error } = await db.rpc('set_bank_line', {
    p_line: Number(form.get('id')), p_category: val('category'), p_unit: val('unit') ? Number(val('unit')) : null,
    p_tenancy: val('tenancy'), p_for_period: forMonth ? forMonth + '-01' : null, p_note: val('note'),
  });
  revalidatePath('/bank');
  back(q.replace(/(^|&)edit=\d+/, ''), error ? { err: error.message } : { ok: 'Saved. It is now waiting for tick.' });
}

/** myTNB account list (downloaded before paying TNB): save it and match TNB bank lines to units by amount owed. */
export async function importTnbList(takenOn: string, rows: { account: string; nickname: string; payable: number }[]) {
  const { db, staff } = await requireRole(ACCOUNTING);
  const { data, error } = await db.rpc('import_tnb_list', { p_taken: takenOn, p_by: staff.email, p_rows: rows });
  if (error) return { error: error.message };
  revalidatePath('/bank');
  const r = (data as { saved: number; matched: number }[])[0];
  return { ok: `${r.saved} TNB accounts saved for ${takenOn.split('-').reverse().join('/')}. ${r.matched} TNB bank line${r.matched === 1 ? '' : 's'} matched to a unit.` };
}

/** Undo a ticked line (open months only). The numbers it made are kept as cancelled, never reused. */
export async function undoLine(form: FormData) {
  const { db, staff } = await requireRole(ACCOUNTING);
  const q = String(form.get('q') || '');
  const { data, error } = await db.rpc('undo_bank_line', { p_line: Number(form.get('id')), p_reason: String(form.get('reason') || ''), p_by: staff.email });
  revalidatePath('/bank');
  back(q.replace(/(^|&)undo=\d+/, ''), error ? { err: error.message } : { ok: String(data) });
}
