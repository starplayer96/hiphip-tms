import { NextResponse, type NextRequest } from 'next/server';
import { requireStaff } from '@/lib/supabase/server';

// Admin switch between the Customer Service and Accounts menus. Only changes what the menu shows.
export async function GET(req: NextRequest) {
  const { staff } = await requireStaff();
  const to = req.nextUrl.searchParams.get('to') === 'cs' ? 'cs' : 'accounts';
  const res = NextResponse.redirect(new URL('/', req.url));
  if (staff.role === 'admin') res.cookies.set('view', to, { path: '/', httpOnly: true, sameSite: 'lax', secure: true, maxAge: 60 * 60 * 24 * 365 });
  return res;
}
