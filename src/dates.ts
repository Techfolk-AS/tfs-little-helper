export function isLastWorkingDay(date: string): boolean {
  const current = new Date(`${date}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(current.getTime()) ||
    current.toISOString().slice(0, 10) !== date
  ) {
    throw new Error('Expected a valid date in YYYY-MM-DD format');
  }
  const last = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 0));
  while (last.getUTCDay() === 0 || last.getUTCDay() === 6) last.setUTCDate(last.getUTCDate() - 1);
  return current.getTime() === last.getTime();
}
