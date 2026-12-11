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
