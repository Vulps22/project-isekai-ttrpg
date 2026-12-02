/** Plain text of a Markdown article, for searching. */
export function plainText(md: string): string {
  return md.replace(/^\s*(?:[-*]|\d+\.)\s+/gm, '').replace(/[*_>#|`]/g, ' ').replace(/-{3,}/g, ' ').replace(/\s+/g, ' ').trim();
}

export { gridFromBox, gridMetres, snapToCell, type Grid } from '../../spacetimedb/src/rules/rules';
