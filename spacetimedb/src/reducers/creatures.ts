import { SenderError, t } from 'spacetimedb/server';
import type { Identity } from 'spacetimedb';
import spacetimedb, { type Ctx } from '../schema';
import {
  activeEncounterFor,
  apMax,
  effectMod,
  endEffect,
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
import { creatureCan, requirePerm, specOf } from '../skills/engine';
import { actionsOf } from '../skills/spec';
import { awardXp } from './actions';
import { getScene, sceneIdOf, sceneMetres, tokenOn } from './scenes';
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
  for (const e of [...ctx.db.effect.byCreature.filter(creatureId)]) endEffect(ctx, e.id, true);
  for (const r of [...ctx.db.sighting.byViewer.filter(creatureId)]) ctx.db.sighting.id.delete(r.id);
  for (const r of [...ctx.db.knowledgeSeen.byCreature.filter(creatureId)]) ctx.db.knowledgeSeen.id.delete(r.id);
  for (const r of [...ctx.db.skillRun.iter()]) if (r.creatureId === creatureId || r.targetId === creatureId) ctx.db.skillRun.id.delete(r.id);
  for (const p of [...ctx.db.participant.iter()]) if (p.creatureId === creatureId) ctx.db.participant.id.delete(p.id);
  for (const r of [...ctx.db.sceneToken.byCreature.filter(creatureId)]) ctx.db.sceneToken.id.delete(r.id);
  ctx.db.movePlan.creatureId.delete(creatureId);
  ctx.db.creature.id.delete(creatureId);
});

// --- Map tokens ---------------------------------------------------------------

/** Drop a creature's token on a scene, or move the one already there. Players move only on the scene they're in. */
export const placeToken = spacetimedb.reducer(
  { sceneId: t.u64(), creatureId: t.u64(), x: t.f64(), y: t.f64() },
  (ctx, { sceneId, creatureId, x, y }) => {
    const c = requireControl(ctx, creatureId);
    const scene = getScene(ctx, sceneId);
    const tok = tokenOn(ctx, sceneId, creatureId);
    // Only the SM drops new tokens.
    if (!tok) {
      requirePerm(ctx, 'admin.map.tokens');
      ctx.db.sceneToken.insert({ id: 0n, sceneId, creatureId, x, y });
      return;
    }
    if (!isSm(ctx)) {
      if (sceneIdOf(ctx, ctx.sender) !== sceneId) throw new SenderError(`You're not in ${scene.name}.`);
      if (!creatureCan(ctx, creatureId, 'entity.self.move')) throw new SenderError(`${c.name} can't move.`);
    }
    if (activeEncounterFor(ctx, creatureId)) payForMove(ctx, creatureId, sceneMetres(scene, tok.x, tok.y, x, y));
    ctx.db.sceneToken.id.update({ ...tok, x, y });
    ctx.db.movePlan.creatureId.delete(creatureId);
  }
);

/** Check a mover may move this token on this scene, and return the token. */
function movableToken(ctx: Ctx, sceneId: bigint, creatureId: bigint) {
  const c = requireControl(ctx, creatureId);
  const scene = getScene(ctx, sceneId);
  const tok = tokenOn(ctx, sceneId, creatureId);
  if (!tok) throw new SenderError(`${c.name} isn't on ${scene.name}.`);
  if (!isSm(ctx)) {
    if (sceneIdOf(ctx, ctx.sender) !== sceneId) throw new SenderError(`You're not in ${scene.name}.`);
    if (!creatureCan(ctx, creatureId, 'entity.self.move')) throw new SenderError(`${c.name} can't move.`);
  }
  return { c, scene, tok };
}

function readPath(path: number[]) {
  if (path.length % 2 !== 0 || path.some(n => !Number.isFinite(n))) throw new SenderError('That path makes no sense.');
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < path.length; i += 2) out.push({ x: path[i], y: path[i + 1] });
  return out;
}

/** Plan a move without paying for it: waypoints the token would walk. An empty path cancels. */
export const planMove = spacetimedb.reducer(
  { sceneId: t.u64(), creatureId: t.u64(), path: t.array(t.f64()) },
  (ctx, { sceneId, creatureId, path }) => {
    movableToken(ctx, sceneId, creatureId);
    readPath(path);
    ctx.db.movePlan.creatureId.delete(creatureId);
    if (path.length > 0) ctx.db.movePlan.insert({ creatureId, sceneId, path });
  }
);

/** Walk the waypoints: one move's AP, Stamina for the whole distance, and the token ends at the last point. */
export const moveAlong = spacetimedb.reducer(
  { sceneId: t.u64(), creatureId: t.u64(), path: t.array(t.f64()) },
  (ctx, { sceneId, creatureId, path }) => {
    const { scene, tok } = movableToken(ctx, sceneId, creatureId);
    const points = readPath(path);
    if (points.length === 0) return;
    let metres = 0;
    let at = { x: tok.x, y: tok.y };
    for (const p of points) {
      metres += sceneMetres(scene, at.x, at.y, p.x, p.y);
      at = p;
    }
    if (activeEncounterFor(ctx, creatureId)) payForMove(ctx, creatureId, metres);
    ctx.db.sceneToken.id.update({ ...tok, x: at.x, y: at.y });
    ctx.db.movePlan.creatureId.delete(creatureId);
  }
);

/**
 * A move in an encounter: AP for the move, Stamina for each metre, and no
 * further this turn than the Stamina limit. Effects (Running) scale the limit
 * and the cost, and pay their skill's XP for the distance.
 */
function payForMove(ctx: Ctx, creatureId: bigint, metres: number) {
  if (metres <= 0) return;
  const c = getCreature(ctx, creatureId);
  const limit = c.maxStamina * effectMod(ctx, creatureId, 'move_limit');
  if (c.moved + metres > limit + 1e-9) {
    throw new SenderError(`${c.name} can move ${round2(Math.max(0, limit - c.moved))} m more this turn.`);
  }
  const ap = getSetting(ctx, 'move_ap');
  const stamina = metres * getSetting(ctx, 'move_stamina_per_metre') * effectMod(ctx, creatureId, 'move_cost');
  if (c.ap < ap) throw new SenderError(`Moving needs ${ap} AP and ${c.name} has ${c.ap}.`);
  if (stamina > 0 && !isSm(ctx) && !creatureCan(ctx, creatureId, 'entity.pools.stamina')) throw new SenderError(`${c.name} has no Stamina to spend.`);
  if (c.stamina < stamina) throw new SenderError(`That move needs ${round2(stamina)} Stamina and ${c.name} has ${round2(c.stamina)}.`);
  ctx.db.creature.id.update({ ...c, ap: c.ap - ap, stamina: c.stamina - stamina, moved: c.moved + metres });
  for (const e of ctx.db.effect.byCreature.filter(creatureId)) {
    const mods = JSON.parse(e.mods || '{}') as Record<string, number>;
    if (!('move_limit' in mods) && !('move_cost' in mods)) continue;
    const def = ctx.db.skillDef.id.find(e.skillId);
    const act = def ? actionsOf(specOf(ctx, def)).find(a => a.onUse.some(st => st.kind === 'effect')) : undefined;
    awardXp(ctx, creatureId, e.skillId, act, { distance: metres });
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export const removeToken = spacetimedb.reducer({ sceneId: t.u64(), creatureId: t.u64() }, (ctx, { sceneId, creatureId }) => {
  requirePerm(ctx, 'admin.map.tokens');
  const tok = tokenOn(ctx, sceneId, creatureId);
  if (tok) ctx.db.sceneToken.id.delete(tok.id);
});

/** The SM ends an effect (Invisibility, Sneak). */
export const endCreatureEffect = spacetimedb.reducer({ effectId: t.u64() }, (ctx, { effectId }) => {
  requirePerm(ctx, 'admin.creatures.edit');
  endEffect(ctx, effectId);
});
