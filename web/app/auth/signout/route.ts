import { NextResponse, type NextRequest } from 'next/server';
import { supabase } from '@/lib/supabase/server';

export async function GET(req: NextRequest) {
  const db = await supabase();
  await db.auth.signOut();
  return NextResponse.redirect(new URL('/login', req.url));
}
