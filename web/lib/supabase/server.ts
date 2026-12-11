import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

export async function supabase() {
  const store = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: list => { try { list.forEach(({ name, value, options }) => store.set(name, value, options)); } catch { /* called from a page; the proxy refreshes */ } },
    },
  });
}

export type Staff = { email: string; full_name: string; role: 'admin' | 'accounts' | 'cs' | 'site' };

/** The signed-in staff member, or a redirect to /login. */
export async function requireStaff(): Promise<{ db: Awaited<ReturnType<typeof supabase>>; staff: Staff }> {
  const db = await supabase();
  const { data: { user } } = await db.auth.getUser();
  if (!user?.email) redirect('/login');
  const { data } = await db.from('app_user').select('email, full_name, role').eq('email', user.email).eq('active', true).maybeSingle();
  if (!data) redirect('/login?e=not-staff');
  return { db, staff: data as Staff };
}

/** Accounting work (bank posting, month-end, SQL exports, statements approval) is for admin and accounts only. */
export const ACCOUNTING: Staff['role'][] = ['admin', 'accounts'];

/** Like requireStaff, but sends anyone without one of these roles back to Today with a message. */
export async function requireRole(roles: Staff['role'][]) {
  const ctx = await requireStaff();
  if (!roles.includes(ctx.staff.role)) redirect('/?err=' + encodeURIComponent('That page is for the accounts team only.'));
  return ctx;
}

export type View = 'cs' | 'accounts';
/** Which menu to show. CS and accounts get their own; an admin can switch between the two (cookie "view"). */
export async function currentView(staff: Staff): Promise<View> {
  if (staff.role === 'cs') return 'cs';
  if (staff.role !== 'admin') return 'accounts';
  const v = (await cookies()).get('view')?.value;
  return v === 'cs' ? 'cs' : 'accounts';
}
