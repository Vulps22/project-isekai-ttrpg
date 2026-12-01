/**
 * A title's effects, written by the SM in YAML. Everything a title gives is
 * held only while the creature has the title.
 *
 *   levels: 2                  # added to the creature's level
 *   skills:                    # a list (level 1) or name: level
 *     Fireball: 3
 *   grants: [table.messaging]
 *   revokes: [entity.self.move]
 */
import { parse as parseYaml } from 'yaml';
import { parsePermission } from './permissions';

export interface TitleSpec {
  levels: number;
  skills: Array<{ name: string; level: number }>;
  grants: string[];
  revokes: string[];
}

const TOP_KEYS = ['levels', 'skills', 'grants', 'revokes'];

export const EMPTY_TITLE: TitleSpec = { levels: 0, skills: [], grants: [], revokes: [] };

export type TitleParseResult = { ok: true; spec: TitleSpec } | { ok: false; errors: string[] };

/** Parse and check title YAML. `skillNames` are the skills it may hand out; leave it out to skip that check. */
export function parseTitleYaml(src: string, skillNames?: string[]): TitleParseResult {
  if (!src.trim()) return { ok: true, spec: { ...EMPTY_TITLE, skills: [], grants: [], revokes: [] } };
  let doc: unknown;
  try {
    doc = parseYaml(src);
  } catch (e) {
    return { ok: false, errors: [`YAML: ${(e as Error).message.split('\n')[0]}`] };
  }
  if (doc === null || doc === undefined) return { ok: true, spec: { ...EMPTY_TITLE, skills: [], grants: [], revokes: [] } };
  if (typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, errors: [`A title is a set of keys: ${TOP_KEYS.join(', ')}.`] };
  const root = doc as Record<string, unknown>;
  const errors: string[] = [];
  const spec: TitleSpec = { levels: 0, skills: [], grants: [], revokes: [] };

  for (const k of Object.keys(root)) {
    if (!TOP_KEYS.includes(k)) errors.push(`Unknown key "${k}". Use ${TOP_KEYS.join(', ')}.`);
  }

  if (root.levels !== undefined) {
    const n = Number(root.levels);
    if (!Number.isInteger(n) || n < 0) errors.push('levels: expected a whole number.');
    else spec.levels = n;
  }

  const known = skillNames && new Map(skillNames.map(n => [n.trim().toLowerCase(), n]));
  const addSkill = (name: unknown, level: unknown) => {
    if (typeof name !== 'string' || !name.trim()) { errors.push(`skills: "${String(name)}" isn't a skill name.`); return; }
    const lv = Number(level);
    if (!Number.isInteger(lv) || lv < 1) { errors.push(`skills: ${name} needs a level of 1 or more.`); return; }
    const real = known ? known.get(name.trim().toLowerCase()) : name.trim();
    if (!real) { errors.push(`skills: no skill called "${name}".`); return; }
    spec.skills.push({ name: real, level: lv });
  };
  const rawSkills = root.skills;
  if (Array.isArray(rawSkills)) rawSkills.forEach(s => addSkill(s, 1));
  else if (rawSkills && typeof rawSkills === 'object') for (const [n, lv] of Object.entries(rawSkills)) addSkill(n, lv ?? 1);
  else if (rawSkills !== undefined && rawSkills !== null) errors.push('skills: expected a list of skill names, or name: level.');

  for (const key of ['grants', 'revokes'] as const) {
    const raw = root[key];
    if (raw === undefined || raw === null) continue;
    const list = Array.isArray(raw) ? raw : [raw];
    for (const v of list) {
      if (typeof v !== 'string') { errors.push(`${key}: "${String(v)}" isn't a permission.`); continue; }
      const p = parsePermission(v);
      if (!p.ok) errors.push(`${key}: ${p.error}`);
      else spec[key].push(p.value);
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, spec };
}

const cache = new Map<string, TitleSpec>();

/** Read already-checked title YAML. Bad YAML reads as a title that gives nothing. */
export function cachedTitle(yaml: string): TitleSpec {
  let spec = cache.get(yaml);
  if (!spec) {
    const r = parseTitleYaml(yaml);
    spec = r.ok ? r.spec : EMPTY_TITLE;
    if (cache.size > 500) cache.clear();
    cache.set(yaml, spec);
  }
  return spec;
}
