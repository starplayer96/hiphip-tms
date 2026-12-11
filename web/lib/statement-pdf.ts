import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { StatementData } from './statement';

const money = (n: number | null) => (n === null ? '' : n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const month = (p: string) => new Date(p + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).toUpperCase();
const GREEN = rgb(0, 0.275, 0.235), GREY = rgb(0.36, 0.42, 0.39), LINE = rgb(0.87, 0.9, 0.88);

function wrap(t: string, width: number): string[] {
  const out: string[] = []; let cur = '';
  for (const w of t.split(' ')) { if ((cur + ' ' + w).trim().length > width) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
  if (cur) out.push(cur); return out;
}

export async function statementPdf(s: StatementData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Statement ${s.unitCode} ${month(s.period)}`);
  pdf.setAuthor('Hip Hip Management Sdn Bhd');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 42;
  let page = pdf.addPage([W, H]); let y = H - M;

  const text = (p: PDFPage, t: string, x: number, yy: number, f: PDFFont = font, size = 9, color = rgb(0.08, 0.13, 0.11)) =>
    p.drawText(t, { x, y: yy, size, font: f, color });
  const right = (p: PDFPage, t: string, xr: number, yy: number, f: PDFFont = font, size = 9) => text(p, t, xr - f.widthOfTextAtSize(t, size), yy, f, size);
  const fit = (t: string, w: number, f = font, size = 9) => { let s = t; while (s.length > 3 && f.widthOfTextAtSize(s, size) > w) s = s.slice(0, -2); return s === t ? t : s + '…'; };
  const cols = { date: M, doc: M + 58, desc: M + 150, in: W - M - 90, out: W - M };

  const header = () => {
    text(page, 'HIP HIP MANAGEMENT SDN BHD', M, y, bold, 14, GREEN); y -= 18;
    text(page, `OWNER STATEMENT · ${month(s.period)}`, M, y, bold, 11); y -= 22;
    text(page, 'Owner', M, y, font, 9, GREY); text(page, s.ownerName, M + 60, y, bold); y -= 13;
    text(page, 'Unit', M, y, font, 9, GREY); text(page, s.unitCode, M + 60, y, bold); y -= 13;
    if (!s.approved) { text(page, 'DRAFT: not yet approved', M, y, bold, 9, rgb(0.7, 0.14, 0.1)); y -= 13; }
    if (s.partNote) { for (const t of wrap(s.partNote, 95)) { text(page, t, M, y, bold, 8, rgb(0.7, 0.14, 0.1)); y -= 11; } }
    y -= 8;
    page.drawRectangle({ x: M, y: y - 5, width: W - 2 * M, height: 18, color: rgb(0.93, 0.95, 0.94) });
    text(page, 'Date', cols.date + 3, y, bold); text(page, 'Document', cols.doc, y, bold); text(page, 'Description', cols.desc, y, bold);
    right(page, 'In (RM)', cols.in, y, bold); right(page, 'Out (RM)', cols.out - 3, y, bold); y -= 20;
  };
  const row = (d: string, doc: string, desc: string, inn: string, out: string, f = font) => {
    if (y < M + 120) { page = pdf.addPage([W, H]); y = H - M; header(); }
    text(page, d, cols.date + 3, y, f); text(page, fit(doc, 88, f), cols.doc, y, f); text(page, fit(desc, cols.in - cols.desc - 75, f), cols.desc, y, f);
    right(page, inn, cols.in, y, f); right(page, out, cols.out - 3, y, f);
    page.drawLine({ start: { x: M, y: y - 5 }, end: { x: W - M, y: y - 5 }, thickness: 0.5, color: LINE });
    y -= 16;
  };

  header();
  row('', '', 'Balance brought forward', s.opening >= 0 ? money(s.opening) : '', s.opening < 0 ? money(-s.opening) : '', bold);
  for (const l of s.lines) row(dmy(l.line_date), l.doc_no ?? '', l.description, money(l.money_in), money(l.money_out));
  y -= 6;
  const total = (label: string, v: string, b = false) => { right(page, label, cols.in, y, b ? bold : font, 10); right(page, v, cols.out - 3, y, b ? bold : font, 10); y -= 15; };
  total('Total in', money(s.totalIn));
  total('Total deducted', money(s.totalOut));
  total('Available (brought forward + in - deducted)', money(s.opening + s.totalIn - s.totalOut));
  total('Paid to owner', money(s.payout), true);
  total(s.closing < 0 ? 'Owed by owner, carried forward' : 'Carried forward', money(s.closing), true);
  y -= 12;
  const notes = [
    'Rent is shown in the month it was received. Management fee (TMS) is charged on the tenancy agreement rent.',
    'Everything is deducted before payout; only a balance above zero is paid out. A minus balance is carried forward.',
    'Tenant deposits are held by Hip Hip Management and are not part of this statement.',
  ];
  for (const n of notes) { text(page, n, M, y, font, 8, GREY); y -= 11; }
  return pdf.save();
}
