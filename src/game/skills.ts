/**
 * The skill YAML, read in the browser with the very same parser the server
 * runs, so the admin editor can show mistakes as you type and the sheet can
 * show what a skill does.
 */
import { cachedSpec, parseSkillYaml, EMPTY_SPEC, type SkillSpec } from '../../spacetimedb/src/skills/spec';
import { evalNode } from '../../spacetimedb/src/skills/expr';
import { allowed, sheetPerm, slug } from '../../spacetimedb/src/skills/permissions';
import type { SkillDef, StatDef } from '@/module_bindings/types';

export { parseSkillYaml, allowed, sheetPerm, slug, type SkillSpec };
export { parseTitleYaml } from '../../spacetimedb/src/skills/titles';

/** The settings every skill's maths may read (`setting.<key>`). Mirrors DEFAULT_SETTINGS on the server. */
export function knownNames(stats: readonly StatDef[], settingKeys: Iterable<string>): string[] {
  const names = [...settingKeys].map(k => `setting.${k}`);
  for (const s of stats) {
    names.push(statKey(s.name));
    if (s.role) names.push(`stat.${s.role}`);
  }
  return [...new Set(names)];
}

export function statKey(name: string) {
  return `stat.${name.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_')}`;
}

export function specFor(def: SkillDef | undefined): SkillSpec {
  // The server checked names on save; here we only need the shape.
  return def ? cachedSpec(def.yaml) : EMPTY_SPEC;
}

/** What a skill is, at a glance, for buttons and badges. */
export function skillInfo(def: SkillDef | undefined) {
  const spec = specFor(def);
  const attack = spec.onUse.find(s => s.kind === 'attack');
  const reveal = spec.onUse.find(s => s.kind === 'reveal');
  return {
    spec,
    item: spec.item,
    passive: spec.onUse.length === 0,
    attack: !!attack,
    element: attack?.kind === 'attack' ? attack.type : '',
    reveal: !!reveal,
    covert: reveal?.kind === 'reveal' && reveal.covert,
    heal: spec.onUse.some(s => s.kind === 'heal'),
    message: spec.onUse.some(s => s.kind === 'message'),
    area: spec.target.kind === 'area',
    /** Must the user pick someone before pressing it? */
    needsTarget: spec.target.kind === 'one' && spec.onUse.some(s => s.kind !== 'ask_sm' && s.kind !== 'heal'),
    /** Can it go at someone else at all? */
    targeted: spec.target.kind === 'one' || spec.target.kind === 'any' || spec.target.kind === 'area',
    mana: spec.costs.mana !== undefined,
    stamina: spec.costs.stamina !== undefined,
    hooks: spec.hooks.map(h => ('element' in h ? `${h.kind} ${h.element}` : h.kind)),
    luck: spec.hooks.some(h => h.kind === 'luck'),
  };
}

/** A creature's costs for a skill at a level, worked out like the server does. */
export function costsFor(
  spec: SkillSpec,
  level: number,
  statLevels: Map<string, number>,
  setting: (key: string) => number,
  inEncounter: boolean
) {
  const vars = (name: string) => {
    if (name === 'level') return level;
    if (name.startsWith('setting.')) return setting(name.slice('setting.'.length));
    return statLevels.get(name) ?? 0;
  };
  const cost = (e: SkillSpec['costs']['ap']) => {
    if (!e) return 0;
    try { return Math.max(0, Math.round(evalNode(e, vars))); } catch { return 0; }
  };
  return {
    ap: inEncounter ? (spec.costs.ap ? cost(spec.costs.ap) : level * setting('ap_cost_per_level')) : 0,
    mp: cost(spec.costs.mana),
    stamina: cost(spec.costs.stamina),
  };
}

/**
 * Does a skill do the job a rule talks about? Rules text and buttons name
 * jobs (luck, reaction, appraisal, insight…); skills declare them in YAML.
 */
export function skillDoes(def: SkillDef | undefined, job: string): boolean {
  const i = skillInfo(def);
  if (job === 'luck') return i.luck;
  if (job === 'reaction') return i.spec.hooks.some(h => h.kind === 'defend');
  if (job === 'initiative') return i.spec.hooks.some(h => h.kind === 'initiative');
  if (job === 'appraisal') return i.reveal && !i.covert;
  if (job === 'insight') return i.reveal && !!i.covert;
  if (job === 'resistance') return i.spec.hooks.some(h => h.kind === 'resist');
  if (job === 'immunity') return i.spec.hooks.some(h => h.kind === 'immune');
  return false;
}
