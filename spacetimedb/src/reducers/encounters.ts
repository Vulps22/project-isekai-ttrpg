import { SenderError, t } from 'spacetimedb/server';
import spacetimedb, { type Ctx } from '../schema';
import {
  addSkillXp,
  addStatXp,
  apMax,
  canControl,
  creatureSkillRow,
  getCreature,
  logRoll,
  nextSeq,
  notifyCreature,
  regenerate,
  rngOf,
  rules,
  setSkillXp,
  setStatXp,
  skillLevel,
  syncTitles,
  xpAtLevel,
  endEffect,
} from '../helpers';
import { rollSightings } from './actions';
import { killXp, speed, splitByUse } from '../rules/rules';
import { bestHook, creatureCan, requirePerm } from '../skills/engine';

// ---------------------------------------------------------------------------
// Turn order
// ---------------------------------------------------------------------------

function speedRoll(ctx: Ctx, creatureId: bigint) {
  const best = bestHook(ctx, creatureId, 'initiative');
  const level = Math.max(1, best?.level ?? 0);
  return { roll: speed(rngOf(ctx), level), level, name: best?.def.name ?? 'Reaction' };
}

/** XP in the skill a creature rolls Speed with (its best initiative skill). */
function reactionXp(ctx: Ctx, creatureId: bigint) {
  const best = bestHook(ctx, creatureId, 'initiative');
  return best ? (creatureSkillRow(ctx, creatureId, best.def.id)?.xp ?? 0) : 0;
}

/** Sort by Speed check, highest first. Ties go to the higher Reaction XP, then at random. */
function reorder(ctx: Ctx, encounterId: bigint) {
  const rows = [...ctx.db.participant.byEncounter.filter(encounterId)];
  const xp = new Map(rows.map(r => [r.id, reactionXp(ctx, r.creatureId)]));
  const coin = new Map(rows.map(r => [r.id, ctx.random()]));
  rows.sort(
    (a, b) => b.speedRoll - a.speedRoll || xp.get(b.id)! - xp.get(a.id)! || coin.get(b.id)! - coin.get(a.id)!
  );
  rows.forEach((r, i) => ctx.db.participant.id.update({ ...r, order: i }));
  return rows;
}

function addParticipant(ctx: Ctx, encounterId: bigint, creatureId: bigint) {
  const c = getCreature(ctx, creatureId);
  for (const p of [...ctx.db.participant.iter()]) {
    if (p.creatureId !== creatureId) continue;
    if (ctx.db.encounter.id.find(p.encounterId)?.active) throw new SenderError(`${c.name} is already in an encounter.`);
  }
  const s = speedRoll(ctx, creatureId);
  ctx.db.participant.insert({ id: 0n, encounterId, creatureId, speedRoll: s.roll, order: 0 });
  ctx.db.creature.id.update({ ...c, ap: apMax(ctx, creatureId), moved: 0 });
  logRoll(ctx, {
    creatureId,
    kind: 'speed',
    description: `${c.name} rolls Speed for turn order`,
    text: `${c.name} Speed roll: ${s.roll} (${s.name} ${s.level})`,
    roll: s.roll,
    ceiling: s.level,
    level: s.level,
    success: true,
  });
}

/** SM starts an encounter. The VTT logs every action button pressed from here on. */
export const startEncounter = spacetimedb.reducer(
  { name: t.string(), creatureIds: t.array(t.u64()) },
  (ctx, { name, creatureIds }) => {
    requirePerm(ctx, 'admin.encounter');
    if (creatureIds.length === 0) throw new SenderError('Pick who is in the encounter.');
    const enc = ctx.db.encounter.insert({
      id: 0n,
      name: name.trim() || 'Encounter',
      active: true,
      round: 1,
      turnIndex: 0,
      startedAt: ctx.timestamp,
    });
    for (const id of new Set(creatureIds)) addParticipant(ctx, enc.id, id);
    const order = reorder(ctx, enc.id);
    const first = ctx.db.creature.id.find(order[0].creatureId);
    for (const p of order) notifyCreature(ctx, p.creatureId, `${enc.name} begins! ${first?.name} goes first.`);
  }
);

export const joinEncounter = spacetimedb.reducer(
  { encounterId: t.u64(), creatureId: t.u64() },
  (ctx, { encounterId, creatureId }) => {
    requirePerm(ctx, 'admin.encounter');
    const enc = ctx.db.encounter.id.find(encounterId);
    if (!enc?.active) throw new SenderError('That encounter is over.');
    const current = [...ctx.db.participant.byEncounter.filter(encounterId)].find(p => p.order === enc.turnIndex);
    addParticipant(ctx, encounterId, creatureId);
    const order = reorder(ctx, encounterId);
    // Keep the turn with whoever had it.
    const idx = current ? order.findIndex(p => p.id === current.id) : 0;
    ctx.db.encounter.id.update({ ...enc, turnIndex: Math.max(0, idx) });
  }
);

/**
 * End the current creature's turn. When the order wraps, ten seconds have
 * passed: every pool regenerates by Recovery.
 */
export const nextTurn = spacetimedb.reducer({ encounterId: t.u64() }, (ctx, { encounterId }) => {
  const enc = ctx.db.encounter.id.find(encounterId);
  if (!enc?.active) throw new SenderError('That encounter is over.');
  const order = [...ctx.db.participant.byEncounter.filter(encounterId)].sort((a, b) => a.order - b.order);
  if (order.length === 0) throw new SenderError('Nobody is in this encounter.');
  const current = order[enc.turnIndex % order.length];
  if (!canControl(ctx, current.creatureId)) throw new SenderError("It isn't your turn.");

  // Zero HP: one more turn gone.
  const c = ctx.db.creature.id.find(current.creatureId);
  if (c && c.alive && c.hp <= 0) {
    const left = Math.max(0, c.zeroHpTurns - 1);
    ctx.db.creature.id.update({ ...c, zeroHpTurns: left, reviveTried: false, alive: left > 0 });
    if (left === 0) notifyCreature(ctx, c.id, `${c.name} has died.`);
  } else if (c) {
    ctx.db.creature.id.update({ ...c, reviveTried: false });
  }
  // The turn is over: moves reset, and effects that last a turn end.
  const done = ctx.db.creature.id.find(current.creatureId);
  if (done) ctx.db.creature.id.update({ ...done, moved: 0 });
  for (const e of [...ctx.db.effect.byCreature.filter(current.creatureId)]) if (e.lasts === 'turn') endEffect(ctx, e.id);

  let turnIndex = enc.turnIndex + 1;
  let round = enc.round;
  if (turnIndex >= order.length) {
    turnIndex = 0;
    round += 1;
    for (const p of order) regenerate(ctx, p.creatureId);
    // Ten seconds on: everyone gets another look at whoever is invisible.
    for (const e of [...ctx.db.effect.iter()]) if (e.hide === 'obscurity') rollSightings(ctx, e.id);
  }
  ctx.db.encounter.id.update({ ...enc, turnIndex, round });
  const next = ctx.db.creature.id.find(order[turnIndex].creatureId);
  if (next) notifyCreature(ctx, next.id, `Your turn, ${next.name}.`);
});

/** End combat. The queue is processed when combat ends. */
export const endEncounter = spacetimedb.reducer({ encounterId: t.u64() }, (ctx, { encounterId }) => {
  requirePerm(ctx, 'admin.encounter');
  const enc = ctx.db.encounter.id.find(encounterId);
  if (!enc?.active) throw new SenderError('That encounter is already over.');
  ctx.db.encounter.id.update({ ...enc, active: false });
  processQueue(ctx);
});

// ---------------------------------------------------------------------------
// The event queue
// ---------------------------------------------------------------------------

const KINDS = [
  'kill',
  'award_skill_xp',
  'award_stat_xp',
  'set_stat_level',
  'set_skill_level',
  'grant_skill',
  'remove_skill',
  'grant_title',
  'remove_title',
  'heal',
  'message',
];


interface EventInput {
  kind: string;
  creatureId: bigint;
  otherId: bigint;
  defId: bigint;
  amount: number;
  text: string;
  encounterId: bigint;
}

/**
 * Queue an event. With applyNow it is processed straight away instead, which
 * is how the admin page edits data directly.
 */
export const queueEvent = spacetimedb.reducer(
  {
    kind: t.string(),
    creatureId: t.u64(),
    otherId: t.u64(),
    defId: t.u64(),
    amount: t.f64(),
    text: t.string(),
    applyNow: t.bool(),
  },
  (ctx, { applyNow, ...e }) => {
    requirePerm(ctx, 'admin.xp');
    if (!KINDS.includes(e.kind)) throw new SenderError(`Unknown event "${e.kind}".`);
    getCreature(ctx, e.creatureId);
    const events: EventInput[] = [];
    // XP for a skill they don't have yet: grant the skill first, as its own event,
    // unless a grant for it is already waiting in the queue.
    if (
      e.kind === 'award_skill_xp' &&
      !creatureSkillRow(ctx, e.creatureId, e.defId) &&
      ![...ctx.db.queuedEvent.iter()].some(q => q.kind === 'grant_skill' && q.creatureId === e.creatureId && q.defId === e.defId)
    ) {
      events.push({ kind: 'grant_skill', creatureId: e.creatureId, otherId: 0n, defId: e.defId, amount: 1, text: '', encounterId: 0n });
    }
    events.push({ ...e, encounterId: 0n });
    for (const event of events) {
      if (applyNow) applyEvent(ctx, event);
      else ctx.db.queuedEvent.insert({ id: 0n, seq: nextSeq(ctx), queuedAt: ctx.timestamp, ...event });
    }
  }
);

/** SM notes a kill and who earned it. Paid out when the queue is processed. */
export const recordKill = spacetimedb.reducer(
  { killerId: t.u64(), victimId: t.u64() },
  (ctx, { killerId, victimId }) => {
    requirePerm(ctx, 'admin.xp');
    const killer = getCreature(ctx, killerId);
    const victim = getCreature(ctx, victimId);
    let encounterId = 0n;
    for (const p of [...ctx.db.participant.iter()]) {
      if (p.creatureId === killerId && ctx.db.encounter.id.find(p.encounterId)?.active) encounterId = p.encounterId;
    }
    ctx.db.queuedEvent.insert({
      id: 0n,
      seq: nextSeq(ctx),
      kind: 'kill',
      creatureId: killerId,
      otherId: victimId,
      defId: 0n,
      amount: 0,
      text: `${killer.name} killed ${victim.name}`,
      encounterId,
      queuedAt: ctx.timestamp,
    });
  }
);

export const cancelEvent = spacetimedb.reducer({ id: t.u64() }, (ctx, { id }) => {
  requirePerm(ctx, 'admin.queue');
  ctx.db.queuedEvent.id.delete(id);
});

/** Push: process the whole queue in order, independently of ending combat. */
export const pushQueue = spacetimedb.reducer(ctx => {
  requirePerm(ctx, 'admin.queue');
  processQueue(ctx);
});

function processQueue(ctx: Ctx) {
  const events = [...ctx.db.queuedEvent.iter()].sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0));
  for (const e of events) {
    ctx.db.queuedEvent.id.delete(e.id);
    if (ctx.db.creature.id.find(e.creatureId)) applyEvent(ctx, e);
  }
}

/** XP for a notification: whole numbers, unless the creature can see fractions (Insight). */
function fmtXp(ctx: Ctx, creatureId: bigint, n: number) {
  if (creatureCan(ctx, creatureId, 'entity.xp.fractions')) return n.toLocaleString('en-GB', { maximumFractionDigits: 3 });
  return Math.round(n).toLocaleString('en-GB');
}

/** Turn one event into its changes. Each change notifies the player. */
function applyEvent(ctx: Ctx, e: EventInput) {
  const c = getCreature(ctx, e.creatureId);
  switch (e.kind) {
    case 'kill': {
      const victim = ctx.db.creature.id.find(e.otherId);
      if (!victim) return;
      const xp = killXp(c.level, victim.level, rules(ctx));
      notifyCreature(ctx, c.id, `${c.name} defeated ${victim.name} (level ${victim.level}): +${fmtXp(ctx, c.id, xp)} XP.`, 'levelup');
      if (victim.alive) ctx.db.creature.id.update({ ...victim, alive: false, hp: Math.min(victim.hp, 0) });
      // Split across skills in proportion to use during the encounter.
      const uses = new Map<bigint, number>();
      if (e.encounterId !== 0n) {
        for (const a of [...ctx.db.actionLog.byEncounterCreature.filter([e.encounterId, c.id])]) {
          if (creatureSkillRow(ctx, c.id, a.skillId)) uses.set(a.skillId, (uses.get(a.skillId) ?? 0) + 1);
        }
      }
      const split = splitByUse(xp, uses);
      if (split.size > 0) {
        for (const [skillId, amount] of split) addSkillXp(ctx, c.id, skillId, amount);
      } else {
        // Nothing was pressed: spread it evenly across every stat.
        const stats = [...ctx.db.statDef.iter()];
        for (const s of stats) addStatXp(ctx, c.id, s.id, xp / stats.length);
      }
      return;
    }
    case 'award_skill_xp': {
      const def = ctx.db.skillDef.id.find(e.defId);
      if (!def) return;
      if (!creatureSkillRow(ctx, c.id, def.id)) setSkillXp(ctx, c.id, def.id, 0, true);
      notifyCreature(ctx, c.id, `+${fmtXp(ctx, c.id, e.amount)} XP to ${def.name}${e.text === 'use' ? ' from use' : e.text ? ` (${e.text})` : ''}.`);
      addSkillXp(ctx, c.id, def.id, e.amount);
      return;
    }
    case 'award_stat_xp': {
      const def = ctx.db.statDef.id.find(e.defId);
      if (!def) return;
      notifyCreature(ctx, c.id, `+${fmtXp(ctx, c.id, e.amount)} XP to ${def.name}${e.text === 'use' ? ' from use' : e.text ? ` (${e.text})` : ''}.`);
      addStatXp(ctx, c.id, def.id, e.amount);
      return;
    }
    case 'set_stat_level': {
      const def = ctx.db.statDef.id.find(e.defId);
      if (!def) return;
      setStatXp(ctx, c.id, def.id, xpAtLevel(ctx, e.amount));
      return;
    }
    case 'set_skill_level': {
      const def = ctx.db.skillDef.id.find(e.defId);
      if (!def) return;
      setSkillXp(ctx, c.id, def.id, xpAtLevel(ctx, e.amount));
      notifyCreature(ctx, c.id, `${def.name} set to level ${Math.max(1, e.amount)}.`);
      return;
    }
    case 'grant_skill': {
      const def = ctx.db.skillDef.id.find(e.defId);
      if (!def || creatureSkillRow(ctx, c.id, def.id)) return;
      setSkillXp(ctx, c.id, def.id, xpAtLevel(ctx, Math.max(1, e.amount)), true);
      notifyCreature(ctx, c.id, `New skill: ${def.name}!`, 'levelup');
      return;
    }
    case 'remove_skill': {
      const row = creatureSkillRow(ctx, c.id, e.defId);
      if (!row) return;
      ctx.db.creatureSkill.id.delete(row.id);
      notifyCreature(ctx, c.id, `Skill lost: ${ctx.db.skillDef.id.find(e.defId)?.name ?? 'unknown'}.`);
      return;
    }
    case 'grant_title': {
      const title = e.text.trim();
      if (!title || c.titles.includes(title)) return;
      ctx.db.creature.id.update({ ...c, titles: [...c.titles, title] });
      notifyCreature(ctx, c.id, `Title earned: ${title}!`, 'levelup');
      syncTitles(ctx, c.id);
      return;
    }
    case 'remove_title': {
      if (!c.titles.includes(e.text)) return;
      ctx.db.creature.id.update({ ...c, titles: c.titles.filter(x => x !== e.text) });
      notifyCreature(ctx, c.id, `Title removed: ${e.text}.`);
      syncTitles(ctx, c.id);
      return;
    }
    case 'heal': {
      const hp = Math.min(c.maxHp, Math.max(0, c.hp) + e.amount);
      ctx.db.creature.id.update({ ...c, hp, zeroHpTurns: hp > 0 ? 0 : c.zeroHpTurns });
      notifyCreature(ctx, c.id, `${c.name} heals ${Math.round(e.amount * 100) / 100} HP.`);
      return;
    }
    case 'message': {
      notifyCreature(ctx, c.id, e.text);
      return;
    }
  }
}
