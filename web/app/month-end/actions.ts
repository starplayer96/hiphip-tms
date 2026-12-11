'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireRole, ACCOUNTING } from '@/lib/supabase/server';

export async function runStep(form: FormData) {
  const { db, staff } = await requireRole(ACCOUNTING);
  const p = String(form.get('period'));
  const step = String(form.get('step'));
  const calls: Record<string, [string, object, (d: unknown) => string]> = {
    rentroll: ['generate_rent_roll', { p_period: p }, d => `${d} rent-due lines added`],
    tms: ['post_tms_for_month', { p_period: p, p_by: staff.email }, d => `TMS posted for ${d} units`],
    build: ['build_statements', { p_period: p }, d => `${d} statements built`],
    close: ['close_month', { p_period: p, p_by: staff.email }, () => 'Month closed and locked'],
  };
  const c = calls[step];
  if (!c) redirect(`/month-end?p=${p}`);
  const { data, error } = await db.rpc(c[0], c[1]);
  revalidatePath('/month-end');
  redirect(`/month-end?${new URLSearchParams(error ? { p, err: error.message } : { p, ok: c[2](data) })}`);
}
