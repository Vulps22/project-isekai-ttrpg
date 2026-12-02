/**
 * The skill YAML, read in the browser with the very same parser the server
 * runs, so the admin editor can show mistakes as you type and the sheet can
 * show what a skill does.
 */
import { actionsOf, allSteps, cachedSpec, parseSkillYaml, EMPTY_SPEC, type Action, type SkillSpec } from '../../spacetimedb/src/skills/spec';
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

/** What a skill (or one of its actions) is, at a glance, for buttons and badges. */
export function skillInfo(def: SkillDef | undefined, actionName = '') {
  const spec = specFor(def);
  const acts = actionsOf(spec);
  const act = acts.find(a => a.name === actionName) ?? acts[0];
  const walk = (steps: Action['onUse']): Action['onUse'] => steps.flatMap(st => (st.kind === 'fate' ? [st, ...walk(st.onFail)] : [st]));
  const steps = walk(act.onUse);
  const attack = steps.find(s => s.kind === 'attack');
  const reveal = steps.find(s => s.kind === 'reveal');
  const fate = steps.find(s => s.kind === 'fate');
  const all = allSteps(spec);
  return {
    spec,
    act,
    /** The skill's buttons, by action name ('' for a skill with one). */
    actions: acts.filter(a => a.onUse.length > 0).map(a => a.name),
    item: spec.item,
    passive: acts.every(a => a.onUse.length === 0),
    defence: spec.defence,
    attack: !!attack,
    element: attack?.kind === 'attack' ? (attack.sub ? `${attack.type} (${attack.sub})` : attack.type) : '',
    reveal: !!reveal,
    asksTarget: reveal?.kind === 'reveal' && reveal.askTarget,
    covert: (reveal?.kind === 'reveal' && reveal.covert) || (fate?.kind === 'fate' && fate.covert),
    fate: !!fate,
    fateSm: fate?.kind === 'fate' && fate.against === 'sm',
    heal: steps.some(s => s.kind === 'heal'),
    message: steps.some(s => s.kind === 'message'),
    link: steps.some(s => s.kind === 'link'),
    effect: steps.some(s => s.kind === 'effect'),
    hides: steps.some(s => s.kind === 'effect' && !!s.hide),
    asksSm: steps.some(s => s.kind === 'ask_sm'),
    area: act.target.kind === 'area',
    /** Must the user pick someone before pressing it? */
    needsTarget: act.target.kind === 'one' && steps.some(s => s.kind !== 'ask_sm' && s.kind !== 'heal'),
    /** Can it go at someone else at all? */
    targeted: act.target.kind === 'one' || act.target.kind === 'any' || act.target.kind === 'area',
    mana: all.length > 0 && acts.some(a => a.costs.mana !== undefined),
    stamina: acts.some(a => a.costs.stamina !== undefined),
    hooks: spec.hooks.map(h => ('element' in h ? `${h.kind} ${h.element}` : h.kind)),
    luck: spec.hooks.some(h => h.kind === 'luck'),
  };
}

/** A creature's costs for a skill (or action) at a level, worked out like the server does. */
export function costsFor(
  spec: { costs: SkillSpec['costs'] },
  level: number,
  statLevels: Map<string, number>,
  setting: (key: string) => number,
  inEncounter: boolean,
  chosen: Record<string, number> = {}
) {
  const vars = (name: string) => {
    if (name in chosen) return chosen[name];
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

/** Evaluate a YAML number for the screen (a choice's limits), or a fallback. */
export function evalFor(e: Parameters<typeof evalNode>[0], level: number, statLevels: Map<string, number>, fallback = 0) {
  try { return evalNode(e, n => (n === 'level' ? level : statLevels.get(n) ?? 0)); } catch { return fallback; }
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
  if (job === 'appraisal') return i.reveal && !!i.asksTarget && !i.fate;
  if (job === 'scrutinise') return i.reveal && !!i.asksTarget && i.fate;
  if (job === 'insight') return i.reveal && !!i.covert;
  if (job === 'resistance') return i.spec.hooks.some(h => h.kind === 'resist');
  if (job === 'immunity') return i.spec.hooks.some(h => h.kind === 'immune');
  return false;
}
