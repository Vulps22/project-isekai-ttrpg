import { SenderError } from 'spacetimedb/server';
import type { Identity } from 'spacetimedb';
import type { Ctx } from './schema';
import {
  DEFAULT_RULES,
  creatureLevel,
  levelForXp,
  poolGain,
  xpForLevel,
  type Rng,
  type RuleSettings,
} from './rules/rules';
import { cachedTitle, type TitleSpec } from './skills/titles';

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const DEFAULT_SETTINGS: Record<string, [number, string]> = {
  xp_base: [DEFAULT_RULES.xpBase, 'XP to go from level 1 to 2'],
  xp_growth: [DEFAULT_RULES.xpGrowth, 'Extra cost per level (0.11 = 11%)'],
  kill_share: [DEFAULT_RULES.killShare, "Share of the victim's level XP a kill pays"],
  punch_down_factor: [DEFAULT_RULES.punchDownFactor, 'Kill XP multiplier per level above the victim'],
  damage_floor: [DEFAULT_RULES.damageFloor, 'Smallest share of damage a landed hit does'],
  base_hp: [10, 'HP every new creature starts with'],
  base_mp: [10, 'MP every new creature starts with'],
  base_stamina: [10, 'Stamina every new creature starts with'],
  use_xp: [1, 'XP a skill earns per use outside an encounter'],
  ap_cost_per_level: [1, 'AP an action costs per level of the skill'],
  mana_cost_per_level: [1, 'MP a mana skill costs per level'],
  stamina_cost_per_level: [1, 'Stamina a stamina skill costs per level'],
  metres_per_square: [1.5, 'Metres per grid square on a new scene'],
  move_ap: [1, 'AP a move costs in an encounter'],
  move_stamina_per_metre: [1, 'Stamina each metre of movement costs in an encounter'],
  staleness_per_day: [1, 'How much staleness a knowledge entry gains each day it stays unopened'],
};

export function getSetting(ctx: Ctx, key: string): number {
  const row = ctx.db.setting.key.find(key);
  if (row) return row.value;
  return DEFAULT_SETTINGS[key]?.[0] ?? 0;
}

export function rules(ctx: Ctx): RuleSettings {
  return {
    xpBase: getSetting(ctx, 'xp_base'),
    xpGrowth: getSetting(ctx, 'xp_growth'),
    killShare: getSetting(ctx, 'kill_share'),
    punchDownFactor: getSetting(ctx, 'punch_down_factor'),
    damageFloor: getSetting(ctx, 'damage_floor'),
  };
}

export function rngOf(ctx: Ctx): Rng {
  return { int: (min, max) => ctx.random.integerInRange(min, max) };
}

// ---------------------------------------------------------------------------
// Who may do what
// ---------------------------------------------------------------------------

export function isSm(ctx: Ctx, who: Identity = ctx.sender): boolean {
  return ctx.db.player.identity.find(who)?.isSm ?? false;
}

export function requireSm(ctx: Ctx) {
  if (!isSm(ctx)) throw new SenderError('Only the System Master can do that.');
}

export function requirePlayer(ctx: Ctx) {
  const p = ctx.db.player.identity.find(ctx.sender);
  if (!p) throw new SenderError('Join the table first.');
  return p;
}

export function getCreature(ctx: Ctx, id: bigint) {
  const c = ctx.db.creature.id.find(id);
  if (!c) throw new SenderError(`No creature with id ${id}.`);
  return c;
}

export function canControl(ctx: Ctx, creatureId: bigint): boolean {
  if (isSm(ctx)) return true;
  const c = ctx.db.creature.id.find(creatureId);
  return !!c?.owner && c.owner.isEqual(ctx.sender);
}

export function requireControl(ctx: Ctx, creatureId: bigint) {
  if (!canControl(ctx, creatureId)) throw new SenderError("That isn't your creature.");
  return getCreature(ctx, creatureId);
}

/** Everyone who should hear about a creature: its owner, or every SM. */
export function controllersOf(ctx: Ctx, creatureId: bigint): Identity[] {
  const c = ctx.db.creature.id.find(creatureId);
  if (c?.owner) return [c.owner];
  return smIdentities(ctx);
}

export function smIdentities(ctx: Ctx): Identity[] {
  return [...ctx.db.player.iter()].filter(p => p.isSm).map(p => p.identity);
}

/** Who must answer a request about a creature: its owner, else the first SM. */
export function responderFor(ctx: Ctx, creatureId: bigint): Identity {
  const list = controllersOf(ctx, creatureId);
  if (list.length === 0) throw new SenderError('There is no System Master at the table.');
  return list[0];
}

// ---------------------------------------------------------------------------
// Notifications and the roll log
// ---------------------------------------------------------------------------

export function notify(ctx: Ctx, recipient: Identity, text: string, kind = 'info', requestId = 0n) {
  ctx.db.notification.insert({
    id: 0n,
    recipient,
    kind,
    text,
    requestId,
    read: false,
    createdAt: ctx.timestamp,
  });
}

export function notifyCreature(ctx: Ctx, creatureId: bigint, text: string, kind = 'info') {
  for (const who of controllersOf(ctx, creatureId)) notify(ctx, who, text, kind);
}

export function logRoll(
  ctx: Ctx,
  row: {
    creatureId: bigint;
    skillId?: bigint;
    kind: string;
    text: string;
    roll: number;
    ceiling: number;
    level: number;
    success: boolean;
    luckable?: boolean;
    opponentId?: bigint;
    description?: string;
    /** Failed because the SM put the creature at disadvantage. */
    locked?: boolean;
  }
) {
  const locked = row.locked ?? false;
  return ctx.db.rollLog.insert({
    id: 0n,
    at: ctx.timestamp,
    skillId: 0n,
    opponentId: 0n,
    ...row,
    description: (row.description ?? row.text) + (locked ? ' (at disadvantage)' : ''),
    locked,
    success: locked ? false : row.success,
    luckable: locked ? false : (row.luckable ?? false),
    pending: false,
  });
}

/**
 * The SM's standing disadvantage: if it's set, it's used up now and this roll
 * fails. Call it before writing any stale copy of the creature back.
 */
export function takeDisadvantage(ctx: Ctx, creatureId: bigint): boolean {
  const c = ctx.db.creature.id.find(creatureId);
  if (!c?.disadvantage) return false;
  ctx.db.creature.id.update({ ...c, disadvantage: false });
  return true;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

export function statByRole(ctx: Ctx, role: string) {
  return [...ctx.db.statDef.iter()].find(s => s.role === role);
}

export function skillByRole(ctx: Ctx, role: string) {
  return [...ctx.db.skillDef.iter()].find(s => s.role === role);
}

export function creatureStatRow(ctx: Ctx, creatureId: bigint, statId: bigint) {
  return [...ctx.db.creatureStat.byCreatureStat.filter([creatureId, statId])][0];
}

export function creatureSkillRow(ctx: Ctx, creatureId: bigint, skillId: bigint) {
  return [...ctx.db.creatureSkill.byCreatureSkill.filter([creatureId, skillId])][0];
}

/** A creature's level in a stat (1 if it has none recorded). */
export function statLevel(ctx: Ctx, creatureId: bigint, statId: bigint | undefined): number {
  if (statId === undefined) return 1;
  return creatureStatRow(ctx, creatureId, statId)?.level ?? 1;
}

/** A creature's level in the stat with this role, after any effects on it (Invisibility). */
export function statLevelByRole(ctx: Ctx, creatureId: bigint, role: string): number {
  const base = statLevel(ctx, creatureId, statByRole(ctx, role)?.id);
  const mult = effectMod(ctx, creatureId, role);
  return mult === 1 ? base : Math.max(1, Math.floor(base * mult));
}

/** The product of every effect's multiplier for this key on a creature (1 with none). */
export function effectMod(ctx: Ctx, creatureId: bigint, key: string): number {
  let mult = 1;
  for (const e of ctx.db.effect.byCreature.filter(creatureId)) {
    const v = (JSON.parse(e.mods || '{}') as Record<string, number>)[key];
    if (typeof v === 'number' && Number.isFinite(v)) mult *= v;
  }
  return mult;
}

/** End an effect and forget who spotted the creature under it. */
export function endEffect(ctx: Ctx, effectId: bigint, quiet = false) {
  const e = ctx.db.effect.id.find(effectId);
  if (!e) return;
  for (const s of [...ctx.db.sighting.byHider.filter(e.creatureId)]) if (s.effectId === effectId) ctx.db.sighting.id.delete(s.id);
  ctx.db.effect.id.delete(effectId);
  if (!quiet) notifyCreature(ctx, e.creatureId, `${e.name} ends.`);
}

/** A creature's level in a skill (0 if it doesn't have it). */
export function skillLevel(ctx: Ctx, creatureId: bigint, skillId: bigint | undefined): number {
  if (skillId === undefined) return 0;
  return creatureSkillRow(ctx, creatureId, skillId)?.level ?? 0;
}

export function skillLevelByRole(ctx: Ctx, creatureId: bigint, role: string): number {
  return skillLevel(ctx, creatureId, skillByRole(ctx, role)?.id);
}

export function linksOf(ctx: Ctx, skillId: bigint) {
  return [...ctx.db.skillStatLink.bySkill.filter(skillId)];
}

// ---------------------------------------------------------------------------
// XP and levels
// ---------------------------------------------------------------------------

const POOL_ROLES: Record<string, Array<'hp' | 'mp' | 'stamina'>> = {
  vitality: ['hp'],
  intelligence: ['mp'],
  agility: ['stamina'],
};

/** Set a stat's XP, handling level-ups (pool gains, notifications). */
export function setStatXp(ctx: Ctx, creatureId: bigint, statId: bigint, xp: number, quiet = false) {
  const s = rules(ctx);
  const def = ctx.db.statDef.id.find(statId);
  if (!def) return;
  const existing = creatureStatRow(ctx, creatureId, statId);
  const before = existing?.level ?? 1;
  const level = levelForXp(Math.max(0, xp), s);
  if (existing) ctx.db.creatureStat.id.update({ ...existing, xp: Math.max(0, xp), level });
  else ctx.db.creatureStat.insert({ id: 0n, creatureId, statId, xp: Math.max(0, xp), level });

  if (level > before) {
    const pools = POOL_ROLES[def.role] ?? [];
    if (pools.length) {
      const c = getCreature(ctx, creatureId);
      const gains: string[] = [];
      const next = { ...c };
      for (const pool of pools) {
        const gain = poolGain(rngOf(ctx), before, level);
        if (pool === 'hp') { next.maxHp += gain; next.hp += gain; }
        if (pool === 'mp') { next.maxMp += gain; next.mp += gain; }
        if (pool === 'stamina') { next.maxStamina += gain; next.stamina += gain; }
        gains.push(`max ${pool.toUpperCase()} +${gain}`);
      }
      ctx.db.creature.id.update(next);
      if (!quiet) notifyCreature(ctx, creatureId, `${def.name} reached level ${level} (${gains.join(', ')}).`, 'levelup');
    } else if (!quiet) {
      notifyCreature(ctx, creatureId, `${def.name} reached level ${level}.`, 'levelup');
    }
  } else if (level < before && !quiet) {
    notifyCreature(ctx, creatureId, `${def.name} dropped to level ${level}.`, 'levelup');
  }
  refreshCreatureLevel(ctx, creatureId, quiet);
}

export function addStatXp(ctx: Ctx, creatureId: bigint, statId: bigint, amount: number, quiet = false) {
  const existing = creatureStatRow(ctx, creatureId, statId);
  setStatXp(ctx, creatureId, statId, (existing?.xp ?? 0) + amount, quiet);
}

/** Set a skill's own XP pile. Does not flow into stats. */
export function setSkillXp(ctx: Ctx, creatureId: bigint, skillId: bigint, xp: number, quiet = false) {
  const def = ctx.db.skillDef.id.find(skillId);
  if (!def) return;
  const existing = creatureSkillRow(ctx, creatureId, skillId);
  const before = existing?.level ?? 0;
  const level = levelForXp(Math.max(0, xp), rules(ctx));
  if (existing) ctx.db.creatureSkill.id.update({ ...existing, xp: Math.max(0, xp), level });
  else ctx.db.creatureSkill.insert({ id: 0n, creatureId, skillId, xp: Math.max(0, xp), level });
  if (!quiet && existing && level !== before) {
    notifyCreature(ctx, creatureId, `${def.name} ${level > before ? 'reached' : 'dropped to'} level ${level}.`, 'levelup');
  }
}

/** Award XP to a skill: it lands on the skill and splits across its linked stats. */
export function addSkillXp(ctx: Ctx, creatureId: bigint, skillId: bigint, amount: number, quiet = false) {
  const existing = creatureSkillRow(ctx, creatureId, skillId);
  setSkillXp(ctx, creatureId, skillId, (existing?.xp ?? 0) + amount, quiet);
  const links = linksOf(ctx, skillId);
  if (links.length === 0) return;
  const total = links.reduce((a, l) => a + Math.max(0, l.weight), 0);
  for (const l of links) {
    const share = total > 0 ? (amount * Math.max(0, l.weight)) / total : amount / links.length;
    addStatXp(ctx, creatureId, l.statId, share, quiet);
  }
}

export function refreshCreatureLevel(ctx: Ctx, creatureId: bigint, quiet = false) {
  const c = ctx.db.creature.id.find(creatureId);
  if (!c) return;
  const xp = [...ctx.db.creatureStat.byCreature.filter(creatureId)].map(r => r.xp);
  const level = creatureLevel(xp, rules(ctx)) + titlesOf(ctx, creatureId).reduce((a, t) => a + t.spec.levels, 0);
  if (level !== c.level) {
    ctx.db.creature.id.update({ ...c, level });
    if (!quiet && level > c.level) notifyCreature(ctx, creatureId, `${c.name} is now level ${level}!`, 'levelup');
  }
}

/** XP a level reads as, used when the SM overwrites a level. */
export function xpAtLevel(ctx: Ctx, level: number) {
  return xpForLevel(Math.max(1, level), rules(ctx));
}

// ---------------------------------------------------------------------------
// Pools
// ---------------------------------------------------------------------------

export function apMax(ctx: Ctx, creatureId: bigint) {
  return statLevelByRole(ctx, creatureId, 'agility');
}

/** End-of-turn regeneration: every pool climbs by the Recovery level. */
export function regenerate(ctx: Ctx, creatureId: bigint) {
  const c = ctx.db.creature.id.find(creatureId);
  if (!c || !c.alive || c.hp <= 0) return;
  const r = statLevelByRole(ctx, creatureId, 'recovery');
  ctx.db.creature.id.update({
    ...c,
    hp: Math.min(c.maxHp, c.hp + r),
    mp: Math.min(c.maxMp, c.mp + r),
    stamina: Math.min(c.maxStamina, c.stamina + r),
    ap: Math.min(apMax(ctx, creatureId), c.ap + r),
  });
}

export function activeEncounterFor(ctx: Ctx, creatureId: bigint) {
  for (const p of [...ctx.db.participant.iter()]) {
    if (p.creatureId !== creatureId) continue;
    const e = ctx.db.encounter.id.find(p.encounterId);
    if (e?.active) return e;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The event queue
// ---------------------------------------------------------------------------

export function nextSeq(ctx: Ctx) {
  let max = 0n;
  for (const e of ctx.db.queuedEvent.iter()) if (e.seq > max) max = e.seq;
  return max + 1n;
}

/** Use XP waits in the queue. Repeat uses of a skill add to the one waiting event. */
export function queueUseXp(ctx: Ctx, creatureId: bigint, skillId: bigint, amount: number) {
  if (!(amount > 0)) return;
  const waiting = [...ctx.db.queuedEvent.iter()].find(
    e => e.kind === 'award_skill_xp' && e.text === 'use' && e.creatureId === creatureId && e.defId === skillId
  );
  if (waiting) {
    ctx.db.queuedEvent.id.update({ ...waiting, amount: waiting.amount + amount });
    return;
  }
  ctx.db.queuedEvent.insert({
    id: 0n,
    seq: nextSeq(ctx),
    kind: 'award_skill_xp',
    creatureId,
    otherId: 0n,
    defId: skillId,
    amount,
    text: 'use',
    encounterId: 0n,
    queuedAt: ctx.timestamp,
  });
}

// ---------------------------------------------------------------------------
// Titles
// ---------------------------------------------------------------------------

/** The defined titles a creature holds. A title with no definition gives nothing. */
export function titlesOf(ctx: Ctx, creatureId: bigint): Array<{ name: string; spec: TitleSpec }> {
  const c = ctx.db.creature.id.find(creatureId);
  if (!c || c.titles.length === 0) return [];
  const held = new Set(c.titles.map(t => t.trim().toLowerCase()));
  const out: Array<{ name: string; spec: TitleSpec }> = [];
  for (const d of ctx.db.titleDef.iter()) {
    if (held.has(d.name.trim().toLowerCase())) out.push({ name: d.name, spec: cachedTitle(d.yaml) });
  }
  return out;
}

/** Bring a creature's title skills and level in line with the titles it holds. */
export function syncTitles(ctx: Ctx, creatureId: bigint) {
  const want = new Map<bigint, number>();
  for (const t of titlesOf(ctx, creatureId)) {
    for (const s of t.spec.skills) {
      const def = [...ctx.db.skillDef.iter()].find(d => d.name.trim().toLowerCase() === s.name.trim().toLowerCase());
      if (def) want.set(def.id, Math.max(want.get(def.id) ?? 0, s.level));
    }
  }
  const given = [...ctx.db.titleSkill.byCreature.filter(creatureId)];
  for (const g of given) {
    if (want.has(g.skillId)) continue;
    const row = creatureSkillRow(ctx, creatureId, g.skillId);
    if (row) ctx.db.creatureSkill.id.delete(row.id);
    ctx.db.titleSkill.id.delete(g.id);
    notifyCreature(ctx, creatureId, `Skill lost: ${ctx.db.skillDef.id.find(g.skillId)?.name ?? 'unknown'}.`);
  }
  for (const [skillId, level] of want) {
    if (given.some(g => g.skillId === skillId) || creatureSkillRow(ctx, creatureId, skillId)) continue;
    setSkillXp(ctx, creatureId, skillId, xpAtLevel(ctx, level), true);
    ctx.db.titleSkill.insert({ id: 0n, creatureId, skillId });
    notifyCreature(ctx, creatureId, `New skill: ${ctx.db.skillDef.id.find(skillId)?.name ?? 'unknown'}!`, 'levelup');
  }
  refreshCreatureLevel(ctx, creatureId);
}
