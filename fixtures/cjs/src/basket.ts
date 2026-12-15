export interface Line {
  priceCents: number;
  quantity: number;
}

export function lineTotal(line: Line): number {
  return line.priceCents * line.quantity;
}

export function basketTotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0);
}
