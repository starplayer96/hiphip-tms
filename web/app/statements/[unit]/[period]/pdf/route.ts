import { NextResponse, type NextRequest } from 'next/server';
import { requireStaff, ACCOUNTING } from '@/lib/supabase/server';
import { loadStatement } from '@/lib/statement';
import { statementPdf } from '@/lib/statement-pdf';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ unit: string; period: string }> }) {
  const { unit, period } = await params;
  const { db, staff } = await requireStaff();
  if (!ACCOUNTING.includes(staff.role)) return new NextResponse('Only the accounts team can open owner statements.', { status: 403 });
  const s = await loadStatement(db, Number(unit), period);
  if (!s) return new NextResponse('Statement not found', { status: 404 });
  const bytes = await statementPdf(s);
  const name = `Statement ${s.unitCode} ${period.slice(0, 7)}${s.approved ? '' : ' DRAFT'}.pdf`.replace(/[^\w .-]/g, '');
  return new NextResponse(Buffer.from(bytes), {
    headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${name}"`, 'cache-control': 'private, no-store' },
  });
}
