-- 0005: close the Supabase security-advisor warnings on SECURITY DEFINER functions.
-- Signed-out visitors (anon) get no access to these at all. audit() is a trigger
-- function only, so nobody needs to call it through the API.
revoke execute on function audit() from public, anon, authenticated;
revoke execute on function staff_role() from public, anon;
revoke execute on function check_role(text[]) from public, anon;
grant execute on function staff_role() to authenticated, service_role;
grant execute on function check_role(text[]) to authenticated, service_role;
