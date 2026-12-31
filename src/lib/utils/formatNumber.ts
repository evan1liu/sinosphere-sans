/**
 * Format integer counts using East Asian 4-digit myriad comma grouping (每四個數字一個逗號).
 * Examples: 999 -> "999", 1234 -> "1234", 12345 -> "1,2345", 914093 -> "91,4093", 12345678 -> "1234,5678".
 */
export function formatCount(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '0';
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return String(value);
  const neg = num < 0;
  const absStr = Math.trunc(Math.abs(num)).toString();
  const grouped = absStr.replace(/\B(?=(\d{4})+(?!\d))/g, ',');
  return neg ? `-${grouped}` : grouped;
}
