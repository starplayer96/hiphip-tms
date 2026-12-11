// One owner statement: header, lines and totals. Reads only the statement, statement_lines() and display names.
// C6: never reads owner_private or tenant_private, so IC, phone and bank numbers cannot appear.
import type { SupabaseClient } from '@supabase/supabase-js';

export type StatementLine = { line_date: string; doc_no: string | null; description: string; money_in: number | null; money_out: number | null };
export type StatementData = {
  unitCode: string; ownerName: string; period: string; approved: boolean;
  opening: number; totalIn: number; totalOut: number; payout: number; closing: number; lines: StatementLine[];
  /** Set when the bank statement loaded so far stops before the month ends (a part-month statement). */
  partNote: string | null;
};

/**
 * Part-month check: if the latest bank line loaded is before the last day of the month, the statement only
 * has the money received so far. Returns a plain note to show on screen and on the PDF, or null for a full month.
 */
export async function partMonthNote(db: SupabaseClient, period: string): Promise<string | null> {
  const end = new Date(period + 'T00:00:00Z'); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
  const monthEnd = end.toISOString().slice(0, 10);
  const { data } = await db.from('bank_line').select('txn_date').order('txn_date', { ascending: false }).limit(1).maybeSingle();
  const upTo = (data as { txn_date: string } | null)?.txn_date ?? null;
  if (upTo && upTo >= monthEnd) return null;
  const d = (x: string) => `${x.slice(8, 10)}/${x.slice(5, 7)}/${x.slice(0, 4)}`;
  return upTo && upTo >= period
    ? `Part month: the bank statement is only loaded up to ${d(upTo)}. Rent received after that is not in yet, so a minus balance here does not mean the owner owes money.`
    : `Part month: no bank statement is loaded for this month yet, so rent received is not in. A minus balance here does not mean the owner owes money.`;
}

export async function loadStatement(db: SupabaseClient, unit: number, period: string): Promise<StatementData | null> {
  const [{ data: s }, { data: lines }, partNote] = await Promise.all([
    db.from('statement').select('*, unit:unit_id(code, owner:owner_id(display_name))').eq('unit_id', unit).eq('period', period).maybeSingle(),
    db.rpc('statement_lines', { p_unit: unit, p_period: period }),
    partMonthNote(db, period),
  ]);
  if (!s) return null;
  const n = (x: unknown) => Number(x ?? 0);
  return {
    unitCode: s.unit?.code ?? '', ownerName: s.unit?.owner?.display_name ?? '', period, approved: !!s.approved_at,
    opening: n(s.opening), totalIn: n(s.total_in), totalOut: n(s.total_out), payout: n(s.payout), closing: n(s.closing),
    lines: ((lines ?? []) as any[]).map(l => ({ ...l, money_in: l.money_in === null ? null : n(l.money_in), money_out: l.money_out === null ? null : n(l.money_out) })),
    partNote,
  };
}
