'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/supabase/server';

export async function approve(form: FormData) {
  const { db, staff } = await requireRole(['admin']);
  const p = String(form.get('period'));
  const ids = String(form.get('units')).split(',').filter(Boolean).map(Number);
  const failed: string[] = []; let n = 0;
  for (const u of ids) {
    const { error } = await db.rpc('approve_statement', { p_unit: u, p_period: p, p_by: staff.email });
    if (error) failed.push(error.message); else n++;
  }
  revalidatePath('/statements');
  const q = new URLSearchParams({ p, ok: `${n} approved` });
  if (failed.length) q.set('err', `${failed.length} not approved: ${failed[0]}`);
  redirect(`/statements?${q}`);
}
