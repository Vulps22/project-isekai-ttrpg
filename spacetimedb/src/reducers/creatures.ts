import { SenderError, t } from 'spacetimedb/server';
import type { Identity } from 'spacetimedb';
import spacetimedb, { type Ctx } from '../schema';
import {
  apMax,
  getCreature,
  isSm,
  getSetting,
  refreshCreatureLevel,
  requireControl,
  requirePlayer,
  rngOf,
  setSkillXp,
  setStatXp,
  xpAtLevel,
} from '../helpers';
import { creatureCan, requirePerm } from '../skills/engine';
import { randomParts } from '../rules/rules';

interface CreatureInfo {
  name: string;
  species: string;
  age: string;
  className: string;
  tokenUrl: string;
}

/** Insert a creature with every stat at level 1 and the starter skills. */
export function newCreature(ctx: Ctx, info: CreatureInfo, owner: Identity | undefined) {
  if (!info.name.trim()) throw new SenderError('Creatures need a name.');
  const hp = getSetting(ctx, 'base_hp');
  const mp = getSetting(ctx, 'base_mp');
  const stamina = getSetting(ctx, 'base_stamina');
  const c = ctx.db.creature.insert({
    id: 0n,
    name: info.name.trim(),
    species: info.species.trim(),
    age: info.age.trim(),
    className: info.className.trim(),
    titles: [],
    owner,
    tokenUrl: info.tokenUrl.trim(),
    level: 1,
    hp,
    maxHp: hp,
    mp,
    maxMp: mp,
    stamina,
    maxStamina: stamina,
    ap: 1,
    onMap: false,
    mapX: 0,
    mapY: 0,
    alive: true,
    zeroHpTurns: 0,
    reviveTried: false,
    luckBonus: 0,
    disadvantage: false,
    moved: 0,
  });
  for (const stat of [...ctx.db.statDef.iter()]) {
    ctx.db.creatureStat.insert({ id: 0n, creatureId: c.id, statId: stat.id, xp: 0, level: 1 });
  }
  for (const skill of [...ctx.db.skillDef.iter()]) {
    if (skill.starter) ctx.db.creatureSkill.insert({ id: 0n, creatureId: c.id, skillId: skill.id, xp: 0, level: 1 });
  }
  return c;
}

/** A player makes their own character. */
export const createCharacter = spacetimedb.reducer(
  { name: t.string(), species: t.string(), age: t.string(), className: t.string(), tokenUrl: t.string() },
  (ctx, info) => {
    requirePlayer(ctx);
    newCreature(ctx, info, ctx.sender);
  }
);

/**
 * "Level 5 goblin": the SM asks for a creature by level and species and gets a
 * generated stat line. Stat XP adds up to the level, and each skill sits a
 * little under it.
 */
export function generate(ctx: Ctx, name: string, species: string, level: number, skillIds: bigint[]) {
  const c = newCreature(ctx, { name: name || species, species, age: '', className: '', tokenUrl: '' }, undefined);
  const rng = rngOf(ctx);
  const total = xpAtLevel(ctx, level);
  const stats = [...ctx.db.statDef.iter()];
  const parts = randomParts(rng, total, stats.length);
  stats.forEach((s, i) => setStatXp(ctx, c.id, s.id, parts[i], true));

  const skills = new Set<bigint>([...ctx.db.skillDef.iter()].filter(s => s.starter).map(s => s.id));
  for (const id of skillIds) if (ctx.db.skillDef.id.find(id)) skills.add(id);
  // A skill's XP all flows into stats, so a one-skill creature's skill sits at its
  // overall level. Give each skill most of the level's XP so it rolls like one.
  for (const id of skills) setSkillXp(ctx, c.id, id, total * (rng.int(60, 100) / 100), true);

  refreshCreatureLevel(ctx, c.id, true);
  const fresh = getCreature(ctx, c.id);
  ctx.db.creature.id.update({
    ...fresh,
    hp: fresh.maxHp,
    mp: fresh.maxMp,
    stamina: fresh.maxStamina,
    ap: apMax(ctx, c.id),
  });
  return c.id;
}

export const generateCreature = spacetimedb.reducer(
  { name: t.string(), species: t.string(), level: t.u32(), skillIds: t.array(t.u64()) },
  (ctx, { name, species, level, skillIds }) => {
    requirePerm(ctx, 'admin.creatures.spawn');
    if (level < 1) throw new SenderError('Level must be at least 1.');
    generate(ctx, name.trim(), species.trim() || 'Creature', level, skillIds);
  }
);

export const updateCreatureInfo = spacetimedb.reducer(
  {
    creatureId: t.u64(),
    name: t.string(),
    species: t.string(),
    age: t.string(),
    className: t.string(),
    tokenUrl: t.string(),
  },
  (ctx, { creatureId, ...info }) => {
    const c = requireControl(ctx, creatureId);
    ctx.db.creature.id.update({
      ...c,
      name: info.name.trim() || c.name,
      species: info.species.trim(),
      age: info.age.trim(),
      className: info.className.trim(),
      tokenUrl: info.tokenUrl.trim(),
    });
  }
);

/** SM hands a creature to a player, or takes it back (owner = none). */
export const assignCreature = spacetimedb.reducer(
  { creatureId: t.u64(), owner: t.option(t.identity()) },
  (ctx, { creatureId, owner }) => {
    requirePerm(ctx, 'admin.creatures.edit');
    const c = getCreature(ctx, creatureId);
    if (owner && !ctx.db.player.identity.find(owner)) throw new SenderError('No such player.');
    ctx.db.creature.id.update({ ...c, owner });
  }
);

/** SM overwrites pools directly (admin page). */
export const setPools = spacetimedb.reducer(
  {
    creatureId: t.u64(),
    hp: t.f64(),
    maxHp: t.f64(),
    mp: t.f64(),
    maxMp: t.f64(),
    stamina: t.f64(),
    maxStamina: t.f64(),
    ap: t.f64(),
    alive: t.bool(),
  },
  (ctx, { creatureId, ...pools }) => {
    requirePerm(ctx, 'admin.creatures.edit');
    const c = getCreature(ctx, creatureId);
    ctx.db.creature.id.update({ ...c, ...pools, zeroHpTurns: pools.hp > 0 ? 0 : c.zeroHpTurns });
  }
);

export const deleteCreature = spacetimedb.reducer({ creatureId: t.u64() }, (ctx, { creatureId }) => {
  requirePerm(ctx, 'admin.creatures.spawn');
  for (const r of [...ctx.db.creatureStat.byCreature.filter(creatureId)]) ctx.db.creatureStat.id.delete(r.id);
  for (const r of [...ctx.db.creatureSkill.byCreature.filter(creatureId)]) ctx.db.creatureSkill.id.delete(r.id);
  for (const r of [...ctx.db.titleSkill.byCreature.filter(creatureId)]) ctx.db.titleSkill.id.delete(r.id);
  for (const p of [...ctx.db.participant.iter()]) if (p.creatureId === creatureId) ctx.db.participant.id.delete(p.id);
  ctx.db.creature.id.delete(creatureId);
});

// --- Map tokens ---------------------------------------------------------------

export const placeToken = spacetimedb.reducer(
  { creatureId: t.u64(), x: t.f64(), y: t.f64() },
  (ctx, { creatureId, x, y }) => {
    const c = requireControl(ctx, creatureId);
    // Players may move their own token, but only the SM drops new ones on the map.
    if (!c.onMap) requirePerm(ctx, 'admin.map.tokens');
    if (!isSm(ctx) && !creatureCan(ctx, creatureId, 'entity.self.move')) throw new SenderError(`${c.name} can't move.`);
    ctx.db.creature.id.update({ ...c, onMap: true, mapX: x, mapY: y });
  }
);

export const removeToken = spacetimedb.reducer({ creatureId: t.u64() }, (ctx, { creatureId }) => {
  requirePerm(ctx, 'admin.map.tokens');
  const c = getCreature(ctx, creatureId);
  ctx.db.creature.id.update({ ...c, onMap: false });
});
