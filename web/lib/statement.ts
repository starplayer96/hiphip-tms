// One owner statement: header, lines and totals. Reads only the statement, statement_lines() and display names.
// C6: never reads owner_private or tenant_private, so IC, phone and bank numbers cannot appear.
import type { SupabaseClient } from '@supabase/supabase-js';

export type StatementLine = { line_date: string; doc_no: string | null; description: string; money_in: number | null; money_out: number | null };
export type StatementData = {
  unitCode: string; ownerName: string; period: string; approved: boolean;
  opening: number; totalIn: number; totalOut: number; payout: number; closing: number; lines: StatementLine[];
};

export async function loadStatement(db: SupabaseClient, unit: number, period: string): Promise<StatementData | null> {
  const [{ data: s }, { data: lines }] = await Promise.all([
    db.from('statement').select('*, unit:unit_id(code, owner:owner_id(display_name))').eq('unit_id', unit).eq('period', period).maybeSingle(),
    db.rpc('statement_lines', { p_unit: unit, p_period: period }),
  ]);
  if (!s) return null;
  const n = (x: unknown) => Number(x ?? 0);
  return {
    unitCode: s.unit?.code ?? '', ownerName: s.unit?.owner?.display_name ?? '', period, approved: !!s.approved_at,
    opening: n(s.opening), totalIn: n(s.total_in), totalOut: n(s.total_out), payout: n(s.payout), closing: n(s.closing),
    lines: ((lines ?? []) as any[]).map(l => ({ ...l, money_in: l.money_in === null ? null : n(l.money_in), money_out: l.money_out === null ? null : n(l.money_out) })),
  };
}
