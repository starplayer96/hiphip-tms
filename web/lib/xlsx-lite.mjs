// Minimal .xlsx reader for one-sheet exports (e.g. the myTNB "Manage Account" list).
// Reads the zip central directory (works with files that use data descriptors), inflates with the
// built-in DecompressionStream, and returns the first sheet as rows of strings. No dependencies.

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** @param {ArrayBuffer|Uint8Array} buf */
export async function unzip(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not an Excel (.xlsx) file.');
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  const files = {};
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (u32(b, p) !== 0x02014b50) throw new Error('Damaged Excel file.');
    const method = u16(b, p + 10), csize = u32(b, p + 20), nlen = u16(b, p + 28), xlen = u16(b, p + 30), clen = u16(b, p + 32);
    const local = u32(b, p + 42);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
    const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
    const raw = b.subarray(start, start + csize);
    files[name] = async () => dec.decode(method === 0 ? raw : await inflateRaw(raw));
    p += 46 + nlen + xlen + clen;
  }
  return files;
}

const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&amp;/g, '&');
const colIndex = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

/** First worksheet as an array of rows (strings). */
export async function readFirstSheet(buf) {
  const files = await unzip(buf);
  const shared = [];
  if (files['xl/sharedStrings.xml']) {
    const xml = await files['xl/sharedStrings.xml']();
    for (const si of xml.match(/<si>[\s\S]*?<\/si>/g) ?? []) shared.push(unxml((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map(t => t.replace(/<[^>]+>/g, '')).join('')));
  }
  const sheetName = Object.keys(files).filter(f => /^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort()[0];
  if (!sheetName) throw new Error('No worksheet found in the Excel file.');
  const xml = await files[sheetName]();
  const rows = [];
  for (const row of xml.match(/<row[^>]*>[\s\S]*?<\/row>|<row[^>]*\/>/g) ?? []) {
    const out = [];
    for (const c of row.match(/<c [^>]*\/>|<c [^>]*>[\s\S]*?<\/c>/g) ?? []) {
      const ref = (c.match(/ r="([A-Z]+\d+)"/) ?? [])[1];
      const type = (c.match(/ t="(\w+)"/) ?? [])[1];
      let v = (c.match(/<v>([\s\S]*?)<\/v>/) ?? [])[1];
      if (type === 'inlineStr') v = (c.match(/<t[^>]*>([\s\S]*?)<\/t>/) ?? [])[1];
      let val = v === undefined ? '' : type === 's' ? shared[Number(v)] ?? '' : unxml(v);
      out[ref ? colIndex(ref) : out.length] = val;
    }
    rows.push(Array.from(out, x => x ?? ''));
  }
  return rows;
}

/**
 * myTNB "Manage Account" export: # | Account Number | Account Nickname | Total Payable (RM) | Premises Address.
 * Returns one entry per account; the account number is cut to its first 12 digits (the export may add a name after it).
 */
export function parseTnbAccountList(rows) {
  const h = rows.findIndex(r => r.some(c => /account number/i.test(c)) && r.some(c => /payable/i.test(c)));
  if (h < 0) throw new Error('This is not the myTNB account list (no "Account Number" and "Total Payable" columns).');
  const head = rows[h].map(c => String(c).toLowerCase());
  const ia = head.findIndex(c => c.includes('account number')), inn = head.findIndex(c => c.includes('nickname')), ip = head.findIndex(c => c.includes('payable'));
  const out = [];
  for (const r of rows.slice(h + 1)) {
    const acct = (String(r[ia] ?? '').match(/\d{10,14}/) ?? [])[0];
    if (!acct) continue;
    const payable = Number(String(r[ip] ?? '').replace(/[,\sRM]/g, ''));
    if (!Number.isFinite(payable)) continue;
    out.push({ account: acct, nickname: String(r[inn] ?? '').trim(), payable: Math.round(payable * 100) / 100 });
  }
  if (!out.length) throw new Error('No accounts found in the file.');
  return out;
}
