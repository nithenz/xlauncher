type Cell = string | number | boolean | null | undefined;

const text = (cell: Cell) => (cell === undefined || cell === null || cell === '' ? '-' : String(cell));

/** Rows in columns, each column as wide as its longest cell. */
export function table(head: string[], rows: Cell[][]): string {
  if (!rows.length) return 'Nothing to show.';
  const lines = [head, ...rows.map((row) => row.map(text))];
  const widths = head.map((_, column) => Math.max(...lines.map((line) => line[column]!.length)));
  return lines.map((line) => line.map((cell, column) => cell.padEnd(widths[column]!)).join('  ').trimEnd()).join('\n');
}

/** A name and a value on each line. What has no value is left out. */
export function facts(pairs: [name: string, value: Cell][]): string {
  const known = pairs.filter(([, value]) => value !== undefined && value !== null && value !== '');
  const width = Math.max(0, ...known.map(([name]) => name.length));
  return known.map(([name, value]) => `${name.padEnd(width)}  ${String(value)}`).join('\n');
}

const two = (n: number) => String(n).padStart(2, '0');

/** "2026-03-09 18:05" in this computer's own time. */
export function when(ms: number | undefined): string | undefined {
  if (!ms) return undefined;
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function bytes(n: number): string {
  if (n < 1024 ** 2) return `${Math.ceil(n / 1024)} KB`;
  return n < 1024 ** 3 ? `${Math.round(n / 1024 ** 2)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** "3 h 20 min" from seconds. */
export function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
