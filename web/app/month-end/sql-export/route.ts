import { NextResponse, type NextRequest } from 'next/server';
import { requireStaff, ACCOUNTING } from '@/lib/supabase/server';
import { period } from '@/lib/format';

// SQL Account Sales > Invoice import, columns as in the A28-14 draft. Rows with a problem
// (no 300- code, item/GL not confirmed) are left out of the file and listed on the month-end page.
const COLS = ['DocNo', 'DocDate', 'Code', 'CompanyName', 'Terms', 'Description', 'CurrencyCode', 'CurrencyRate',
  '_Seq', '_ItemCode', '_Description', '_Qty', '_UnitPrice', '_Amount', '_Tax', '_Account'] as const;
const KEYS = ['doc_no', 'doc_date', 'code', 'company_name', 'terms', 'description', 'currency_code', 'currency_rate',
  'seq', 'item_code', 'item_description', 'qty', 'unit_price', 'amount', 'tax', 'account'] as const;

const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

export async function GET(req: NextRequest) {
  const p = period(req.nextUrl.searchParams.get('p') ?? undefined);
  const { db, staff } = await requireStaff();
  if (!ACCOUNTING.includes(staff.role)) return new NextResponse('Only the accounts team can download SQL Account files.', { status: 403 });
  const { data, error } = await db.rpc('sql_invoice_export', { p_period: p });
  if (error) return new NextResponse(error.message, { status: 500 });
  const rows = ((data ?? []) as Record<string, unknown>[]).filter(r => !r.problem);
  const csv = [COLS.join(','), ...rows.map(r => KEYS.map(k => esc(r[k])).join(','))].join('\r\n') + '\r\n';
  return new NextResponse(csv, {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="SQL invoices ${p.slice(0, 7)}.csv"`, 'cache-control': 'private, no-store' },
  });
}
