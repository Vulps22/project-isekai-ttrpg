/**
 * Permissions are dotted paths: `entity.sheet.pools.hp`. A grant may use `*`
 * for one segment (`entity.sheet.stats.*.xp`) or end in `*` to cover everything
 * below it (`entity.sheet.*`, or `*` for the System Master).
 *
 * Pure functions only, so they run the same on the server and in tests.
 */

const SEGMENT = /^[a-z0-9_]+$|^\*$/;

/** Tidy a permission string, or explain what's wrong with it. */
export function parsePermission(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim().toLowerCase();
  if (!value) return { ok: false, error: 'Empty permission.' };
  const parts = value.split('.');
  for (const p of parts) {
    if (!SEGMENT.test(p)) {
      return { ok: false, error: `"${raw}" has a bad part "${p}". Use letters, numbers, _ and * between dots.` };
    }
  }
  return { ok: true, value };
}

/** Does one grant cover one permission? */
export function grantCovers(grant: string, permission: string): boolean {
  const g = grant.split('.');
  const p = permission.split('.');
  for (let i = 0; i < g.length; i++) {
    const last = i === g.length - 1;
    if (g[i] === '*' && last) return true; // covers this branch and everything under it
    if (i >= p.length) return false;
    if (g[i] !== '*' && g[i] !== p[i]) return false;
  }
  return g.length === p.length;
}

/** Does any of these grants cover the permission? */
export function hasPermission(grants: Iterable<string>, permission: string): boolean {
  for (const g of grants) if (grantCovers(g, permission)) return true;
  return false;
}

/**
 * Is a permission allowed? It must be granted, and not revoked. Revokes beat
 * grants, so Paralysis (revokes entity.self.move) stops even a creature with
 * a movement skill. A revoke of `entity.self.*` blocks everything under it.
 */
export function allowed(grants: Iterable<string>, revokes: Iterable<string>, permission: string): boolean {
  return hasPermission(grants, permission) && !hasPermission(revokes, permission);
}

/** A name as one permission segment: "Fire Ball" -> fire_ball. */
export function slug(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || '_';
}

/**
 * The sheet permission for one field of a creature's own sheet. Sections:
 * basics (name, species, age, class, level), pools (hp, mp, stamina, ap),
 * stats/skills (by name, with .xp under each), titles and items (by name).
 */
export function sheetPerm(section: string, field: string, xp = false): string {
  return `entity.sheet.${section}.${slug(field)}${xp ? '.xp' : ''}`;
}
