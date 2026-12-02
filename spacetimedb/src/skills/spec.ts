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
  /** `type` is the damage type; `sub` the part in brackets: "magic (fire)". */
  | { kind: 'attack'; roll: Dice; type: string; sub: string }
  | { kind: 'reveal'; show: string[]; askTarget: boolean; covert: boolean; onRefuse: string[] }
  /** Fate this skill against a number, or `sm` for a challenge the SM sets. Later steps run on success, `onFail` on failure. */
  | { kind: 'fate'; against: Expr | 'sm'; covert: boolean; onFail: Step[] }
  | { kind: 'message'; minutes: Expr }
  /** A permanent mind link, with the target's consent. `max` caps how many the user may hold. */
  | { kind: 'link'; max: Expr }
  | { kind: 'heal'; roll: Dice; pool: 'hp' | 'mp' | 'stamina' }
  /**
   * A lasting change on the user. Each mod multiplies a stat (by role) or a
   * movement number (move_limit, move_cost). `hide` hides the user's token:
   * `skill` Fates this skill against each watcher's Awareness, `obscurity`
   * Fates each watcher's Awareness against the user's Obscurity.
   */
  | { kind: 'effect'; mods: Array<{ key: string; value: Expr }>; hide: '' | 'skill' | 'obscurity'; lasts: 'turn' | 'sm' }
  | { kind: 'ask_sm' };

export type Hook =
  | { kind: 'luck' }
  | { kind: 'defend' }
  | { kind: 'initiative' }
  | { kind: 'memory' }
  | { kind: 'recall' }
  | { kind: 'resist'; element: string }
  | { kind: 'immune'; element: string };

export interface Choice {
  name: string;
  min: Expr;
  max: Expr;
}

/** One button. A skill is one action, or several under `actions:`. */
export interface Action {
  name: string;
  target: Target;
  costs: { ap?: Expr; mana?: Expr; stamina?: Expr };
  /** Numbers the player picks when using it (Fireball's radius). */
  choose: Choice[];
  onUse: Step[];
  /** XP earned per use, worked out from what happened. Without it each use earns use_xp. */
  xp?: Expr;
}

export interface SkillSpec {
  item: string;
  target: Target;
  costs: { ap?: Expr; mana?: Expr; stamina?: Expr };
  choose: Choice[];
  xp?: Expr;
  /** Listed on the Defend pop-up, to commit alongside Defend. */
  defence: boolean;
  /** Extra buttons. Empty: the skill itself is the one action. */
  actions: Action[];
  /** Permissions, each unlocked from a skill level. */
  grants: Array<{ minLevel: number; permission: string }>;
  /** Permissions taken away (Paralysis revokes entity.self.move). Revokes beat grants. */
  revokes: Array<{ minLevel: number; permission: string }>;
  onUse: Step[];
  hooks: Hook[];
}

export const SHEET_SECTIONS = ['basics', 'level', 'pools', 'bars', 'stats', 'skills', 'actions', 'xp', 'titles', 'items'];
const HEAL_POOLS = ['hp', 'mp', 'stamina'];
const TOP_KEYS = ['item', 'target', 'costs', 'choose', 'xp', 'defence', 'actions', 'grants', 'revokes', 'on_use', 'hooks'];
const ACTION_KEYS = ['target', 'costs', 'choose', 'xp', 'on_use'];
const HOOKS = ['luck', 'defend', 'initiative', 'memory', 'recall'];
const MOVE_MODS = ['move_limit', 'move_cost'];

/** Names skill maths can read while it runs, besides stats and settings. */
export const RUN_NAMES = ['success', 'challenge', 'damage', 'absorbed', 'fraction', 'attack', 'distance', 'staleness'];

/** A stat role's maths name on the target: `target.obscurity`. */
export const TARGET_ROLES = ['vitality', 'intelligence', 'agility', 'recovery', 'resistance', 'obscurity', 'awareness'];

export type ParseResult = { ok: true; spec: SkillSpec } | { ok: false; errors: string[] };

export const EMPTY_SPEC: SkillSpec = {
  item: '', target: { kind: 'one' }, costs: {}, choose: [], defence: false, actions: [], grants: [], revokes: [], onUse: [], hooks: [],
};

/**
 * Parse and check skill YAML. `knownNames` are the names maths may read
 * besides `level` and `creature.level`: typically `stat.<name>`, `stat.<role>`
 * and `setting.<key>`. Leave it out to skip the name check (reading YAML that
 * was already checked when it was saved).
 */
export function parseSkillYaml(src: string, knownNames?: string[]): ParseResult {
  const errors: string[] = [];
  const empty = (): SkillSpec => ({ ...EMPTY_SPEC, costs: {}, choose: [], actions: [], grants: [], revokes: [], onUse: [], hooks: [] });
  if (!src.trim()) return { ok: true, spec: empty() };

  let doc: unknown;
  try {
    doc = parseYaml(src);
  } catch (e) {
    return { ok: false, errors: [`YAML: ${(e as Error).message.split('\n')[0]}`] };
  }
  if (doc === null || doc === undefined) return { ok: true, spec: empty() };
  if (typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, errors: [`A skill is a set of keys: ${TOP_KEYS.join(', ')}.`] };
  const root = doc as Record<string, unknown>;

  for (const k of Object.keys(root)) {
    if (!TOP_KEYS.includes(k)) errors.push(`Unknown key "${k}". Use ${TOP_KEYS.join(', ')}.`);
  }

  const baseKnown = knownNames && new Set(['level', 'creature.level', ...RUN_NAMES, ...TARGET_ROLES.map(r => `target.${r}`), ...knownNames.map(n => n.toLowerCase())]);
  const word = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

  /** Parse one action's keys (the skill itself, or one entry under `actions:`). */
  const readAction = (obj: Record<string, unknown>, label: string): Action => {
    const at = (k: string) => (label ? `${label} ${k}` : k);
    const action: Action = { name: '', target: { kind: 'one' }, costs: {}, choose: [], onUse: [] };

    // choose comes first: its names can be read by everything else.
    const chosen: string[] = [];
    if (obj.choose !== undefined) {
      if (!isMap(obj.choose)) errors.push(`${at('choose')}: expected names, like "radius: { max: level }".`);
      else for (const name of Object.keys(obj.choose)) {
        if (!/^[a-z_][a-z0-9_]*$/.test(name)) { errors.push(`${at('choose')}: "${name}" isn't a plain name.`); continue; }
        chosen.push(name);
      }
    }
    const known = baseKnown && new Set([...baseKnown, ...chosen]);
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

    if (isMap(obj.choose)) {
      for (const name of chosen) {
        const body = obj.choose[name];
        const b = isMap(body) ? body : { max: body };
        const max = expr(`${at('choose')} ${name} max`, b.max ?? 'level');
        const min = expr(`${at('choose')} ${name} min`, b.min ?? 1);
        if (max && min) action.choose.push({ name, min, max });
      }
    }

    if (obj.target !== undefined) {
      const t = word(obj.target);
      const area = /^area\((.*)\)$/.exec(t);
      if (area) {
        const radius = expr(at('target area'), area[1]);
        if (radius) action.target = { kind: 'area', radius };
      } else if (t === 'one' || t === 'self' || t === 'none' || t === 'any') {
        action.target = { kind: t };
      } else {
        errors.push(`${at('target')}: "${String(obj.target)}" isn't one of one, self, none, any, area(radius).`);
      }
    }

    if (obj.costs !== undefined) {
      if (!isMap(obj.costs)) errors.push(`${at('costs')}: expected ap, mana and/or stamina.`);
      else for (const [k, v] of Object.entries(obj.costs)) {
        if (k !== 'ap' && k !== 'mana' && k !== 'stamina') { errors.push(`${at('costs')}: unknown cost "${k}". Use ap, mana or stamina.`); continue; }
        const e = expr(`${at('costs')}.${k}`, v);
        if (e) action.costs[k] = e;
      }
    }

    if (obj.xp !== undefined) action.xp = expr(at('xp'), obj.xp);

    const readSteps = (raw: unknown, where: string, nested: boolean): Step[] => {
      const out: Step[] = [];
      if (raw === undefined || raw === null) return out;
      if (!Array.isArray(raw)) { errors.push(`${where}: expected a list of steps.`); return out; }
      raw.forEach((item, i) => {
        const w = `${where} step ${i + 1}`;
        const [name, body] = typeof item === 'string' ? [item, {}] : Object.entries(item ?? {})[0] ?? ['', {}];
        const b = (isMap(body) ? body : {}) as Record<string, unknown>;
        if (name === 'attack') {
          const roll = dice(`${w} roll`, b.roll);
          const m = /^([^(]*?)\s*(?:\(([^)]*)\))?$/.exec(word(b.type)) ?? ['', '', ''];
          if (roll) out.push({ kind: 'attack', roll, type: (m[1] ?? '').trim(), sub: (m[2] ?? '').trim() });
        } else if (name === 'reveal') {
          const show = Array.isArray(b.show) ? b.show.map(word) : ['basics'];
          for (const sec of show) if (!SHEET_SECTIONS.includes(sec)) errors.push(`${w}: can't show "${sec}". Use ${SHEET_SECTIONS.join(', ')}.`);
          const onRefuse = Array.isArray(b.on_refuse) ? b.on_refuse.map(word) : [];
          for (const sec of onRefuse) if (!SHEET_SECTIONS.includes(sec)) errors.push(`${w}: can't show "${sec}" on refusal. Use ${SHEET_SECTIONS.join(', ')}.`);
          out.push({ kind: 'reveal', show, askTarget: b.ask_target === true, covert: b.covert === true, onRefuse });
        } else if (name === 'fate') {
          if (nested) { errors.push(`${w}: a fate can't sit inside on_fail.`); return; }
          const against = word(b.against) === 'sm' ? 'sm' : expr(`${w} against`, b.against ?? 'sm');
          if (against) out.push({ kind: 'fate', against, covert: b.covert === true, onFail: readSteps(b.on_fail, `${w} on_fail`, true) });
        } else if (name === 'message') {
          const minutes = expr(`${w} minutes`, b.minutes ?? 'level');
          if (minutes) out.push({ kind: 'message', minutes });
        } else if (name === 'link') {
          const max = expr(`${w} max`, b.max ?? 1);
          if (max) out.push({ kind: 'link', max });
        } else if (name === 'heal') {
          const roll = dice(`${w} roll`, b.roll);
          const pool = word(b.pool) || 'hp';
          if (!HEAL_POOLS.includes(pool)) errors.push(`${w}: pool must be hp, mp or stamina.`);
          else if (roll) out.push({ kind: 'heal', roll, pool: pool as 'hp' });
        } else if (name === 'effect') {
          const mods: Array<{ key: string; value: Expr }> = [];
          let hide: '' | 'skill' | 'obscurity' = '';
          let lasts: 'turn' | 'sm' = 'sm';
          for (const [k, v] of Object.entries(b)) {
            if (k === 'lasts') {
              const l = word(v);
              if (l === 'turn' || l === 'sm') lasts = l;
              else errors.push(`${w}: lasts must be turn or sm.`);
            } else if (k === 'hide') {
              const h = word(v);
              if (h === 'skill' || h === 'obscurity') hide = h;
              else errors.push(`${w}: hide must be skill or obscurity.`);
            } else if (TARGET_ROLES.includes(k) || MOVE_MODS.includes(k)) {
              const e = expr(`${w} ${k}`, v);
              if (e) mods.push({ key: k, value: e });
            } else errors.push(`${w}: unknown effect "${k}". Use a stat role, ${MOVE_MODS.join(', ')}, hide or lasts.`);
          }
          out.push({ kind: 'effect', mods, hide, lasts });
        } else if (name === 'ask_sm') {
          out.push({ kind: 'ask_sm' });
        } else {
          errors.push(`${w}: unknown step "${String(name)}". Use attack, fate, reveal, message, link, heal, effect or ask_sm.`);
        }
      });
      return out;
    };
    action.onUse = readSteps(obj.on_use, at('on_use'), false);
    return action;
  };

  const spec = empty();
  const top = readAction(root, '');
  Object.assign(spec, { target: top.target, costs: top.costs, choose: top.choose, onUse: top.onUse, xp: top.xp });

  if (root.item !== undefined) {
    if (typeof root.item !== 'string') errors.push('item: expected a name like Fists.');
    else spec.item = root.item.trim();
  }
  if (root.defence !== undefined) {
    if (typeof root.defence !== 'boolean') errors.push('defence: expected true or false.');
    else spec.defence = root.defence;
  }

  if (root.actions !== undefined) {
    if (!isMap(root.actions)) errors.push('actions: expected names, each with its own on_use.');
    else {
      for (const [name, body] of Object.entries(root.actions)) {
        if (!isMap(body)) { errors.push(`actions: "${name}" needs keys like on_use.`); continue; }
        for (const k of Object.keys(body)) if (!ACTION_KEYS.includes(k)) errors.push(`actions ${name}: unknown key "${k}". Use ${ACTION_KEYS.join(', ')}.`);
        spec.actions.push({ ...readAction(body, `actions ${name}`), name });
      }
      if (spec.actions.length && spec.onUse.length) errors.push('A skill with actions keeps its on_use inside each action.');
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

  const hooks = root.hooks ?? [];
  if (!Array.isArray(hooks)) errors.push('hooks: expected a list.');
  else hooks.forEach(raw => {
    const [name, body] = typeof raw === 'string' ? [raw, undefined] : Object.entries(raw ?? {})[0] ?? ['', undefined];
    if (HOOKS.includes(name)) spec.hooks.push({ kind: name as 'luck' });
    else if (name === 'resist' || name === 'immune') {
      const element = word(body);
      if (!element) errors.push(`hooks: ${name} needs an element, like "${name}: heat".`);
      else spec.hooks.push({ kind: name, element });
    } else errors.push(`hooks: unknown hook "${String(name)}". Use ${HOOKS.join(', ')}, resist or immune.`);
  });

  return errors.length ? { ok: false, errors } : { ok: true, spec };
}

/** The buttons a skill has: its actions, or itself. */
export function actionsOf(spec: SkillSpec): Action[] {
  if (spec.actions.length) return spec.actions;
  return [{ name: '', target: spec.target, costs: spec.costs, choose: spec.choose, onUse: spec.onUse, xp: spec.xp }];
}

/** Every step a skill can run, in every action, fate branches included. */
export function allSteps(spec: SkillSpec): Step[] {
  const out: Step[] = [];
  const walk = (steps: Step[]) => { for (const s of steps) { out.push(s); if (s.kind === 'fate') walk(s.onFail); } };
  for (const a of actionsOf(spec)) walk(a.onUse);
  return out;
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
  const attack = allSteps(spec).find(s => s.kind === 'attack');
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
