// Reads a Public Bank (PBe) statement export (CSV, or an Excel sheet saved as CSV) into bank lines.
// The exact column names are not confirmed yet (waiting on one real export), so this finds the header row
// by its words and accepts the usual layouts: Debit/Credit (or Withdrawal/Deposit) columns, or one Amount
// column with a sign or DR/CR. Bank statements often wrap a long description onto the next row(s) with no
// date and no amount; those rows are joined onto the line above.
// Output rows match import_bank_lines() in 0003_stage1_workflow.sql.

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

export function splitCsvLine(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  // Public Bank wraps text as an Excel formula ="..." so leading zeros survive; unwrap it
  return out.map(s => s.trim().replace(/^="(.*)"$/s, '$1').trim());
}

export function toIsoDate(s) {
  s = String(s || '').trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/))) return iso(year(m[3]), +m[2], +m[1]); // Malaysia: day first
  if ((m = s.match(/^(\d{1,2})[\s\-\/]([A-Za-z]{3})[A-Za-z]*[\s\-\/](\d{2,4})$/))) return iso(year(m[3]), MONTHS[m[2].toUpperCase()], +m[1]);
  return null;
}
const year = y => (y.length === 2 ? 2000 + +y : +y);
function iso(y, mo, d) {
  if (!mo || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function toMoney(s) {
  s = String(s ?? '').trim();
  if (!s || s === '-') return null;
  let neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /\bDR\b/i.test(s) || /-$/.test(s);
  const n = Number(s.replace(/RM|MYR|DR|CR|[(),\s+-]/gi, ''));
  if (!isFinite(n)) return null;
  return { value: n, neg, cr: /\bCR\b/i.test(s) };
}

const find = (cells, words) => cells.findIndex(c => words.some(w => c.toLowerCase().replace(/[^a-z ]/g, '').trim() === w || c.toLowerCase().includes(w)));

const squash = s => String(s || '').replace(/\s+/g, ' ').trim();

// Public Bank (PBe) "Account Activities" CSV: 17 lines of account details, then
// Trn. Date, Cheque No/Ref No, Transaction Description, Debit Amount, Credit Amount, Reference 1..6.
// Reference 1 holds the other party, in a fixed-width layout that depends on the transaction type:
//   DUITNOW TRSF CR/DR : name in the first 25 characters, then their note ("NURUL SYAFIQAH BINTI SUHAFund transfer")
//   TSFR FUND ..ATM/EFT: masked account (10) padded to 20, then the name ("XXXXXX4833          GOPI A/L ...")
//   DEP-ECP / DR-ECP   : a system id; the other party is in Reference 2 ("NAME / ref / ref")
// The masked account number is dropped. IDs go to reference; the other party and notes go to description.
export function splitPublicBankParty(trn, refs) {
  const r1 = refs[0] || '';
  const rest = refs.slice(1).map(x => String(x || '').trim()).filter(Boolean);
  const t = trn.toUpperCase();
  let party = '', notes = [], ids = [];
  if (/^DUITNOW TRSF/.test(t)) {
    // name is padded to about 25 characters; a long name runs straight into the note
    const m = r1.match(/^(.{1,25}?)\s{2,}(.*)$/);
    party = squash(m ? m[1] : r1.slice(0, 25)); notes = [squash(m ? m[2] : r1.slice(25)), ...rest];
  }
  else if (/ATM\/EFT/.test(t) && /^X{4,}\d+/.test(r1)) { party = squash(r1.slice(20)); notes = rest; }
  else if (/ECP/.test(t)) {
    ids = [squash(r1)];
    const [first, ...more] = rest;
    const parts = String(first || '').split(' / ');
    party = squash(String(parts[0]).split(/\s{2,}/)[0]); notes = [...parts.slice(1), ...more].map(squash);
  }
  else { party = squash(r1); notes = rest; }
  party = party.replace(/X{4,}\d+/g, '').trim();
  notes = notes.map(n => squash(n.replace(/X{4,}\d+/g, ''))).filter(n => n && !/^no define$/i.test(n));
  return { party, notes, ids };
}

function parsePublicBank(lines, headerLine) {
  const rows = [], problems = [], seen = new Map();
  for (let i = headerLine + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const c = splitCsvLine(lines[i]);
    const date = toIsoDate(c[0]);
    if (!date) { if (c.some(x => x)) problems.push({ line: i + 1, reason: 'no date', text: lines[i].slice(0, 80) }); continue; }
    const dr = toMoney(c[3]), cr = toMoney(c[4]);
    let direction, amount;
    if (dr && dr.value > 0) { direction = 'OUT'; amount = dr.value; } else if (cr && cr.value > 0) { direction = 'IN'; amount = cr.value; }
    if (!direction) { problems.push({ line: i + 1, reason: 'no amount', text: lines[i].slice(0, 80) }); continue; }
    const trn = squash(c[2]);
    const { party, notes, ids } = splitPublicBankParty(trn, c.slice(5, 11));
    const row = {
      txn_date: date,
      description: [trn, party, ...notes].filter(Boolean).join(' · '),
      reference: [squash(c[1]), ...ids].filter(Boolean).join(' '),
      direction, amount: amount.toFixed(2), running_balance: '', payer: party,
    };
    // No running balance in this export: number identical lines within a day so both are kept,
    // and re-importing the same day gives the same numbers (so nothing is doubled).
    const k = [row.txn_date, row.amount, row.direction, row.description, row.reference].join('|');
    const n = (seen.get(k) || 0) + 1; seen.set(k, n);
    if (n > 1) row.reference = (row.reference + ' #' + n).trim();
    rows.push(row);
  }
  return { headerLine, rows, problems, bank: 'Public Bank' };
}

export function parseBankFile(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const pbe = lines.slice(0, 40).findIndex(l => /^Trn\. Date,/i.test(l.trim()));
  if (pbe >= 0) return parsePublicBank(lines, pbe);
  let headerLine = -1, cols;
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const cells = splitCsvLine(lines[i]);
    const date = find(cells, ['transaction date', 'posting date', 'date']);
    const desc = find(cells, ['transaction description', 'description', 'particulars', 'details', 'transaction']);
    if (date >= 0 && desc >= 0) {
      headerLine = i;
      cols = {
        date, desc,
        ref: find(cells, ['reference', 'ref', 'cheque']),
        debit: find(cells, ['debit', 'withdrawal']),
        credit: find(cells, ['credit', 'deposit']),
        amount: find(cells, ['amount']),
        balance: find(cells, ['balance']),
      };
      break;
    }
  }
  if (headerLine < 0) throw new Error('Could not find the header row (a row with Date and Description). Please send this file to the developer.');
  if (cols.debit < 0 && cols.amount < 0) throw new Error('No Debit/Credit or Amount column found.');

  const rows = [], problems = [];
  for (let i = headerLine + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const c = splitCsvLine(lines[i]);
    const date = toIsoDate(c[cols.date]);
    const hasMoney = [cols.debit, cols.credit, cols.amount].some(k => k >= 0 && toMoney(c[k]));
    if (!date && !hasMoney && rows.length && c[cols.desc] && !c[cols.date]) {   // description wrapped onto the next row
      rows[rows.length - 1].description += ' ' + c[cols.desc];
      if (cols.ref >= 0 && c[cols.ref]) rows[rows.length - 1].reference = (rows[rows.length - 1].reference + ' ' + c[cols.ref]).trim();
      continue;
    }
    if (!date) { if (c.some(x => x)) problems.push({ line: i + 1, reason: 'no date (skipped: totals or a note?)', text: lines[i].slice(0, 80) }); continue; }
    let direction, amount;
    if (cols.debit >= 0 && cols.credit >= 0) {
      const dr = toMoney(c[cols.debit]), cr = toMoney(c[cols.credit]);
      if (dr && dr.value > 0) { direction = 'OUT'; amount = dr.value; }
      else if (cr && cr.value > 0) { direction = 'IN'; amount = cr.value; }
    } else {
      const a = toMoney(c[cols.amount]);
      if (a && a.value > 0) { direction = a.neg ? 'OUT' : 'IN'; amount = a.value; }
    }
    if (!direction) { problems.push({ line: i + 1, reason: 'no amount', text: lines[i].slice(0, 80) }); continue; }
    const bal = cols.balance >= 0 ? toMoney(c[cols.balance]) : null;
    rows.push({
      txn_date: date,
      description: c[cols.desc] || '',
      reference: cols.ref >= 0 ? c[cols.ref] || '' : '',
      direction,
      amount: amount.toFixed(2),
      running_balance: bal ? (bal.neg ? -bal.value : bal.value).toFixed(2) : '',
      payer: '',
    });
  }
  return { headerLine, rows, problems, bank: 'other' };
}
