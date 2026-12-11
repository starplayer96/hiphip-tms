'use server';
import { revalidatePath } from 'next/cache';
import { requireRole, ACCOUNTING } from '@/lib/supabase/server';

export async function postSplit(lineId: number, tenancy: string, lines: { fee_code: string; amount: number; rent_due_id: string; note: string }[], agentFee: number) {
  const { db, staff } = await requireRole(ACCOUNTING);
  const { data, error } = await db.rpc('post_split_receipt', {
    p_line: lineId, p_tenancy: tenancy, p_agent_fee: agentFee, p_by: staff.email,
    p_lines: lines.map(l => ({ fee_code: l.fee_code, amount: l.amount, rent_due_id: l.rent_due_id || null, note: l.note || null })),
  });
  if (error) return { error: error.message };
  revalidatePath('/bank');
  return { doc: data as string };
}
