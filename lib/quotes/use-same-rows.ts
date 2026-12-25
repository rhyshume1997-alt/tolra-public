"use client";

/**
 * BOUNDARY (module 3, Quotes): a list read again that says exactly the same stays the very list that was there, so nothing is worked out or drawn again.
 * Inputs: the rows as last read. Outputs: the same rows; the earlier array when every row, every field and the order are the same.
 * Must not change: any difference at all gives the new rows.
 */
import { useState } from "react";

export function sameRows<T extends object>(one: readonly T[], two: readonly T[]): boolean {
  return one === two || (one.length === two.length && one.every((row, i) => {
    const other = two[i];
    const keys = Object.keys(other) as Array<keyof T>;
    return row === other || (Object.keys(row).length === keys.length && keys.every((key) => key in row && row[key] === other[key]));
  }));
}

export function useSameRows<T extends object>(rows: T[]): T[] {
  const [shown, setShown] = useState(rows);
  if (shown === rows || sameRows(shown, rows)) return shown;
  setShown(rows);
  return rows;
}
