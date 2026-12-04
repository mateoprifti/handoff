/**
 * The position for a card dropped at `index` among a column's other cards, whose positions are
 * given in ascending order. Fractional, so a move normally rewrites one row. Returns null when
 * the neighbours leave no room in between; the caller then renumbers the column.
 */
export function positionForIndex(sorted: number[], index: number): number | null {
  if (sorted.length === 0) return 0;
  if (index <= 0) return sorted[0]! - 1;
  if (index >= sorted.length) return sorted.at(-1)! + 1;

  const before = sorted[index - 1]!;
  const after = sorted[index]!;
  const middle = (before + after) / 2;
  return middle > before && middle < after ? middle : null;
}
