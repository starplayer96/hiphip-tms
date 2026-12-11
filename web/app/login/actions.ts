'use server';
import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { supabase } from '@/lib/supabase/server';

export async function signIn(form: FormData) {
  const email = String(form.get('email') || '').trim().toLowerCase();
  const password = String(form.get('password') || '');
  const db = await supabase();
  const { error } = await db.auth.signInWithPassword({ email, password });
  if (error) redirect('/login?e=bad');   // same answer for wrong email or wrong password
  redirect('/');
}

export async function sendLink(form: FormData) {
  const email = String(form.get('email') || '').trim().toLowerCase();
  const h = await headers();
  const origin = `${h.get('x-forwarded-proto') ?? 'https'}://${h.get('host')}`;
  const db = await supabase();
  // shouldCreateUser false: only people Kelly has added in Supabase Auth can get a link
  await db.auth.signInWithOtp({ email, options: { emailRedirectTo: `${origin}/auth/callback`, shouldCreateUser: false } });
  redirect('/login?sent=1');   // same answer whether or not the email exists
}

export async function changePassword(form: FormData) {
  const password = String(form.get('password') || '');
  const again = String(form.get('again') || '');
  if (password.length < 8) redirect('/password?e=short');
  if (password !== again) redirect('/password?e=match');
  const db = await supabase();
  const { data } = await db.auth.getUser();
  if (!data.user) redirect('/login');
  const { error } = await db.auth.updateUser({ password });
  if (error) redirect('/password?e=fail');
  redirect('/password?ok=1');
}
