import { SenderError, t } from 'spacetimedb/server';
import type { Identity } from 'spacetimedb';
import spacetimedb, { type Ctx } from '../schema';
import {
  activeEncounterFor,
  canControl,
  creatureSkillRow,
  getCreature,
  getSetting,
  isSm,
  logRoll,
  takeDisadvantage,
  notify,
  notifyCreature,
  queueUseXp,
  responderFor,
  rules,
  rngOf,
  skillLevel,
  smIdentities,
  statLevel,
  statByRole,
  statLevelByRole,
  requireControl,
} from '../helpers';
import { fate, luck, resist, rollDice, zeroHpTurns } from '../rules/rules';
import { bestHook, creatureCan, evalSafe, hookSkills, identityCan, specOf, varsFor, requirePerm } from '../skills/engine';
import type { parseDice } from '../skills/expr';
import type { SkillSpec } from '../skills/spec';

type Creature = NonNullable<ReturnType<Ctx['db']['creature']['id']['find']>>;
type SkillDef = NonNullable<ReturnType<Ctx['db']['skillDef']['id']['find']>>;

// ---------------------------------------------------------------------------
// Fate rolls and Luck
// ---------------------------------------------------------------------------

/** Apply (and use up) any subtraction the creature earned from an enemy's missed Luck. */
function takeLuckBonus(ctx: Ctx, creatureId: bigint, roll: number) {
  const c = getCreature(ctx, creatureId);
  if (c.luckBonus <= 0) return { roll, note: '' };
  ctx.db.creature.id.update({ ...c, luckBonus: 0 });
  return { roll: Math.max(1, roll - c.luckBonus), note: ` (−${c.luckBonus} from an enemy's missed Luck)` };
}

/**
 * A Fate roll: the VTT rolls 1..target level and succeeds at or under the
 * creature's level in the chosen skill (or stat).
 */
export const fateRoll = spacetimedb.reducer(
  { creatureId: t.u64(), skillId: t.u64(), statId: t.u64(), targetLevel: t.u32(), opponentId: t.u64(), note: t.string() },
  (ctx, { creatureId, skillId, statId, targetLevel, opponentId, note }) => {
    requireControl(ctx, creatureId);
    // Players set the challenge only by naming an opponent; otherwise the SM sets it.
    const setsChallenges = identityCan(ctx, ctx.sender, 'admin.fate');
    if (!setsChallenges && opponentId === 0n) throw new SenderError('Ask the System Master to set the challenge.');
    const level = opponentId !== 0n && !setsChallenges ? getCreature(ctx, opponentId).level : targetLevel;
    doFateRoll(ctx, creatureId, skillId, statId, level, opponentId, note);
  }
);

/** What a Fate roll is on, and the creature's level in it. */
function fateSubject(ctx: Ctx, creatureId: bigint, skillId: bigint, statId: bigint) {
  const c = getCreature(ctx, creatureId);
  if (skillId !== 0n) {
    const def = ctx.db.skillDef.id.find(skillId);
    if (!def) throw new SenderError('No such skill.');
    const level = skillLevel(ctx, creatureId, skillId);
    if (level < 1) throw new SenderError(`${c.name} doesn't have ${def.name}.`);
    return { c, level, what: def.name };
  }
  const def = ctx.db.statDef.id.find(statId);
  if (!def) throw new SenderError('Pick a skill or a stat to roll.');
  return { c, level: statLevel(ctx, creatureId, statId), what: def.name };
}

function doFateRoll(
  ctx: Ctx,
  creatureId: bigint,
  skillId: bigint,
  statId: bigint,
  targetLevel: number,
  opponentId: bigint,
  note: string,
  /** A pending roll_log row to fill in instead of adding a new one. */
  pendingRollId = 0n
) {
  const { c, level, what } = fateSubject(ctx, creatureId, skillId, statId);
  const f = fate(rngOf(ctx), level, Math.max(1, targetLevel));
  const bonus = takeLuckBonus(ctx, creatureId, f.roll);
  const locked = takeDisadvantage(ctx, creatureId);
  const success = !locked && bonus.roll <= level;
  const row = logRoll(ctx, {
    creatureId,
    skillId,
    kind: 'fate',
    locked,
    description: `${c.name} rolls ${what}${note ? `: ${note}` : ''}${bonus.note}`,
    text: `${c.name} rolled ${what} ${level} vs ${f.ceiling}: ${bonus.roll}${bonus.note}${note ? ` (${note})` : ''}`,
    roll: bonus.roll,
    ceiling: f.ceiling,
    level,
    success,
    luckable: !success,
    opponentId,
  });
  // Move the result onto the row that's been spinning, keeping its place in the log.
  const pending = pendingRollId !== 0n ? ctx.db.rollLog.id.find(pendingRollId) : undefined;
  if (pending) {
    ctx.db.rollLog.id.delete(row.id);
    ctx.db.rollLog.id.update({ ...row, id: pending.id, at: pending.at, pending: false });
  }
  if (skillId !== 0n) recordUse(ctx, creatureId, skillId);
}

/** A player's flat Fate roll: the SM gets a pop-up to set the challenge, then it rolls. */
export const askFate = spacetimedb.reducer(
  { creatureId: t.u64(), skillId: t.u64(), statId: t.u64(), note: t.string() },
  (ctx, { creatureId, skillId, statId, note }) => {
    requireControl(ctx, creatureId);
    const { c, what } = fateSubject(ctx, creatureId, skillId, statId);
    const sm = smIdentities(ctx)[0];
    if (!sm) throw new SenderError('There is no System Master to set the challenge.');
    // The roll goes on the table now, so everyone's clip starts spinning while the SM decides.
    const pendingRow = ctx.db.rollLog.insert({
      id: 0n,
      at: ctx.timestamp,
      creatureId,
      skillId,
      kind: 'fate',
      text: `${c.name} rolls ${what}: waiting on the challenge`,
      description: `${c.name} rolls ${what}${note.trim() ? `: ${note.trim()}` : ''}`,
      roll: 0,
      ceiling: 0,
      level: 0,
      success: false,
      luckable: false,
      locked: false,
      opponentId: 0n,
      pending: true,
    });
    const req = ctx.db.request.insert({
      id: 0n,
      kind: 'fate',
      status: 'pending',
      requester: ctx.sender,
      responder: sm,
      actorId: creatureId,
      targetId: 0n,
      skillId,
      statId,
      note: note.trim(),
      rollId: pendingRow.id,
      text: `${c.name} wants to roll ${what}${note.trim() ? `: ${note.trim()}` : ''}.`,
      result: '',
      createdAt: ctx.timestamp,
    });
    notify(ctx, sm, `${req.text} Set the challenge.`, 'request', req.id);
  }
);

/**
 * Luck on a failed Fate roll: 1..2×Luck, works at or under Luck. A hit comes off
 * the failed result; a miss hands the margin to the opponent as a subtraction
 * (or to the SM as a consequence). Returns whether the roll was saved.
 */
function applyLuck(ctx: Ctx, rollId: bigint): boolean {
  const r = ctx.db.rollLog.id.find(rollId);
  if (!r) throw new SenderError('No such roll.');
  const c = getCreature(ctx, r.creatureId);
  if (r.locked) throw new SenderError('The System Master has locked this roll.');
  if (r.success) throw new SenderError('Luck can only be used on a failed roll.');
  const best = bestHook(ctx, r.creatureId, 'luck');
  if (!best) throw new SenderError(`${c.name} has no Luck skill.`);
  const luckSkill = best.def;
  const luckLevel = best.level;

  const res = luck(rngOf(ctx), luckLevel, { roll: r.roll, ceiling: r.ceiling, level: r.level, success: false });
  recordUse(ctx, r.creatureId, luckSkill.id);

  if (!res.luckSuccess) {
    ctx.db.rollLog.id.update({ ...r, luckable: false });
    logRoll(ctx, {
      creatureId: r.creatureId,
      skillId: luckSkill.id,
      kind: 'luck',
      description: `${c.name} uses Luck to save a failed roll, and misses by ${res.penalty}`,
      text: `${c.name}'s Luck ${luckLevel} rolled ${res.luckRoll} of ${luckLevel * 2}: missed by ${res.penalty}`,
      roll: res.luckRoll,
      ceiling: luckLevel * 2,
      level: luckLevel,
      success: false,
    });
    const opp = r.opponentId !== 0n ? ctx.db.creature.id.find(r.opponentId) : undefined;
    if (opp) {
      ctx.db.creature.id.update({ ...opp, luckBonus: opp.luckBonus + res.penalty });
      notifyCreature(ctx, opp.id, `${c.name}'s Luck missed: ${opp.name} takes ${res.penalty} off their next result.`);
    } else {
      for (const sm of smIdentities(ctx)) {
        notify(ctx, sm, `${c.name}'s Luck missed by ${res.penalty}. Decide what goes wrong.`, 'request');
      }
    }
    return false;
  }

  ctx.db.rollLog.id.update({ ...r, roll: Math.max(0, res.newRoll), success: res.rescued, luckable: !res.rescued });
  logRoll(ctx, {
    creatureId: r.creatureId,
    skillId: luckSkill.id,
    kind: 'luck',
    description: `${c.name} uses Luck: the ${r.roll} becomes ${res.newRoll}, ${res.rescued ? 'success' : 'still a fail'}`,
    text: `${c.name}'s Luck rolled ${res.luckRoll}: the ${r.roll} becomes ${res.newRoll}, ${res.rescued ? 'success' : 'still a fail'}`,
    roll: res.luckRoll,
    ceiling: luckLevel * 2,
    level: luckLevel,
    success: res.rescued,
  });
  return res.rescued;
}

/** Use Luck on a failed Fate roll from the Fate log. No cooldown. */
export const useLuck = spacetimedb.reducer({ rollId: t.u64() }, (ctx, { rollId }) => {
  const r = ctx.db.rollLog.id.find(rollId);
  if (!r) throw new SenderError('No such roll.');
  requireControl(ctx, r.creatureId);
  if (r.locked) throw new SenderError('The System Master has locked this roll.');
  if (!r.luckable || r.success) throw new SenderError('Luck can only be used on a failed roll.');
  applyLuck(ctx, rollId);
});

/** SM disadvantage: the creature's next roll, whatever it is, fails and Luck can't save it. */
export const setDisadvantage = spacetimedb.reducer({ creatureId: t.u64(), on: t.bool() }, (ctx, { creatureId, on }) => {
  requirePerm(ctx, 'admin.fate');
  const c = getCreature(ctx, creatureId);
  ctx.db.creature.id.update({ ...c, disadvantage: on });
});

// ---------------------------------------------------------------------------
// Using a skill
// ---------------------------------------------------------------------------

/** Log a skill press: counts towards the kill XP split in an encounter, or queues use XP outside one. */
export function recordUse(ctx: Ctx, creatureId: bigint, skillId: bigint) {
  const enc = activeEncounterFor(ctx, creatureId);
  if (enc) {
    ctx.db.actionLog.insert({ id: 0n, encounterId: enc.id, creatureId, skillId, at: ctx.timestamp });
  } else {
    const xp = getSetting(ctx, 'use_xp');
    if (xp > 0 && creatureSkillRow(ctx, creatureId, skillId)) queueUseXp(ctx, creatureId, skillId, xp);
  }
}

/**
 * Pay a skill's costs. AP only counts in an encounter and defaults to
 * level × ap_cost_per_level; MP and Stamina are whatever the YAML says.
 */
function payCosts(ctx: Ctx, creatureId: bigint, def: SkillDef, spec: SkillSpec, level: number) {
  const c = getCreature(ctx, creatureId);
  const vars = varsFor(ctx, creatureId, level);
  const cost = (e: SkillSpec['costs']['ap']) => (e ? Math.max(0, Math.round(evalSafe(e, vars))) : 0);
  const next = { ...c };
  if (activeEncounterFor(ctx, creatureId)) {
    const ap = spec.costs.ap ? cost(spec.costs.ap) : level * getSetting(ctx, 'ap_cost_per_level');
    if (c.ap < ap) throw new SenderError(`${def.name} needs ${ap} AP and ${c.name} has ${c.ap}.`);
    next.ap -= ap;
  }
  const mp = cost(spec.costs.mana);
  if (c.mp < mp) throw new SenderError(`${def.name} needs ${mp} MP and ${c.name} has ${c.mp}.`);
  next.mp -= mp;
  const st = cost(spec.costs.stamina);
  if (c.stamina < st) throw new SenderError(`${def.name} needs ${st} Stamina and ${c.name} has ${c.stamina}.`);
  next.stamina -= st;
  ctx.db.creature.id.update(next);
}

/** Who a skill lands on, from its `target:` and the creature the user picked. */
function targetsFor(ctx: Ctx, user: Creature, spec: SkillSpec, level: number, picked: Creature | undefined): Creature[] {
  const t = spec.target;
  if (t.kind === 'none') return [];
  if (t.kind === 'self') return [user];
  if (t.kind === 'any') return picked ? [picked] : [];
  if (t.kind === 'one') {
    const needs = spec.onUse.some(s => s.kind !== 'ask_sm' && s.kind !== 'heal');
    if (!picked && needs) throw new SenderError('Pick a target first.');
    return picked ? [picked] : [];
  }
  // An area, in grid squares, around the target (or around the user, sparing them).
  const centre = picked ?? user;
  const radius = Math.max(0, evalSafe(t.radius, varsFor(ctx, user.id, level)));
  if (!centre.onMap) return picked ? [picked] : [];
  const grid = ctx.db.mapState.id.find(0)?.gridSize ?? 50;
  const hit: Creature[] = [];
  for (const c of ctx.db.creature.iter()) {
    if (!c.onMap || !c.alive) continue;
    if (!picked && c.id === user.id) continue;
    const squares = Math.hypot(c.mapX - centre.mapX, c.mapY - centre.mapY) / grid;
    if (squares <= radius + 1e-9) hit.push(c);
  }
  if (picked && !hit.some(c => c.id === picked.id)) hit.unshift(picked);
  return hit;
}

/**
 * The main action button: runs the skill's `on_use` steps against its
 * targets. A skill with no steps is passive (it grants, revokes or answers
 * hooks) and has nothing to press.
 */
export const useSkill = spacetimedb.reducer(
  { creatureId: t.u64(), skillId: t.u64(), targetId: t.u64(), note: t.string() },
  (ctx, { creatureId, skillId, targetId, note }) => {
    const c = requireControl(ctx, creatureId);
    if (!c.alive || c.hp <= 0) throw new SenderError(`${c.name} can't act at zero HP. Try Luck.`);
    if (!isSm(ctx) && !creatureCan(ctx, creatureId, 'entity.self.act')) throw new SenderError(`${c.name} can't act right now.`);
    const def = ctx.db.skillDef.id.find(skillId);
    if (!def) throw new SenderError('No such skill.');
    const level = skillLevel(ctx, creatureId, skillId);
    if (level < 1) throw new SenderError(`${c.name} doesn't have ${def.name}.`);
    const spec = specOf(ctx, def);
    if (spec.onUse.length === 0) throw new SenderError(`${def.name} is passive: there's nothing to use.`);
    const picked = targetId !== 0n ? getCreature(ctx, targetId) : undefined;
    const targets = targetsFor(ctx, c, spec, level, picked);

    // Reveals on yourself make no sense: you already know you.
    if (spec.onUse.some(s => s.kind === 'reveal') && targets.some(x => x.id === creatureId)) {
      throw new SenderError(`${c.name} already knows ${c.name}.`);
    }

    payCosts(ctx, creatureId, def, spec, level);
    recordUse(ctx, creatureId, skillId);

    for (const step of spec.onUse) {
      if (step.kind === 'attack') {
        for (const target of targets) {
          const req = ctx.db.request.insert({
            id: 0n,
            kind: 'attack',
            status: 'pending',
            requester: ctx.sender,
            responder: responderFor(ctx, target.id),
            actorId: creatureId,
            targetId: target.id,
            skillId,
            text: `${c.name} attacks ${target.name} with ${def.name} (level ${level}).`,
            result: '',
            createdAt: ctx.timestamp,
            statId: 0n,
            note: '',
            rollId: 0n,
          });
          notify(ctx, req.responder, `${req.text} Defend or take it?`, 'request', req.id);
        }
      } else if (step.kind === 'reveal') {
        for (const target of targets) {
          if (step.askTarget) requestAppraisal(ctx, creatureId, target.id, skillId);
          else resolveAppraisal(ctx, creatureId, target.id, skillId, step.show, [], step.covert, ctx.sender);
        }
      } else if (step.kind === 'heal') {
        const vars = varsFor(ctx, creatureId, level);
        for (const target of targets.length ? targets : [c]) {
          const amount = Math.max(0, rollSpecDice(ctx, step.roll, vars));
          const now = getCreature(ctx, target.id);
          const max = step.pool === 'hp' ? now.maxHp : step.pool === 'mp' ? now.maxMp : now.maxStamina;
          ctx.db.creature.id.update({ ...now, [step.pool]: Math.min(max, now[step.pool] + amount) });
          const msg = `${c.name}'s ${def.name} restores ${amount} ${step.pool.toUpperCase()} to ${now.name}.`;
          notifyCreature(ctx, creatureId, msg);
          if (target.id !== creatureId) notifyCreature(ctx, target.id, msg);
        }
      } else if (step.kind === 'message') {
        const minutes = Math.max(1, evalSafe(step.minutes, varsFor(ctx, creatureId, level)));
        for (const target of targets) openChannel(ctx, c, target, def.name, minutes);
      } else if (step.kind === 'ask_sm') {
        askSm(ctx, c, def.name, skillId, targets, note);
      }
    }
  }
);

/** The SM gets a pop-up to accept, decline or roll Fate. The SM's own actions just happen. */
function askSm(ctx: Ctx, c: Creature, skillName: string, skillId: bigint, targets: Creature[], note: string) {
  const on = targets.filter(x => x.id !== c.id).map(x => x.name).join(', ');
  const what = `${c.name} uses ${skillName}${on ? ` on ${on}` : ''}${note ? `: ${note}` : ''}`;
  for (const target of targets) if (target.id !== c.id) notifyCreature(ctx, target.id, `${what}.`);
  if (isSm(ctx)) return;
  const sm = smIdentities(ctx)[0];
  if (!sm) return;
  const req = ctx.db.request.insert({
    id: 0n,
    kind: 'action',
    status: 'pending',
    requester: ctx.sender,
    responder: sm,
    actorId: c.id,
    targetId: targets[0]?.id ?? 0n,
    skillId,
    text: `${what}.`,
    result: '',
    createdAt: ctx.timestamp,
    statId: 0n,
    note: '',
    rollId: 0n,
  });
  notify(ctx, sm, req.text, 'request', req.id);
}

/** Roll a YAML dice expression for a creature. */
function rollSpecDice(ctx: Ctx, d: ReturnType<typeof parseDice>, vars: ReturnType<typeof varsFor>) {
  const count = evalSafe(d.count, vars);
  const sides = evalSafe(d.sides, vars);
  return rollDice(rngOf(ctx), count, sides) + Math.round(evalSafe(d.bonus, vars));
}

// ---------------------------------------------------------------------------
// Messaging (Telepathy and the like)
// ---------------------------------------------------------------------------

function openChannel(ctx: Ctx, from: Creature, to: Creature, via: string, minutes: number) {
  const until = ctx.timestamp.microsSinceUnixEpoch + BigInt(Math.round(minutes * 60_000_000));
  ctx.db.channel.insert({
    id: 0n,
    aId: from.id,
    bId: to.id,
    via,
    openedAt: ctx.timestamp,
    expiresAtMicros: until,
  });
  notifyCreature(ctx, to.id, `${from.name} reaches into ${to.name}'s mind (${via}, ${Math.round(minutes)} min).`);
  notifyCreature(ctx, from.id, `${via} links ${from.name} with ${to.name} for ${Math.round(minutes)} min.`);
}

/** Say something down an open channel. */
export const sendMessage = spacetimedb.reducer(
  { channelId: t.u64(), fromId: t.u64(), text: t.string() },
  (ctx, { channelId, fromId, text }) => {
    const from = requireControl(ctx, fromId);
    const ch = ctx.db.channel.id.find(channelId);
    if (!ch || (ch.aId !== fromId && ch.bId !== fromId)) throw new SenderError(`${from.name} isn't in that conversation.`);
    if (ctx.timestamp.microsSinceUnixEpoch > ch.expiresAtMicros) throw new SenderError('That link has faded.');
    if (!isSm(ctx) && !creatureCan(ctx, fromId, 'entity.self.speak')) throw new SenderError(`${from.name} can't speak right now.`);
    const body = text.trim();
    if (!body) return;
    ctx.db.chatMessage.insert({ id: 0n, channelId, fromId, text: body.slice(0, 2000), at: ctx.timestamp });
    const other = ch.aId === fromId ? ch.bId : ch.aId;
    notifyCreature(ctx, other, `${from.name}: ${body.slice(0, 120)}`, 'message');
  }
);

// ---------------------------------------------------------------------------
// Attacks
// ---------------------------------------------------------------------------

/** A skill's attack step, if it has one. */
function attackStep(ctx: Ctx, skillId: bigint) {
  const def = ctx.db.skillDef.id.find(skillId);
  const step = def ? specOf(ctx, def).onUse.find(s => s.kind === 'attack') : undefined;
  return step?.kind === 'attack' ? step : undefined;
}

export function takeDamage(ctx: Ctx, creatureId: bigint, damage: number) {
  const d = getCreature(ctx, creatureId);
  const hp = d.hp - damage;
  if (hp <= 0 && d.hp > 0) {
    const turns = zeroHpTurns(d.level);
    ctx.db.creature.id.update({ ...d, hp: 0, zeroHpTurns: turns, reviveTried: false });
    notifyCreature(ctx, d.id, `${d.name} is at zero HP. ${turns} turn${turns === 1 ? '' : 's'} to Luck back, or die.`);
  } else {
    ctx.db.creature.id.update({ ...d, hp: Math.max(0, hp) });
  }
}

const dmg = (n: number) => String(Math.round(n * 100) / 100);

interface AttackRef {
  actorId: bigint;
  targetId: bigint;
  skillId: bigint;
}

/**
 * A failed defender Fate in an attack: if the defender has Luck and the roll
 * wasn't locked, ask whether to use it. Returns true when the attack waits.
 */
function offerLuck(ctx: Ctx, req: AttackRef, rollId: bigint, stage: string, what: string): boolean {
  const roll = ctx.db.rollLog.id.find(rollId);
  if (!roll || roll.locked || roll.success) return false;
  if (!bestHook(ctx, req.targetId, 'luck')) return false;
  const a = getCreature(ctx, req.actorId);
  const d = getCreature(ctx, req.targetId);
  const def = ctx.db.skillDef.id.find(req.skillId);
  const r = ctx.db.request.insert({
    id: 0n,
    kind: 'luck',
    status: 'pending',
    requester: ctx.sender,
    responder: responderFor(ctx, d.id),
    actorId: a.id,
    targetId: d.id,
    skillId: req.skillId,
    text: `${d.name}'s ${what} failed against ${a.name}'s ${def?.name ?? 'attack'} (${roll.roll} vs ${roll.level}). Use Luck?`,
    result: '',
    createdAt: ctx.timestamp,
    statId: 0n,
    note: stage,
    rollId,
  });
  notify(ctx, r.responder, r.text, 'request', r.id);
  return true;
}

/** Step 1: Defence. Reaction (the best defend skill) Fated against the attack, costing its level in AP. */
function defendStep(ctx: Ctx, req: AttackRef): string {
  const a = getCreature(ctx, req.actorId);
  const d = getCreature(ctx, req.targetId);
  const def = ctx.db.skillDef.id.find(req.skillId);
  if (!def) throw new SenderError('That skill no longer exists.');
  const attackLevel = skillLevel(ctx, a.id, def.id);
  const best = bestHook(ctx, d.id, 'defend');
  if (!best) throw new SenderError(`${d.name} has no skill to defend with.`);
  if (activeEncounterFor(ctx, d.id)) {
    const ap = best.level * getSetting(ctx, 'ap_cost_per_level');
    if (d.ap < ap) throw new SenderError(`${d.name} needs ${ap} AP to defend and has ${d.ap}.`);
    ctx.db.creature.id.update({ ...d, ap: d.ap - ap });
  }
  recordUse(ctx, d.id, best.def.id);
  const f = fate(rngOf(ctx), best.level, attackLevel);
  const bonus = takeLuckBonus(ctx, d.id, f.roll);
  const locked = takeDisadvantage(ctx, d.id);
  const success = !locked && bonus.roll <= best.level;
  const row = logRoll(ctx, {
    creatureId: d.id,
    skillId: best.def.id,
    kind: 'defend',
    locked,
    description: `${d.name} defends against ${a.name}'s ${def.name}${bonus.note}`,
    text: `${d.name} defends with ${best.def.name} ${best.level} vs ${attackLevel}: ${bonus.roll}${bonus.note}`,
    roll: bonus.roll,
    ceiling: f.ceiling,
    level: best.level,
    success,
    // Luck on this roll is offered by pop-up, so the attack can wait for it.
    luckable: false,
    opponentId: a.id,
  });
  if (success) {
    notifyCreature(ctx, a.id, `${d.name} defended. ${def.name} misses.`);
    return 'defended';
  }
  if (offerLuck(ctx, req, row.id, 'defend', 'defence')) return 'defence failed';
  return afterDefence(ctx, req, 0);
}

/** Steps 2 to 4, starting from immunity number `from`. */
function afterDefence(ctx: Ctx, req: AttackRef, from: number): string {
  const a = getCreature(ctx, req.actorId);
  const d = getCreature(ctx, req.targetId);
  const def = ctx.db.skillDef.id.find(req.skillId);
  if (!def) throw new SenderError('That skill no longer exists.');
  const attackLevel = skillLevel(ctx, a.id, def.id);
  const rng = rngOf(ctx);
  const step = attackStep(ctx, def.id);
  const element = step?.type ?? '';

  // 2. Immunity: each one Fated against the attack. A success negates it.
  const immunities = element ? hookSkills(ctx, d.id, 'immune', element) : [];
  for (let i = from; i < immunities.length; i++) {
    const { def: s, level: lv } = immunities[i];
    const f = fate(rng, lv, attackLevel);
    recordUse(ctx, d.id, s.id);
    const row = logRoll(ctx, {
      creatureId: d.id,
      skillId: s.id,
      kind: 'immunity',
      description: `${d.name}'s ${s.name} against ${a.name}'s ${def.name}`,
      text: `${d.name}'s ${s.name} ${lv} vs ${attackLevel}: ${f.roll}`,
      roll: f.roll,
      ceiling: f.ceiling,
      level: lv,
      success: f.success,
      opponentId: a.id,
    });
    if (f.success) {
      notifyCreature(ctx, a.id, `${d.name} is immune. ${def.name} does nothing.`);
      notifyCreature(ctx, d.id, `${d.name}'s ${s.name} negates ${a.name}'s ${def.name}.`);
      return 'immune';
    }
    if (offerLuck(ctx, req, row.id, `immune:${i}`, s.name)) return 'immunity failed';
  }

  // 3. Damage: the attack's dice.
  const raw = step ? Math.max(0, rollSpecDice(ctx, step.roll, varsFor(ctx, a.id, attackLevel))) : rollDice(rng, 1, attackLevel);

  // 4. Resistance: base Resistance, then each matching named resistance, each on what's left.
  const layers: Array<{ name: string; skillId: bigint; level: number }> = [
    { name: statByRole(ctx, 'resistance')?.name ?? 'Resistance', skillId: 0n, level: statLevelByRole(ctx, d.id, 'resistance') },
  ];
  for (const r of element ? hookSkills(ctx, d.id, 'resist', element) : []) {
    layers.push({ name: r.def.name, skillId: r.def.id, level: r.level });
  }
  let damage = raw;
  const parts: string[] = [];
  for (const layer of layers) {
    if (layer.skillId !== 0n) recordUse(ctx, d.id, layer.skillId);
    const minus = getCreature(ctx, a.id).luckBonus;
    if (minus > 0) ctx.db.creature.id.update({ ...getCreature(ctx, a.id), luckBonus: 0 });
    const res = resist(rng, damage, layer.level, rules(ctx), minus);
    const note = minus > 0 ? ` (−${minus} from an enemy's missed Luck)` : '';
    logRoll(ctx, {
      creatureId: a.id,
      skillId: def.id,
      kind: 'resist',
      description: `${a.name}'s ${def.name} against ${d.name}'s ${layer.name}${note}`,
      text: `${a.name}'s ${def.name} vs ${d.name}'s ${layer.name} ${res.resistance}: ${res.roll}, ${Math.round(res.fraction * 100)}% through${note}`,
      roll: res.roll,
      ceiling: res.resistance,
      level: res.resistance,
      success: true,
      opponentId: d.id,
    });
    parts.push(`${layer.name} ${Math.round(res.fraction * 100)}%`);
    damage = res.damage;
  }
  takeDamage(ctx, d.id, damage);
  const msg = `${a.name}'s ${def.name} hits ${d.name} for ${dmg(damage)} (${raw} rolled; ${parts.join(', ')} through).`;
  notifyCreature(ctx, a.id, msg);
  notifyCreature(ctx, d.id, msg);
  return 'hit';
}

/** The answer to a Luck pop-up during an attack. */
function resolveLuckRequest(ctx: Ctx, req: AttackRef & { rollId: bigint; note: string }, useIt: boolean): string {
  const saved = useIt ? applyLuck(ctx, req.rollId) : false;
  const a = getCreature(ctx, req.actorId);
  const d = getCreature(ctx, req.targetId);
  const name = ctx.db.skillDef.id.find(req.skillId)?.name ?? 'attack';
  if (req.note === 'defend') {
    if (saved) {
      notifyCreature(ctx, a.id, `${d.name} defended. ${name} misses.`);
      return 'defended';
    }
    return afterDefence(ctx, req, 0);
  }
  const i = Number(req.note.split(':')[1] ?? 0);
  if (saved) {
    notifyCreature(ctx, a.id, `${d.name} is immune. ${name} does nothing.`);
    return 'immune';
  }
  return afterDefence(ctx, req, i + 1);
}

// ---------------------------------------------------------------------------
// Appraisal and Insight
// ---------------------------------------------------------------------------

/** What a reveal skill can show: its YAML's `show`. The target may share all, some or none of it. */
function revealSections(ctx: Ctx, skillId: bigint): string[] {
  const def = ctx.db.skillDef.id.find(skillId);
  const step = def ? specOf(ctx, def).onUse.find(s => s.kind === 'reveal') : undefined;
  return step?.kind === 'reveal' ? step.show : ['basics', 'stats'];
}

function requestAppraisal(ctx: Ctx, viewerId: bigint, targetId: bigint, skillId: bigint) {
  const v = getCreature(ctx, viewerId);
  const tgt = getCreature(ctx, targetId);
  const req = ctx.db.request.insert({
    id: 0n,
    kind: 'appraisal',
    status: 'pending',
    requester: ctx.sender,
    responder: responderFor(ctx, targetId),
    actorId: viewerId,
    targetId,
    skillId,
    text: `${v.name} would like to appraise ${tgt.name}.`,
    result: '',
    createdAt: ctx.timestamp,
    statId: 0n,
    note: '',
    rollId: 0n,
  });
  notify(ctx, req.responder, req.text, 'request', req.id);
}

function snapshotOf(ctx: Ctx, targetId: bigint, sections: Set<string>, fineGrained: boolean) {
  const c = getCreature(ctx, targetId);
  const round = (xp: number) => (fineGrained ? Math.round(xp * 1000) / 1000 : Math.round(xp));
  const snap: Record<string, unknown> = {};
  if (sections.has('basics')) {
    snap.basics = { name: c.name, species: c.species, age: c.age, className: c.className, titles: c.titles, level: c.level };
  }
  if (sections.has('pools')) {
    snap.pools = { hp: c.hp, maxHp: c.maxHp, mp: c.mp, maxMp: c.maxMp, stamina: c.stamina, maxStamina: c.maxStamina };
  }
  if (sections.has('stats')) {
    snap.stats = [...ctx.db.creatureStat.byCreature.filter(targetId)].map(r => ({
      name: ctx.db.statDef.id.find(r.statId)?.name ?? '?',
      level: r.level,
      ...(sections.has('xp') ? { xp: round(r.xp) } : {}),
    }));
  }
  if (sections.has('skills')) {
    snap.skills = [...ctx.db.creatureSkill.byCreature.filter(targetId)].map(r => ({
      name: ctx.db.skillDef.id.find(r.skillId)?.name ?? '?',
      level: r.level,
      ...(sections.has('xp') ? { xp: round(r.xp) } : {}),
    }));
  }
  return JSON.stringify(snap);
}

/**
 * Fate the viewer's Appraisal or Insight against the target's Obscurity.
 * Revealed is what the target chose to share; Perceived is what Obscurity
 * failed to hide.
 */
function resolveAppraisal(
  ctx: Ctx,
  viewerId: bigint,
  targetId: bigint,
  skillId: bigint,
  allowed: string[],
  shared: string[],
  covert: boolean,
  /** Who pressed the button: sees the result if the viewer creature has no owner (the SM's creatures). */
  requester: Identity
) {
  const v = getCreature(ctx, viewerId);
  const tgt = getCreature(ctx, targetId);
  const def = ctx.db.skillDef.id.find(skillId)!;
  const level = skillLevel(ctx, viewerId, skillId);
  const obscurity = statLevelByRole(ctx, targetId, 'obscurity');
  const rng = rngOf(ctx);
  const f = fate(rng, level, obscurity);
  const locked = takeDisadvantage(ctx, viewerId);
  if (locked) f.success = false;
  // Into the Fate log (and its clip). Insight rows are only shown to the viewer's side.
  logRoll(ctx, {
    creatureId: viewerId,
    skillId,
    kind: covert ? 'insight' : 'appraisal',
    locked,
    description: `${v.name} ${covert ? 'reads' : 'appraises'} ${tgt.name}, against their Obscurity`,
    text: `${v.name}'s ${def.name} ${level} vs ${tgt.name}'s Obscurity ${obscurity}: ${f.roll}`,
    roll: f.roll,
    ceiling: f.ceiling,
    level,
    success: f.success,
    opponentId: targetId,
  });
  const revealed = allowed.filter(s => shared.includes(s));
  const perceived = f.success ? allowed.filter(s => !shared.includes(s)) : [];
  const fineGrained = allowed.includes('xp') && f.success && creatureCan(ctx, viewerId, 'entity.xp.fractions');
  const viewer = v.owner ?? requester;

  ctx.db.appraisal.insert({
    id: 0n,
    viewer,
    viewerCreatureId: viewerId,
    targetId,
    skillName: def.name,
    roll: f.roll,
    ceiling: f.ceiling,
    success: f.success,
    revealed,
    perceived,
    fineGrained,
    snapshot: snapshotOf(ctx, targetId, new Set([...revealed, ...perceived]), fineGrained),
    createdAt: ctx.timestamp,
  });
  notify(
    ctx,
    viewer,
    `${def.name} on ${tgt.name}: ${f.success ? 'you see through' : "Obscurity holds"} (${f.roll} vs your ${level}).`
  );

  // Insight is covert, unless the target is more observant than the user is hidden.
  if (covert) {
    const awareness = statLevelByRole(ctx, targetId, 'awareness');
    const myObscurity = statLevelByRole(ctx, viewerId, 'obscurity');
    if (fate(rng, awareness, myObscurity).success) {
      notifyCreature(ctx, targetId, `You feel ${v.name} using Insight on ${tgt.name}.`);
    }
  }
}

// ---------------------------------------------------------------------------
// Answering requests
// ---------------------------------------------------------------------------

/**
 * Answer a pop-up. Appraisal: yes, no or choose (with sections). Action:
 * accept, decline or fate (with a target level). Attack: defend or take.
 */
export const respondRequest = spacetimedb.reducer(
  { requestId: t.u64(), response: t.string(), sections: t.array(t.string()), targetLevel: t.u32() },
  (ctx, { requestId, response, sections, targetLevel }) => {
    const req = ctx.db.request.id.find(requestId);
    if (!req) throw new SenderError('No such request.');
    if (req.status !== 'pending') throw new SenderError('That has already been answered.');
    const mine =
      req.responder.isEqual(ctx.sender) ||
      (isSm(ctx) && isSm(ctx, req.responder)) ||
      (req.kind !== 'action' && req.kind !== 'fate' && canControl(ctx, req.targetId));
    if (!mine) throw new SenderError("That request isn't yours to answer.");

    let result = response;
    if (req.kind === 'fate') {
      if (response === 'roll') {
        doFateRoll(ctx, req.actorId, req.skillId, req.statId, targetLevel, 0n, req.note, req.rollId);
        result = `challenge ${targetLevel}`;
      } else {
        if (req.rollId !== 0n) ctx.db.rollLog.id.delete(req.rollId);
        notifyCreature(ctx, req.actorId, `The System Master says no roll needed: ${req.text}`);
      }
    } else if (req.kind === 'appraisal') {
      const allowedSections = revealSections(ctx, req.skillId);
      const shared = response === 'yes' ? allowedSections : response === 'choose' ? sections : [];
      resolveAppraisal(ctx, req.actorId, req.targetId, req.skillId, allowedSections, shared, false, req.requester);
      result = response === 'choose' ? `shared ${shared.join(', ') || 'nothing'}` : response;
    } else if (req.kind === 'action') {
      const actor = getCreature(ctx, req.actorId);
      if (response === 'fate') {
        const level = skillLevel(ctx, req.actorId, req.skillId);
        const f = fate(rngOf(ctx), level, targetLevel);
        const bonus = takeLuckBonus(ctx, req.actorId, f.roll);
        const locked = takeDisadvantage(ctx, req.actorId);
        const success = !locked && bonus.roll <= level;
        logRoll(ctx, {
          creatureId: req.actorId,
          skillId: req.skillId,
          kind: 'fate',
          locked,
          description: `${req.text.replace(/\.$/, '')}${bonus.note}`,
          text: `${req.text} Fate ${level} vs ${f.ceiling}: ${bonus.roll}${bonus.note}`,
          roll: bonus.roll,
          ceiling: f.ceiling,
          level,
          success,
          luckable: !success,
          opponentId: req.targetId,
        });
        result = success ? 'fate: success' : 'fate: fail';
        notifyCreature(ctx, actor.id, `System Master rolled Fate: ${success ? 'success' : 'fail'} (${bonus.roll} vs ${level}).`);
      } else {
        notifyCreature(ctx, actor.id, `System Master ${response === 'accept' ? 'accepted' : 'declined'}: ${req.text}`);
      }
    } else if (req.kind === 'attack') {
      result = response === 'defend' ? defendStep(ctx, req) : afterDefence(ctx, req, 0);
    } else if (req.kind === 'luck') {
      result = resolveLuckRequest(ctx, req, response === 'luck');
    }
    ctx.db.request.id.update({ ...req, status: 'done', result });
    // Clear the pop-up notification now it's answered.
    for (const n of [...ctx.db.notification.iter()]) if (n.requestId === requestId) ctx.db.notification.id.delete(n.id);
  }
);

export const dismissNotification = spacetimedb.reducer({ id: t.u64() }, (ctx, { id }) => {
  const n = ctx.db.notification.id.find(id);
  if (n && n.recipient.isEqual(ctx.sender)) ctx.db.notification.id.delete(id);
});

export const clearNotifications = spacetimedb.reducer(ctx => {
  for (const n of [...ctx.db.notification.byRecipient.filter(ctx.sender)]) {
    if (n.requestId === 0n) ctx.db.notification.id.delete(n.id);
  }
});

// ---------------------------------------------------------------------------
// Zero HP
// ---------------------------------------------------------------------------

/** At zero HP, each turn you may Luck your way back to 1 HP. */
export const reviveWithLuck = spacetimedb.reducer({ creatureId: t.u64() }, (ctx, { creatureId }) => {
  const c = requireControl(ctx, creatureId);
  if (!c.alive) throw new SenderError(`${c.name} is dead.`);
  if (c.hp > 0) throw new SenderError(`${c.name} isn't at zero HP.`);
  if (c.reviveTried) throw new SenderError('Already tried this turn.');
  const lv = bestHook(ctx, creatureId, 'luck')?.level ?? 0;
  if (lv < 1) throw new SenderError(`${c.name} has no Luck skill.`);
  const f = fate(rngOf(ctx), lv, lv * 2);
  const locked = takeDisadvantage(ctx, creatureId);
  if (locked) f.success = false;
  logRoll(ctx, {
    creatureId,
    kind: 'revive',
    locked,
    description: `${c.name} tries to Luck back from zero HP`,
    text: `${c.name} tries to Luck back from zero HP: ${f.roll} of ${lv * 2}, needs ${lv}`,
    roll: f.roll,
    ceiling: f.ceiling,
    level: lv,
    success: f.success,
  });
  const now = getCreature(ctx, creatureId);
  ctx.db.creature.id.update({ ...now, reviveTried: true, hp: f.success ? 1 : 0, zeroHpTurns: f.success ? 0 : now.zeroHpTurns });
  if (f.success) notifyCreature(ctx, creatureId, `${c.name} is alive by sheer dumb luck. 1 HP.`);
});
