import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Show a number the way the window does: with separators, up to `decimals` places. */
export function fmt(n: number, decimals = 0) {
  return n.toLocaleString('en-GB', { maximumFractionDigits: decimals });
}
