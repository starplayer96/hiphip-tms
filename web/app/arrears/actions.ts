'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireStaff } from '@/lib/supabase/server';

const v = (f: FormData, k: string) => { const x = String(f.get(k) ?? '').trim(); return x === '' ? null : x; };
const back = (msg: Record<string, string>) => redirect(`/arrears?${new URLSearchParams(msg)}`);

/** Log a reminder sent, an enquiry or a promise to pay, with an optional follow-up date. */
export async function logContact(form: FormData) {
  const { db, staff } = await requireStaff();
  const tenancy = v(form, 'tenancy_id');
  if (!tenancy) back({ err: 'Pick a tenancy.' });
  const { error } = await db.from('contact_log').insert({
    tenancy_id: tenancy, kind: v(form, 'kind') ?? 'reminder', channel: v(form, 'channel') ?? 'whatsapp',
    note: v(form, 'note'), follow_up_on: v(form, 'follow_up_on'), logged_by: staff.email,
  });
  revalidatePath('/arrears');
  back(error ? { err: error.message } : { ok: `Logged for ${tenancy}.` });
}

/** Pause or restart rent reminders for one tenancy. */
export async function setPause(form: FormData) {
  const { db, staff } = await requireStaff();
  if (staff.role !== 'admin' && staff.role !== 'cs') back({ err: 'Only admin and Customer Service can pause reminders.' });
  const tenancy = v(form, 'tenancy_id')!;
  const pause = form.get('pause') === '1';
  const { error } = await db.from('tenancy').update({ reminders_paused: pause, reminder_pause_note: pause ? v(form, 'why') : null }).eq('id', tenancy);
  revalidatePath('/arrears');
  back(error ? { err: error.message } : { ok: pause ? `Reminders paused for ${tenancy}.` : `Reminders back on for ${tenancy}.` });
}
