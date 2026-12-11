export const rm = (n: number | string | null | undefined) =>
  n === null || n === undefined || n === '' ? '' : Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const ddmmyy = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

export const monthName = (p: string) =>
  new Date(p + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** First day of the month, YYYY-MM-01. Defaults to last month (month-end work is for the month just finished). */
export function period(p?: string | null): string {
  if (p && /^\d{4}-\d{2}(-01)?$/.test(p)) return p.slice(0, 7) + '-01';
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kuala_Lumpur' }));
  const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() - 1, 1));
  return d.toISOString().slice(0, 10);
}

/** This month (Malaysia time), YYYY-MM-01. Month pages do not go past it. */
export function thisMonth(): string {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kuala_Lumpur' }));
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1)).toISOString().slice(0, 10);
}

export const shiftMonth = (p: string, by: number) => {
  const d = new Date(p + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + by); return d.toISOString().slice(0, 10);
};
