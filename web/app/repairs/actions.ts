'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireStaff, requireRole, ACCOUNTING } from '@/lib/supabase/server';

const v = (f: FormData, k: string) => { const x = String(f.get(k) ?? '').trim(); return x === '' ? null : x; };
const n = (f: FormData, k: string) => { const x = v(f, k); return x === null ? null : Number(x.replace(/,/g, '')); };
const back = (msg: Record<string, string>): never => redirect(`/repairs?${new URLSearchParams(msg)}`);
const today = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kuala_Lumpur' })).toLocaleDateString('en-CA');

export async function addJob(form: FormData) {
  const { db, staff } = await requireStaff();
  const unit = n(form, 'unit_id');
  if (!unit || !v(form, 'description')) back({ err: 'Unit and what needs repairing are required.' });
  const { error } = await db.from('repair_job').insert({
    unit_id: unit, tenancy_id: v(form, 'tenancy_id'), description: v(form, 'description'), contractor: v(form, 'contractor'),
    cost: n(form, 'cost'), markup: n(form, 'markup') ?? 0, payer: v(form, 'payer') ?? 'hiphip', note: v(form, 'note'),
    status: n(form, 'cost') !== null ? 'waiting_owner' : 'reported', created_by: staff.email,
  });
  revalidatePath('/repairs');
  back(error ? { err: error.message } : { ok: 'Repair added.' });
}

/** Update price / fee / payer, or move the job to its next step. */
export async function updateJob(form: FormData) {
  const { db } = await requireStaff();
  const id = n(form, 'id');
  const step = v(form, 'step');
  const { data: j } = await db.from('repair_job').select('status').eq('id', id).single();
  if (!j) back({ err: 'Repair not found.' });
  const locked = ['invoiced', 'paid', 'closed', 'cancelled'].includes(j!.status);
  const change: Record<string, unknown> = {};
  if (step === 'save') {
    if (locked) back({ err: 'This repair is already invoiced or closed; its price cannot change.' });
    Object.assign(change, { contractor: v(form, 'contractor'), cost: n(form, 'cost'), markup: n(form, 'markup') ?? 0, payer: v(form, 'payer') ?? 'hiphip', note: v(form, 'note') });
  } else if (step === 'ask_owner') change.status = 'waiting_owner';
  else if (step === 'approved') {
    if (!v(form, 'approved_on')) back({ err: 'Enter the date the owner approved.' });
    Object.assign(change, { status: 'approved', owner_approved_on: v(form, 'approved_on'), approval_note: v(form, 'approval_note') });
  } else if (step === 'done') Object.assign(change, { status: j!.status === 'approved' ? 'done' : j!.status, done_on: v(form, 'done_on') ?? today() });
  else if (step === 'cancel') { if (locked) back({ err: 'Already invoiced: correct it with an adjustment instead.' }); change.status = 'cancelled'; }
  const { error } = await db.from('repair_job').update(change).eq('id', id);
  revalidatePath('/repairs');
  back(error ? { err: error.message } : { ok: `Repair #${id} updated.` });
}

export async function invoiceJob(form: FormData) {
  const { db, staff } = await requireRole(ACCOUNTING);
  const { data, error } = await db.rpc('invoice_repair', { p_job: n(form, 'id'), p_by: staff.email });
  revalidatePath('/repairs');
  back(error ? { err: error.message } : { ok: String(data).startsWith('MCW') ? `Owner invoiced: ${data}. It is on this month's statement.` : String(data) });
}

export async function linkPayment(form: FormData) {
  const { db } = await requireRole(ACCOUNTING);
  const { error } = await db.rpc('link_repair_payment', { p_line: n(form, 'line_id'), p_job: n(form, 'id') });
  revalidatePath('/repairs'); revalidatePath('/bank');
  back(error ? { err: error.message } : { ok: 'Bank payment linked. Tick it on Bank lines (Waiting for tick).' });
}
