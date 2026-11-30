/**
 * A skill's behaviour, written by the SM in YAML and checked here. Parsing is
 * pure: the caller hands in the stat names it knows so typos are caught on
 * save rather than mid-session.
 */
import { parse as parseYaml } from 'yaml';
import { namesIn, parseDice, parseExpr } from './expr';
import { parsePermission } from './permissions';

type Expr = ReturnType<typeof parseExpr>;
type Dice = ReturnType<typeof parseDice>;

export type Target =
  | { kind: 'one' }
  | { kind: 'self' }
  | { kind: 'none' }
  | { kind: 'any' }
  | { kind: 'area'; radius: Expr };

export type Step =
  | { kind: 'attack'; roll: Dice; type: string }
  | { kind: 'reveal'; show: string[]; askTarget: boolean; covert: boolean }
  | { kind: 'message'; minutes: Expr }
  | { kind: 'heal'; roll: Dice; pool: 'hp' | 'mp' | 'stamina' }
  | { kind: 'ask_sm' };

export type Hook =
  | { kind: 'luck' }
  | { kind: 'defend' }
  | { kind: 'initiative' }
  | { kind: 'resist'; element: string }
  | { kind: 'immune'; element: string };

export interface SkillSpec {
  item: string;
  target: Target;
  costs: { ap?: Expr; mana?: Expr; stamina?: Expr };
  /** Permissions, each unlocked from a skill level. */
  grants: Array<{ minLevel: number; permission: string }>;
  /** Permissions taken away (Paralysis revokes entity.self.move). Revokes beat grants. */
  revokes: Array<{ minLevel: number; permission: string }>;
  onUse: Step[];
  hooks: Hook[];
}

export const SHEET_SECTIONS = ['basics', 'pools', 'stats', 'skills', 'xp', 'titles', 'items'];
const HEAL_POOLS = ['hp', 'mp', 'stamina'];
const TOP_KEYS = ['item', 'target', 'costs', 'grants', 'revokes', 'on_use', 'hooks'];

export type ParseResult = { ok: true; spec: SkillSpec } | { ok: false; errors: string[] };

export const EMPTY_SPEC: SkillSpec = { item: '', target: { kind: 'one' }, costs: {}, grants: [], revokes: [], onUse: [], hooks: [] };

/**
 * Parse and check skill YAML. `knownNames` are the names maths may read
 * besides `level` and `creature.level`: typically `stat.<name>`, `stat.<role>`
 * and `setting.<key>`. Leave it out to skip the name check (reading YAML that
 * was already checked when it was saved).
 */
export function parseSkillYaml(src: string, knownNames?: string[]): ParseResult {
  const errors: string[] = [];
  if (!src.trim()) return { ok: true, spec: { ...EMPTY_SPEC } };

  let doc: unknown;
  try {
    doc = parseYaml(src);
  } catch (e) {
    return { ok: false, errors: [`YAML: ${(e as Error).message.split('\n')[0]}`] };
  }
  if (doc === null || doc === undefined) return { ok: true, spec: { ...EMPTY_SPEC } };
  if (typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, errors: [`A skill is a set of keys: ${TOP_KEYS.join(', ')}.`] };
  const root = doc as Record<string, unknown>;

  for (const k of Object.keys(root)) {
    if (!TOP_KEYS.includes(k)) errors.push(`Unknown key "${k}". Use ${TOP_KEYS.join(', ')}.`);
  }

  const known = knownNames && new Set(['level', 'creature.level', ...knownNames.map(n => n.toLowerCase())]);
  const allowed = { has: (n: string) => !known || known.has(n) };
  const expr = (where: string, v: unknown): Expr | undefined => {
    if (typeof v !== 'number' && typeof v !== 'string') { errors.push(`${where}: expected a number or a sum like "level * 2".`); return undefined; }
    try {
      const node = parseExpr(String(v));
      for (const n of namesIn(node)) if (!allowed.has(n)) errors.push(`${where}: unknown name "${n}".`);
      return node;
    } catch (e) { errors.push(`${where}: ${(e as Error).message}`); return undefined; }
  };
  const dice = (where: string, v: unknown): Dice | undefined => {
    if (typeof v !== 'string') { errors.push(`${where}: dice look like "2d6" or "{level}d6".`); return undefined; }
    try {
      const d = parseDice(v);
      for (const n of [...namesIn(d.count), ...namesIn(d.sides), ...namesIn(d.bonus)]) if (!allowed.has(n)) errors.push(`${where}: unknown name "${n}".`);
      return d;
    } catch (e) { errors.push(`${where}: ${(e as Error).message}`); return undefined; }
  };
  const word = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

  const spec: SkillSpec = { ...EMPTY_SPEC, costs: {}, grants: [], revokes: [], onUse: [], hooks: [] };

  // item
  if (root.item !== undefined) {
    if (typeof root.item !== 'string') errors.push('item: expected a name like Fists.');
    else spec.item = root.item.trim();
  }

  // target
  if (root.target !== undefined) {
    const t = word(root.target);
    const area = /^area\((.*)\)$/.exec(t);
    if (area) {
      const radius = expr('target area', area[1]);
      if (radius) spec.target = { kind: 'area', radius };
    } else if (t === 'one' || t === 'self' || t === 'none' || t === 'any') {
      spec.target = { kind: t };
    } else {
      errors.push(`target: "${String(root.target)}" isn't one of one, self, none, any, area(radius).`);
    }
  }

  // costs
  if (root.costs !== undefined) {
    if (typeof root.costs !== 'object' || root.costs === null || Array.isArray(root.costs)) errors.push('costs: expected ap, mana and/or stamina.');
    else {
      for (const [k, v] of Object.entries(root.costs)) {
        if (k !== 'ap' && k !== 'mana' && k !== 'stamina') { errors.push(`costs: unknown cost "${k}". Use ap, mana or stamina.`); continue; }
        const e = expr(`costs.${k}`, v);
        if (e) spec.costs[k] = e;
      }
    }
  }

  // grants and revokes: a list (from level 1) or a map of level -> list
  const readPerms = (key: 'grants' | 'revokes') => {
    const raw = root[key];
    const add = (minLevel: number, v: unknown) => {
      if (typeof v !== 'string') { errors.push(`${key}: "${String(v)}" isn't a permission.`); return; }
      const p = parsePermission(v);
      if (!p.ok) errors.push(`${key}: ${p.error}`);
      else spec[key].push({ minLevel, permission: p.value });
    };
    if (raw === undefined || raw === null) return;
    if (Array.isArray(raw)) raw.forEach(g => add(1, g));
    else if (typeof raw === 'object') {
      for (const [lv, list] of Object.entries(raw)) {
        const n = Number(lv);
        if (!Number.isInteger(n) || n < 1) { errors.push(`${key}: "${lv}" isn't a skill level.`); continue; }
        (Array.isArray(list) ? list : [list]).forEach(g => add(n, g));
      }
    } else errors.push(`${key}: expected a list of permissions.`);
  };
  readPerms('grants');
  readPerms('revokes');

  // on_use
  const steps = root.on_use ?? [];
  if (!Array.isArray(steps)) errors.push('on_use: expected a list of steps.');
  else steps.forEach((raw, i) => {
    const where = `on_use step ${i + 1}`;
    const [name, body] = typeof raw === 'string' ? [raw, {}] : Object.entries(raw ?? {})[0] ?? ['', {}];
    const b = (body ?? {}) as Record<string, unknown>;
    if (name === 'attack') {
      const roll = dice(`${where} roll`, b.roll);
      if (roll) spec.onUse.push({ kind: 'attack', roll, type: word(b.type) });
    } else if (name === 'reveal') {
      const show = Array.isArray(b.show) ? b.show.map(word) : ['basics', 'stats'];
      for (const s of show) if (!SHEET_SECTIONS.includes(s)) errors.push(`${where}: can't show "${s}". Use ${SHEET_SECTIONS.join(', ')}.`);
      spec.onUse.push({ kind: 'reveal', show, askTarget: b.ask_target === true, covert: b.covert === true });
    } else if (name === 'message') {
      const minutes = expr(`${where} minutes`, b.minutes ?? 'level');
      if (minutes) spec.onUse.push({ kind: 'message', minutes });
    } else if (name === 'heal') {
      const roll = dice(`${where} roll`, b.roll);
      const pool = word(b.pool) || 'hp';
      if (!HEAL_POOLS.includes(pool)) errors.push(`${where}: pool must be hp, mp or stamina.`);
      else if (roll) spec.onUse.push({ kind: 'heal', roll, pool: pool as 'hp' });
    } else if (name === 'ask_sm') {
      spec.onUse.push({ kind: 'ask_sm' });
    } else {
      errors.push(`${where}: unknown step "${String(name)}". Use attack, reveal, message, heal or ask_sm.`);
    }
  });

  // hooks
  const hooks = root.hooks ?? [];
  if (!Array.isArray(hooks)) errors.push('hooks: expected a list.');
  else hooks.forEach(raw => {
    const [name, body] = typeof raw === 'string' ? [raw, undefined] : Object.entries(raw ?? {})[0] ?? ['', undefined];
    if (name === 'luck' || name === 'defend' || name === 'initiative') spec.hooks.push({ kind: name });
    else if (name === 'resist' || name === 'immune') {
      const element = word(body);
      if (!element) errors.push(`hooks: ${name} needs an element, like "${name}: heat".`);
      else spec.hooks.push({ kind: name, element });
    } else errors.push(`hooks: unknown hook "${String(name)}". Use luck, defend, initiative, resist or immune.`);
  });

  return errors.length ? { ok: false, errors } : { ok: true, spec };
}

/** Permissions a skill gives at a level. */
export function grantsAt(spec: SkillSpec, level: number): string[] {
  return spec.grants.filter(g => level >= g.minLevel).map(g => g.permission);
}

/** Permissions a skill takes away at a level. */
export function revokesAt(spec: SkillSpec, level: number): string[] {
  return spec.revokes.filter(g => level >= g.minLevel).map(g => g.permission);
}

/** The older skill_def columns, kept in step with the YAML for anything that still reads them. */
export function summaryColumns(spec: SkillSpec) {
  const attack = spec.onUse.find(s => s.kind === 'attack');
  return {
    item: spec.item,
    noTarget: spec.target.kind === 'none' || spec.target.kind === 'self',
    dealsDamage: !!attack,
    element: attack?.kind === 'attack' ? attack.type : '',
    usesMana: spec.costs.mana !== undefined,
    usesStamina: spec.costs.stamina !== undefined,
  };
}

const cache = new Map<string, SkillSpec>();

/** Read already-checked YAML, remembering the result. Bad YAML reads as an empty (passive) skill. */
export function cachedSpec(yaml: string): SkillSpec {
  let spec = cache.get(yaml);
  if (!spec) {
    const r = parseSkillYaml(yaml);
    spec = r.ok ? r.spec : EMPTY_SPEC;
    if (cache.size > 500) cache.clear();
    cache.set(yaml, spec);
  }
  return spec;
}
