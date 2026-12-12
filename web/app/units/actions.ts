'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireStaff, requireRole, ACCOUNTING } from '@/lib/supabase/server';

const s = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const opt = (f: FormData, k: string) => s(f, k) || null;
const num = (f: FormData, k: string) => (s(f, k) === '' ? null : Number(s(f, k).replace(/,/g, '')));
const go = (path: string, msg: Record<string, string>): never => redirect(`${path}?${new URLSearchParams(msg)}`);

/** Tenancy work: admin and Customer Service. */
async function tenancyStaff(path: string) {
  const ctx = await requireStaff();
  if (ctx.staff.role !== 'admin' && ctx.staff.role !== 'cs') go(path, { err: 'Only admin and Customer Service can change tenancies.' });
  return ctx;
}

async function adminOnly(path: string) {
  const ctx = await requireStaff();
  if (ctx.staff.role !== 'admin') go(path, { err: 'Only an admin can change units and tenancies.' });
  return ctx;
}

/** Add a unit: owner (existing or new), project (existing or new), rooms, TMS rate. */
export async function addUnit(form: FormData) {
  const { db, staff } = await adminOnly('/units');
  const code = s(form, 'code');
  if (!code) go('/units', { err: 'Unit code is required, e.g. B12-05 Paradiso.' });

  // project: pick one or type a new name
  let projectId = num(form, 'project_id');
  const newProject = s(form, 'new_project');
  if (!projectId && newProject) {
    const area = s(form, 'new_project_area');
    if (!['DE', 'JB', 'KL'].includes(area)) go('/units', { err: 'Choose the new project area (DE, JB or KL): it goes in the MCW invoice number.' });
    const { data, error } = await db.from('project').insert({ name: newProject, mcw_area: area }).select('id').single();
    if (error) go('/units', { err: `Project: ${error.message}` });
    projectId = data!.id;
  }

  // owner: pick one or type a new name (display name follows SQL Account: NAME (PROPERTY))
  let ownerId = num(form, 'owner_id');
  const newOwner = s(form, 'new_owner').toUpperCase();
  if (!ownerId && newOwner) {
    const property = code.split(' ').slice(1).join(' ') || code;
    const { data, error } = await db.from('owner')
      .insert({ legal_name: newOwner, display_name: `${newOwner} (${property.toUpperCase()})`, email: opt(form, 'owner_email') })
      .select('id').single();
    if (error) go('/units', { err: `Owner: ${error.message}` });
    ownerId = data!.id;
    const bank = { bank_name: opt(form, 'bank_name'), bank_account: opt(form, 'bank_account'), ic_or_reg_no: opt(form, 'owner_ic') };
    if (bank.bank_name || bank.bank_account || bank.ic_or_reg_no) await db.from('owner_private').insert({ owner_id: ownerId, ...bank });
  }
  if (!ownerId) go('/units', { err: 'Pick the owner, or type a new owner name.' });

  const rooms = Number(s(form, 'rooms') || '0');
  const { data: unit, error } = await db.from('unit').insert({
    code, project_id: projectId, owner_id: ownerId, is_room_rental: rooms > 0,
    sql_code: opt(form, 'sql_code')?.toUpperCase() ?? null, rent_code: opt(form, 'rent_code')?.toUpperCase() ?? null,
    tnb_account: opt(form, 'tnb_account'), notes: opt(form, 'notes'),
  }).select('id').single();
  if (error) go('/units', { err: `Unit: ${error.message}` });

  const labels = rooms > 0 ? Array.from({ length: rooms }, (_, i) => `Room ${i + 1}`) : ['Whole'];
  await db.from('room').insert(labels.map(label => ({ unit_id: unit!.id, label })));

  const rate = num(form, 'tms_rate') ?? 10;
  await db.from('tms_rule').insert({
    unit_id: unit!.id, effective_from: s(form, 'tms_from') || new Date().toISOString().slice(0, 10),
    rate: rate / 100, cap: num(form, 'tms_cap'), reason: s(form, 'tms_reason') || `${rate}% of agreed rent (set when unit was added)`, set_by: staff.email,
  });
  revalidatePath('/units');
  go(`/units/${unit!.id}`, { ok: `Unit ${code} added with ${labels.length === 1 && labels[0] === 'Whole' ? 'a whole-unit rental' : `${labels.length} rooms`}.` });
}

export async function addRoom(form: FormData) {
  const unitId = Number(s(form, 'unit_id'));
  const path = `/units/${unitId}`;
  const { db } = await adminOnly(path);
  const label = s(form, 'label');
  if (!label) go(path, { err: 'Room name is required, e.g. Room 6 or Master Room.' });
  const { error } = await db.from('room').insert({ unit_id: unitId, label });
  if (error) go(path, { err: error.message });
  await db.from('unit').update({ is_room_rental: true }).eq('id', unitId).is('is_room_rental', null);
  revalidatePath(path);
  go(path, { ok: `${label} added.` });
}

/** New tenancy agreement: tenant (private details kept apart), rent, deposits, dates. */
export async function addTenancy(form: FormData) {
  const unitId = Number(s(form, 'unit_id'));
  const path = `/units/${unitId}`;
  const { db, staff } = await tenancyStaff(path);
  const roomId = Number(s(form, 'room_id'));
  const name = s(form, 'tenant_name');
  const rent = num(form, 'agreed_rent');
  if (!roomId || !name || rent === null || !s(form, 'start_date')) go(path, { err: 'Room, tenant name, start date and agreed rent are required.' });

  const { data: room } = await db.from('room').select('label, unit:unit_id(code)').eq('id', roomId).single();
  const r = room as unknown as { label: string; unit: { code: string } };
  const { data: running } = await db.from('tenancy').select('id').eq('room_id', roomId).is('actual_move_out', null)
    .or(`end_date.is.null,end_date.gte.${s(form, 'start_date')},holdover_since.not.is.null`);
  if (running?.length && !form.get('replace_ok')) {
    go(path, { err: `${r.label} still has tenancy ${running.map(t => t.id).join(', ')} running. End it first (move-out date), or tick "this replaces the current tenancy".` });
  }

  if (running?.length) {
    // the old agreement stops the day before the new one starts, so the room never has two rents due
    const d = new Date(s(form, 'start_date') + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1);
    const { error } = await db.from('tenancy').update({ end_date: d.toISOString().slice(0, 10), holdover_since: null })
      .in('id', running.map(t => t.id));
    if (error) go(path, { err: `Could not end the current tenancy: ${error.message}` });
  }

  const { data: tenant, error: te } = await db.from('tenant').insert({ full_name: name, email: opt(form, 'tenant_email') }).select('id').single();
  if (te) go(path, { err: `Tenant: ${te.message}` });
  if (opt(form, 'ic_passport') || opt(form, 'phone')) {
    await db.from('tenant_private').insert({ tenant_id: tenant!.id, ic_passport: opt(form, 'ic_passport'), phone: opt(form, 'phone') });
  }

  // ID in the Master Log style: TY-B2912-R3-02 / TY-B2010-01
  const short = r.unit.code.split(' ')[0].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const roomPart = r.label === 'Whole' ? '' : `-R${(r.label.match(/\d+/)?.[0]) ?? r.label.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase()}`;
  const prefix = `TY-${short}${roomPart}-`;
  const { data: same } = await db.from('tenancy').select('id').like('id', `${prefix}%`);
  const id = prefix + String((same?.length ?? 0) + 1).padStart(2, '0');

  const { error } = await db.from('tenancy').insert({
    id, room_id: roomId, tenant_id: tenant!.id,
    start_date: s(form, 'start_date'), end_date: opt(form, 'end_date'), agreed_rent: rent,
    rent_due_day: Number(s(form, 'rent_due_day') || '1'),
    security_deposit: num(form, 'security_deposit') ?? 0, utility_deposit: num(form, 'utility_deposit') ?? 0,
    agreement_url: opt(form, 'agreement_url'), renewal_of: opt(form, 'renewal_of'),
    notes: [opt(form, 'notes'), `Added in app by ${staff.email}`].filter(Boolean).join(' | '),
  });
  if (error) go(path, { err: `Tenancy: ${error.message}` });

  // rent due from go-live (or the start date) up to this month, so receipts can be matched straight away
  const { data: gl } = await db.from('app_setting').select('value').eq('key', 'go_live').single();
  const today = new Date().toISOString().slice(0, 7) + '-01';
  if (gl && today >= gl.value) await db.rpc('generate_rent_due_from', { p_tenancy: id, p_from: gl.value, p_through: today });

  revalidatePath(path);
  go(path, { ok: `Tenancy ${id} added for ${name}.` });
}

/** Tenant moved out: rent stops after this date. Deposit refunds still go through the bank lines. */
export async function endTenancy(form: FormData) {
  const unitId = Number(s(form, 'unit_id'));
  const path = `/units/${unitId}`;
  const { db } = await tenancyStaff(path);
  const id = s(form, 'tenancy_id');
  const out = s(form, 'move_out');
  if (!out) go(path, { err: 'Move-out date is required.' });
  const { data: t } = await db.from('tenancy').select('end_date').eq('id', id).single();
  const { error } = await db.from('tenancy').update({
    actual_move_out: out, end_date: t?.end_date && t.end_date < out ? t.end_date : out,
  }).eq('id', id);
  if (error) go(path, { err: error.message });
  revalidatePath(path);
  go(path, { ok: `${id} ended on ${out}. Refund the deposit from the bank lines when it is paid.` });
}

/** Edit a tenancy: dates, agreement link, notes, tenant contacts, reminder pause. Rent and deposits: admin only. */
export async function editTenancy(form: FormData) {
  const unitId = Number(s(form, 'unit_id'));
  const path = `/units/${unitId}`;
  const { db, staff } = await tenancyStaff(path);
  const id = s(form, 'tenancy_id');
  const { data: t } = await db.from('tenancy').select('tenant_id, start_date').eq('id', id).single();
  if (!t) go(path, { err: `Tenancy ${id} not found.` });
  const end = opt(form, 'end_date');
  if (end && t!.start_date && end < t!.start_date) go(path, { err: 'End date is before the start date.' });
  const change: Record<string, unknown> = {
    end_date: end, agreement_url: opt(form, 'agreement_url'), notes: opt(form, 'notes'),
    reminders_paused: !!form.get('reminders_paused'), reminder_pause_note: opt(form, 'reminder_pause_note'),
  };
  // still staying after the agreement ended: rent keeps being due until a move-out date is entered
  if (form.has('holdover_shown')) {
    const { data: cur } = await db.from('tenancy').select('holdover_since').eq('id', id).single();
    if (!form.get('holdover')) change.holdover_since = null;
    else if (!cur?.holdover_since) {
      const d = end ? new Date(end + 'T00:00:00Z') : new Date(); d.setUTCDate(d.getUTCDate() + (end ? 1 : 0));
      change.holdover_since = d.toISOString().slice(0, 10);
    }
  }
  if (staff.role === 'admin') {
    const rent = num(form, 'agreed_rent');
    if (rent !== null) change.agreed_rent = rent;
    const due = num(form, 'rent_due_day');
    if (due !== null) change.rent_due_day = due;
  }
  const { error } = await db.from('tenancy').update(change).eq('id', id);
  if (error) go(path, { err: error.message });
  if (t!.tenant_id) {
    const name = s(form, 'tenant_name');
    const { error: e1 } = await db.from('tenant').update({ ...(name ? { full_name: name } : {}), email: opt(form, 'tenant_email') }).eq('id', t!.tenant_id);
    if (e1) go(path, { err: `Tenant: ${e1.message}` });
    const { error: e2 } = await db.from('tenant_private').upsert({ tenant_id: t!.tenant_id, phone: opt(form, 'phone'), ...(form.has('ic_passport') ? { ic_passport: opt(form, 'ic_passport') } : {}) });
    if (e2) go(path, { err: `Contact: ${e2.message}` });
  }
  revalidatePath(path);
  go(path, { ok: `${id} saved.` });
}

/** Edit a unit's details. A new TMS % starts from a date (the old rate stays for earlier months). */
export async function editUnit(form: FormData) {
  const unitId = Number(s(form, 'unit_id'));
  const path = `/units/${unitId}`;
  const { db, staff } = await adminOnly(path);
  const room = s(form, 'is_room_rental');
  const { error } = await db.from('unit').update({
    code: s(form, 'code') || undefined, project_id: num(form, 'project_id'), owner_id: num(form, 'owner_id') ?? undefined,
    sql_code: opt(form, 'sql_code')?.toUpperCase() ?? null, rent_code: opt(form, 'rent_code')?.toUpperCase() ?? null,
    is_room_rental: room === '' ? null : room === 'yes',
    tnb_account: opt(form, 'tnb_account'), iwk_account: opt(form, 'iwk_account'), water_account: opt(form, 'water_account'),
    drive_folder_url: opt(form, 'drive_folder_url'), notes: opt(form, 'notes'),
  }).eq('id', unitId);
  if (error) go(path, { err: error.message.includes('unique') ? `That code or utility account is already used by another unit. (${error.message})` : error.message });
  const rate = num(form, 'tms_rate');
  if (rate !== null && s(form, 'tms_from')) {
    const { error: e2 } = await db.from('tms_rule').upsert({
      unit_id: unitId, effective_from: s(form, 'tms_from'), rate: rate / 100, cap: num(form, 'tms_cap'),
      reason: s(form, 'tms_reason') || `Changed to ${rate}% in the app`, set_by: staff.email,
    }, { onConflict: 'unit_id,effective_from' });
    if (e2) go(path, { err: `TMS: ${e2.message}` });
  }
  revalidatePath(path); revalidatePath('/units');
  go(path, { ok: 'Unit saved.' });
}

/** Unit leaves Hip Hip TMS: no more TMS from now on, hidden from the lists. History stays. Can be undone. */
export async function removeFromTms(form: FormData) {
  const unitId = Number(s(form, 'unit_id'));
  const path = `/units/${unitId}`;
  const { db } = await adminOnly(path);
  const reason = s(form, 'reason');
  if (!reason) go(path, { err: 'Give the reason, e.g. owner took the unit back on 31/12/2026.' });
  const back = !!form.get('restore');
  const { error } = await db.from('unit').update(back
    ? { managed: true, excluded_reason: null, archived_on: null }
    : { managed: false, excluded_reason: reason, archived_on: s(form, 'on') || new Date().toISOString().slice(0, 10) }).eq('id', unitId);
  if (error) go(path, { err: error.message });
  revalidatePath(path); revalidatePath('/units');
  go(path, { ok: back ? 'Unit is back under Hip Hip TMS.' : 'Unit removed from TMS. It keeps its history and is hidden from the unit list (tick "Show removed units" to see it).' });
}

/** Delete a unit that was added by mistake (only when nothing was ever recorded on it). */
export async function deleteUnit(form: FormData) {
  const unitId = Number(s(form, 'unit_id'));
  const { db } = await adminOnly(`/units/${unitId}`);
  const { error } = await db.rpc('delete_unit', { p_unit: unitId });
  if (error) go(`/units/${unitId}`, { err: error.message });
  revalidatePath('/units');
  go('/units', { ok: 'Unit deleted.' });
}

/** Owner details. Bank and IC are private (admin only, never on statements). */
export async function editOwner(form: FormData) {
  const ownerId = Number(s(form, 'owner_id'));
  const path = s(form, 'back') || '/owners';
  const { db } = await adminOnly(path);
  const { error } = await db.from('owner').update({
    display_name: s(form, 'display_name') || undefined, legal_name: s(form, 'legal_name') || undefined,
    email: opt(form, 'email'), sql_code: opt(form, 'sql_code')?.toUpperCase() ?? null, notes: opt(form, 'notes'),
  }).eq('id', ownerId);
  if (error) go(path, { err: error.message });
  if (form.has('bank_name')) {
    const { error: e2 } = await db.from('owner_private').upsert({ owner_id: ownerId, bank_name: opt(form, 'bank_name'), bank_account: opt(form, 'bank_account'), ic_or_reg_no: opt(form, 'ic_or_reg_no') });
    if (e2) go(path, { err: `Private details: ${e2.message}` });
  }
  revalidatePath(path);
  go(path, { ok: 'Owner saved.' });
}

/** Owner no longer with Hip Hip: archive (history kept), or delete if they have no units at all. */
export async function archiveOwner(form: FormData) {
  const ownerId = Number(s(form, 'owner_id'));
  const { db } = await adminOnly('/owners');
  const what = s(form, 'what');
  if (what === 'delete') {
    const { error } = await db.rpc('delete_owner', { p_owner: ownerId });
    if (error) go('/owners', { err: error.message });
    revalidatePath('/owners'); go('/owners', { ok: 'Owner deleted.' });
  }
  const active = what === 'restore';
  const { error } = await db.from('owner').update({ active, archived_on: active ? null : new Date().toISOString().slice(0, 10) }).eq('id', ownerId);
  if (error) go('/owners', { err: error.message });
  revalidatePath('/owners');
  go('/owners', { ok: active ? 'Owner restored.' : 'Owner archived. Their history stays; they are hidden from the list.' });
}

/** Credit note: give back all or part of a charge to the owner, dated this month. */
export async function creditNote(form: FormData) {
  const unitId = Number(s(form, 'unit_id'));
  const path = `/units/${unitId}`;
  const { db, staff } = await requireRole(ACCOUNTING);
  const { data, error } = await db.rpc('credit_note', { p_charge: Number(s(form, 'charge_id')), p_amount: num(form, 'amount'), p_reason: s(form, 'reason'), p_by: staff.email });
  if (error) go(path, { err: error.message });
  revalidatePath(path);
  go(path, { ok: `Credit note ${data} made. It shows on this month's owner statement as money back to the owner.` });
}
