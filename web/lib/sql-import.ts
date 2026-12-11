// SQL Account clipboard-import layouts, copied from Kelly's "SQL Import (2025 method) v6.9" sheet.
// Payment method 310-000 = Public Bank 3206984010. Amounts are plain numbers (no thousands commas).
export type PaymentRow = {
  sheet: string; doc_no: string | null; doc_date: string; code: string | null; company_name: string | null;
  description: string; amount: number | string; gl: string | null; gl_name: string | null; bank_line_id: number; problem: string | null;
};

const BANK = '310-000';
const NONE = '----';
const money = (v: number | string) => Number(v).toFixed(2);

const PAYMENT_HEAD = ['DOCNO(20)', 'CODE(10)', 'DOCDATE', 'AREA(10)', 'AGENT(10)', 'DESCRIPTION(200)', 'PAYMENTMETHOD(10)', 'CHEQUENUMBER(20)',
  'PROJECT(20)', 'PAYMENTPROJECT(20)', 'CURRENCYRATE', 'BANKCHARGE', 'DOCAMT', 'CANCELLED(1)', 'NONREFUNDABLE', 'BOUNCEDDATE', '_DOCTYPE', '_DOCNO', '_KOAMT'];
const payment = (r: PaymentRow) => [r.doc_no, r.code, r.doc_date, NONE, NONE, r.description, BANK, 'TRANSFER', NONE, NONE, '1', '0.00', money(r.amount), 'F', 'F', '', '', '', ''];

const REFUND_HEAD = ['DOCNO(20)', 'CODE(10)', 'DOCDATE', 'DESCRIPTION(200)', 'AREA(10)', 'AGENT(10)', 'PAYMENTMETHOD(10)', 'CHEQUENUMBER(20)', 'PROJECT(20)',
  'PAYMENTPROJECT(20)', 'CURRENCYRATE', 'BANKCHARGE', 'DOCAMT', 'UNAPPLIEDAMT', 'CANCELLED(1)', 'BOUNCEDDATE', '_DOCTYPE', '_DOCNO', '_KOAMT'];
const refund = (r: PaymentRow) => [r.doc_no, r.code, r.doc_date, r.description, NONE, NONE, BANK, 'TRANSFER', NONE, NONE, '1', '0.00', money(r.amount), money(r.amount), 'F', '', '', '', ''];

const CASHBOOK_HEAD = ['DOCNO(20)', 'DOCDATE', 'DESCRIPTION(200)', 'DESCRIPTION2(200)', 'PAYMENTMETHOD(10)', 'AREA(10)', 'AGENT(10)', 'PROJECT(20)',
  'CHEQUENUMBER(20)', 'CURRENCYRATE', 'BANKCHARGE', 'BOUNCEDDATE', 'EIV_UTC', 'IRBM_UUID', 'IRBM_LONGID', 'IRBM_STATUS', 'COMPANYNAME(100)',
  'ADDRESS1(60)', 'ADDRESS2(60)', 'ADDRESS3(60)', 'ADDRESS4(60)', 'POSTCODE(10)', 'CITY(50)', 'STATE(50)', 'COUNTRY(2)', 'PHONE1(200)',
  'SALESTAXNO(25)', 'SERVICETAXNO(25)', 'TIN(14)', 'IDTYPE', 'IDNO(20)', 'TOURISMNO(17)', 'SIC(10)', 'SUBMISSIONTYPE',
  '_AREA(10)', '_AGENT(10)', '_PROJECT(20)', '_CODE(10)', '_DESCRIPTION(200)', '_TAX(10)', '_TAXAMT', '_TAXINCLUSIVE', '_AMOUNT'];
const cashbook = (r: PaymentRow) => [r.doc_no, r.doc_date, r.description, '', BANK, NONE, NONE, NONE, 'TRANSFER', '1.00', '0.00', '', '', '', '', '',
  r.company_name, ...Array(17).fill(''), NONE, NONE, NONE, r.gl, r.gl_name, '', '', 'F', money(r.amount)];

export const SHEETS = {
  or:       { sheet: 'customer_payment', title: 'Customer Payment (OR)', menu: 'Customer > Payment', head: PAYMENT_HEAD, row: payment },
  refund:   { sheet: 'customer_refund',  title: 'Customer Refund (PV)',  menu: 'Customer > Refund', head: REFUND_HEAD, row: refund },
  supplier: { sheet: 'supplier',         title: 'Supplier Payment',      menu: 'Supplier > Payment', head: PAYMENT_HEAD, row: payment },
  cbpv:     { sheet: 'cash_book_pv',     title: 'Cash Book PV',          menu: 'GL > Cash Book (Payment Voucher)', head: CASHBOOK_HEAD, row: cashbook },
  cbor:     { sheet: 'cash_book_or',     title: 'Cash Book OR',          menu: 'GL > Cash Book (Official Receipt)', head: CASHBOOK_HEAD, row: cashbook },
} as const;
export type SheetKey = keyof typeof SHEETS;

const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export function sheetCsv(key: SheetKey, rows: PaymentRow[]): string {
  const def = SHEETS[key];
  const mine = rows.filter(r => r.sheet === def.sheet && !r.problem);
  return [def.head, ...mine.map(r => def.row(r))].map(l => l.map(esc).join(',')).join('\r\n') + '\r\n';
}
