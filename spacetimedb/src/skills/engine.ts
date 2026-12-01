/**
 * The Table API skills run against: reading a skill's YAML, the maths names it
 * may use, a creature's permissions, and which skills answer a hook.
 */
import type { Identity } from 'spacetimedb';
import { SenderError } from 'spacetimedb/server';
import type { Ctx } from '../schema';
import { DEFAULT_SETTINGS, getSetting, titlesOf } from '../helpers';
import { evalNode, type Vars } from './expr';
import { allowed } from './permissions';
import { cachedSpec, grantsAt, revokesAt, type Hook, type SkillSpec } from './spec';

type SkillDefRow = NonNullable<ReturnType<Ctx['db']['skillDef']['id']['find']>>;

/** A stat's maths name: `stat.strength`, `stat.quick_wits`. */
export function statKey(name: string) {
  return `stat.${name.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_')}`;
}

/** Every name skill maths may read in this game. */
export function knownNames(ctx: Ctx): string[] {
  const names: string[] = Object.keys(DEFAULT_SETTINGS).map(k => `setting.${k}`);
  for (const s of ctx.db.statDef.iter()) {
    names.push(statKey(s.name));
    if (s.role) names.push(`stat.${s.role}`);
  }
  return names;
}

/** A skill's behaviour. YAML is checked on save, so a bad one here is treated as empty. */
export function specOf(_ctx: Ctx, def: SkillDefRow): SkillSpec {
  return cachedSpec(def.yaml);
}

/** The names a creature's skill maths sees. */
export function varsFor(ctx: Ctx, creatureId: bigint, skillLevel: number): Vars {
  const stats = new Map<string, number>();
  const levels = new Map([...ctx.db.creatureStat.byCreature.filter(creatureId)].map(r => [r.statId, r.level]));
  for (const s of ctx.db.statDef.iter()) {
    const lv = levels.get(s.id) ?? 1;
    stats.set(statKey(s.name), lv);
    if (s.role) stats.set(`stat.${s.role}`, lv);
  }
  return name => {
    if (name === 'level') return skillLevel;
    if (name === 'creature.level') return ctx.db.creature.id.find(creatureId)?.level ?? 1;
    if (name.startsWith('setting.')) return getSetting(ctx, name.slice('setting.'.length));
    return stats.get(name);
  };
}

/** Evaluate maths, never throwing mid-turn: a name that's gone (a deleted stat) reads as 0. */
export function evalSafe(node: Parameters<typeof evalNode>[0], vars: Vars): number {
  try {
    const v = evalNode(node, name => vars(name) ?? 0);
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

/** The skills a creature has (level 1+), with their specs. */
export function skillsOf(ctx: Ctx, creatureId: bigint) {
  const out: Array<{ def: SkillDefRow; level: number; spec: SkillSpec }> = [];
  for (const row of ctx.db.creatureSkill.byCreature.filter(creatureId)) {
    if (row.level < 1) continue;
    const def = ctx.db.skillDef.id.find(row.skillId);
    if (def) out.push({ def, level: row.level, spec: specOf(ctx, def) });
  }
  return out;
}

/** What a creature's skills and titles grant and revoke. */
export function permissionsOf(ctx: Ctx, creatureId: bigint) {
  const grants: string[] = [];
  const revokes: string[] = [];
  for (const s of skillsOf(ctx, creatureId)) {
    grants.push(...grantsAt(s.spec, s.level));
    revokes.push(...revokesAt(s.spec, s.level));
  }
  for (const t of titlesOf(ctx, creatureId)) {
    grants.push(...t.spec.grants);
    revokes.push(...t.spec.revokes);
  }
  return { grants, revokes };
}

/** May this creature do or see this? */
export function creatureCan(ctx: Ctx, creatureId: bigint, permission: string): boolean {
  const p = permissionsOf(ctx, creatureId);
  return allowed(p.grants, p.revokes, permission);
}

/** May this person? The SM may do anything; a player may if any creature they control may. */
export function identityCan(ctx: Ctx, who: Identity, permission: string): boolean {
  if (ctx.db.player.identity.find(who)?.isSm) return true;
  for (const c of ctx.db.creature.iter()) {
    if (c.owner && c.owner.isEqual(who) && creatureCan(ctx, c.id, permission)) return true;
  }
  return false;
}

/** The creature's best skill answering a hook (highest level), if any. */
export function bestHook(ctx: Ctx, creatureId: bigint, kind: Hook['kind'], element = '') {
  let best: { def: SkillDefRow; level: number } | undefined;
  for (const s of skillsOf(ctx, creatureId)) {
    const match = s.spec.hooks.some(h => h.kind === kind && (!('element' in h) || h.element === element));
    if (match && (!best || s.level > best.level)) best = { def: s.def, level: s.level };
  }
  return best;
}

/** Every skill a creature has that answers a hook. */
export function hookSkills(ctx: Ctx, creatureId: bigint, kind: Hook['kind'], element = '') {
  return skillsOf(ctx, creatureId).filter(s =>
    s.spec.hooks.some(h => h.kind === kind && (!('element' in h) || h.element === element))
  );
}

/**
 * The System Master's powers are permissions too (admin.*), so a cheat skill
 * can hand one to a player. The SM always passes.
 */
export function requirePerm(ctx: Ctx, permission: string) {
  if (!identityCan(ctx, ctx.sender, permission)) throw new SenderError('Only the System Master can do that.');
}
