export type BankRow = { txn_date: string; description: string; reference: string; direction: 'IN' | 'OUT'; amount: string; running_balance: string; payer: string };
export function parseBankFile(text: string): { headerLine: number; rows: BankRow[]; problems: { line: number; reason: string; text: string }[]; bank: string };
export function toIsoDate(s: string): string | null;
export function splitCsvLine(line: string): string[];
