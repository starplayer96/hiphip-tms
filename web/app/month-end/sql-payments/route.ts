import { NextResponse, type NextRequest } from 'next/server';
import { requireStaff, ACCOUNTING } from '@/lib/supabase/server';
import { period } from '@/lib/format';
import { SHEETS, sheetCsv, type SheetKey, type PaymentRow } from '@/lib/sql-import';

// One CSV per SQL Account import screen, for the bank lines posted in the month. Import in the order of the
// v6.9 read-me: Customer Payment, Customer Refund, Supplier Payment, Cash Book PV, Cash Book OR.
export async function GET(req: NextRequest) {
  const p = period(req.nextUrl.searchParams.get('p') ?? undefined);
  const key = (req.nextUrl.searchParams.get('sheet') ?? '') as SheetKey;
  if (!(key in SHEETS)) return new NextResponse('Unknown sheet', { status: 400 });
  const { db, staff } = await requireStaff();
  if (!ACCOUNTING.includes(staff.role)) return new NextResponse('Only the accounts team can download SQL Account files.', { status: 403 });
  const end = new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const { data, error } = await db.rpc('sql_payment_export', { p_from: p, p_to: end });
  if (error) return new NextResponse(error.message, { status: 500 });
  const csv = sheetCsv(key, (data ?? []) as PaymentRow[]);
  return new NextResponse(csv, {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'private, no-store',
      'content-disposition': `attachment; filename="SQL ${SHEETS[key].title} ${p.slice(0, 7)}.csv"` },
  });
}
