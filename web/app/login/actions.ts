'use server';
import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { supabase } from '@/lib/supabase/server';

export async function sendLink(form: FormData) {
  const email = String(form.get('email') || '').trim().toLowerCase();
  const h = await headers();
  const origin = `${h.get('x-forwarded-proto') ?? 'https'}://${h.get('host')}`;
  const db = await supabase();
  // shouldCreateUser false: only people Kelly has added in Supabase Auth can get a link
  await db.auth.signInWithOtp({ email, options: { emailRedirectTo: `${origin}/auth/callback`, shouldCreateUser: false } });
  redirect('/login?sent=1');   // same answer whether or not the email exists
}
