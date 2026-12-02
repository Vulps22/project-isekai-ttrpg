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
  endEffect,
  nextSeq,
} from '../helpers';
import { fate, luck, resist, rollDice, zeroHpTurns } from '../rules/rules';
import { bestHook, creatureCan, evalSafe, hookSkills, identityCan, specOf, varsFor, requirePerm } from '../skills/engine';
import type { parseDice, Vars } from '../skills/expr';
import { actingScene, sceneMetres, tokenOn } from './scenes';
import { actionsOf, RUN_NAMES, type Action, type Step } from '../skills/spec';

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
    // The SM sets the challenge. Players ask with askFate.
    if (!identityCan(ctx, ctx.sender, 'admin.fate')) throw new SenderError('Ask the System Master to set the challenge.');
    doFateRoll(ctx, creatureId, skillId, statId, targetLevel, opponentId, note);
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
  { creatureId: t.u64(), skillId: t.u64(), statId: t.u64(), opponentId: t.u64(), note: t.string() },
  (ctx, { creatureId, skillId, statId, opponentId, note }) => {
    requireControl(ctx, creatureId);
    const { c, what } = fateSubject(ctx, creatureId, skillId, statId);
    const opp = opponentId !== 0n ? getCreature(ctx, opponentId) : undefined;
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
      targetId: opponentId,
      skillId,
      statId,
      note: note.trim(),
      rollId: pendingRow.id,
      runId: 0n,
      text: `${c.name} wants to roll ${what}${opp ? ` against ${opp.name}` : ''}${note.trim() ? `: ${note.trim()}` : ''}.`,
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

type RunRow = NonNullable<ReturnType<Ctx['db']['skillRun']['id']['find']>>;
type RunState = Record<string, number>;
interface RunData { state: RunState; note: string; fateAt: number; rollId: string; show: string[]; onRefuse?: string[] }

/**
 * Log a skill press: counts towards the kill XP split in an encounter, or
 * queues use XP outside one. A skill with its own `xp:` earns that instead.
 */
export function recordUse(ctx: Ctx, creatureId: bigint, skillId: bigint, useXp = true) {
  const enc = activeEncounterFor(ctx, creatureId);
  if (enc) {
    ctx.db.actionLog.insert({ id: 0n, encounterId: enc.id, creatureId, skillId, at: ctx.timestamp });
  } else if (useXp) {
    const xp = getSetting(ctx, 'use_xp');
    if (xp > 0 && creatureSkillRow(ctx, creatureId, skillId)) queueUseXp(ctx, creatureId, skillId, xp);
  }
}

/** The names a skill's maths reads mid-use: its level and stats, what has happened, and the target's stats. */
function varsWith(ctx: Ctx, creatureId: bigint, level: number, state: RunState, targetId: bigint): Vars {
  const base = varsFor(ctx, creatureId, level);
  return name => {
    if (name in state) return state[name];
    if (name.startsWith('target.')) return targetId !== 0n ? statLevelByRole(ctx, targetId, name.slice('target.'.length)) : 0;
    if (RUN_NAMES.includes(name)) return 0;
    return base(name);
  };
}

/** Which of a skill's actions ('' = the skill itself). */
function actionOf(ctx: Ctx, skillId: bigint, name: string): Action | undefined {
  const def = ctx.db.skillDef.id.find(skillId);
  return def ? actionsOf(specOf(ctx, def)).find(a => a.name === name) : undefined;
}

/** When an action's `xp:` is paid: per hit, per creature hidden from, per move, or once at the end. */
function xpTiming(act: Action): 'attack' | 'hide' | 'move' | 'end' {
  if (act.onUse.some(s => s.kind === 'attack')) return 'attack';
  if (act.onUse.some(s => s.kind === 'effect' && s.hide)) return 'hide';
  if (act.onUse.some(s => s.kind === 'effect' && s.mods.some(m => m.key.startsWith('move_')))) return 'move';
  return 'end';
}

/** Work out and queue an action's XP. */
export function awardXp(ctx: Ctx, creatureId: bigint, skillId: bigint, act: Action | undefined, state: RunState, targetId = 0n) {
  if (!act?.xp) return;
  const level = skillLevel(ctx, creatureId, skillId);
  if (level < 1) return;
  const xp = evalSafe(act.xp, varsWith(ctx, creatureId, level, state, targetId));
  if (xp > 0) queueUseXp(ctx, creatureId, skillId, Math.round(xp * 1000) / 1000);
}

/** Pay a skill's costs. AP only counts in an encounter and defaults to level × ap_cost_per_level. */
function payCosts(ctx: Ctx, creatureId: bigint, name: string, costs: Action['costs'], level: number, state: RunState) {
  const c = getCreature(ctx, creatureId);
  const vars = varsWith(ctx, creatureId, level, state, 0n);
  const cost = (e: Action['costs']['ap']) => (e ? Math.max(0, Math.round(evalSafe(e, vars))) : 0);
  const next = { ...c };
  if (activeEncounterFor(ctx, creatureId)) {
    const ap = costs.ap ? cost(costs.ap) : level * getSetting(ctx, 'ap_cost_per_level');
    if (c.ap < ap) throw new SenderError(`${name} needs ${ap} AP and ${c.name} has ${c.ap}.`);
    next.ap -= ap;
  }
  const mp = cost(costs.mana);
  if (c.mp < mp) throw new SenderError(`${name} needs ${mp} MP and ${c.name} has ${c.mp}.`);
  next.mp -= mp;
  const st = cost(costs.stamina);
  if (st > 0 && !isSm(ctx) && !creatureCan(ctx, creatureId, 'entity.pools.stamina')) throw new SenderError(`${c.name} has no Stamina to spend.`);
  if (c.stamina < st) throw new SenderError(`${name} needs ${st} Stamina and ${c.name} has ${c.stamina}.`);
  next.stamina -= st;
  ctx.db.creature.id.update(next);
}

/** Who a skill lands on, from its `target:` and the creature the user picked. Areas are in metres. */
function targetsFor(ctx: Ctx, user: Creature, act: Action, level: number, picked: Creature | undefined, state: RunState): Creature[] {
  const t = act.target;
  if (t.kind === 'none') return [];
  if (t.kind === 'self') return [user];
  if (t.kind === 'any') return picked ? [picked] : [];
  if (t.kind === 'one') {
    const needs = act.onUse.some(s => s.kind !== 'ask_sm' && s.kind !== 'heal');
    if (!picked && needs) throw new SenderError('Pick a target first.');
    return picked ? [picked] : [];
  }
  const centre = picked ?? user;
  const radius = Math.max(0, evalSafe(t.radius, varsWith(ctx, user.id, level, state, 0n)));
  const scene = actingScene(ctx, centre.id);
  const at = scene && tokenOn(ctx, scene.id, centre.id);
  if (!scene || !at) return picked ? [picked] : [];
  const hit: Creature[] = [];
  for (const tok of ctx.db.sceneToken.byScene.filter(scene.id)) {
    const c = ctx.db.creature.id.find(tok.creatureId);
    if (!c || !c.alive) continue;
    if (!picked && c.id === user.id) continue;
    if (sceneMetres(scene, tok.x, tok.y, at.x, at.y) <= radius + 1e-9) hit.push(c);
  }
  if (picked && !hit.some(c => c.id === picked.id)) hit.unshift(picked);
  return hit;
}

/**
 * The main action button: runs one of the skill's actions against its
 * targets, one run per target. `choices` are the numbers the action asks for,
 * in the order of its `choose:`.
 */
export const useSkill = spacetimedb.reducer(
  { creatureId: t.u64(), skillId: t.u64(), action: t.string(), targetId: t.u64(), choices: t.array(t.f64()), note: t.string() },
  (ctx, { creatureId, skillId, action, targetId, choices, note }) => {
    const c = requireControl(ctx, creatureId);
    if (!c.alive || c.hp <= 0) throw new SenderError(`${c.name} can't act at zero HP. Try Luck.`);
    if (!isSm(ctx) && !creatureCan(ctx, creatureId, 'entity.self.act')) throw new SenderError(`${c.name} can't act right now.`);
    const def = ctx.db.skillDef.id.find(skillId);
    if (!def) throw new SenderError('No such skill.');
    const level = skillLevel(ctx, creatureId, skillId);
    if (level < 1) throw new SenderError(`${c.name} doesn't have ${def.name}.`);
    const act = actionsOf(specOf(ctx, def)).find(a => a.name === action);
    if (!act) throw new SenderError(`${def.name} has no action called ${action}.`);
    if (act.onUse.length === 0) throw new SenderError(`${def.name} is passive: there's nothing to use.`);

    const state: RunState = {};
    act.choose.forEach((ch, i) => {
      const vars = varsWith(ctx, creatureId, level, state, 0n);
      const min = evalSafe(ch.min, vars);
      const max = evalSafe(ch.max, vars);
      const v = choices[i] ?? min;
      if (!Number.isFinite(v) || v < min || v > max) throw new SenderError(`${ch.name} must be from ${min} to ${max}.`);
      state[ch.name] = v;
    });

    const picked = targetId !== 0n ? getCreature(ctx, targetId) : undefined;
    const targets = targetsFor(ctx, c, act, level, picked, state);
    if (act.onUse.some(s => s.kind === 'reveal' || s.kind === 'link') && targets.some(x => x.id === creatureId)) {
      throw new SenderError(`${c.name} can't use ${def.name} on ${c.name}.`);
    }

    payCosts(ctx, creatureId, def.name, act.costs, level, state);
    recordUse(ctx, creatureId, skillId, act.xp === undefined);

    for (const target of targets.length ? targets : [undefined]) {
      const data: RunData = { state: { ...state }, note: note.trim(), fateAt: -1, rollId: '0', show: [] };
      const run = ctx.db.skillRun.insert({
        id: 0n,
        creatureId,
        skillId,
        action,
        targetId: target?.id ?? 0n,
        branch: 'main',
        step: 0,
        vars: JSON.stringify(data),
        requester: ctx.sender,
      });
      continueRun(ctx, run.id);
    }
  }
);

function dataOf(run: RunRow): RunData {
  return JSON.parse(run.vars) as RunData;
}

function saveRun(ctx: Ctx, run: RunRow, data: RunData, patch: Partial<RunRow> = {}) {
  const next = { ...run, ...patch, vars: JSON.stringify(data) };
  ctx.db.skillRun.id.update(next);
  return next;
}

type StepResult = 'next' | 'fail' | 'wait' | 'end';

/** Run a skill use's steps until one waits on a pop-up, or the use is done. */
function continueRun(ctx: Ctx, runId: bigint) {
  for (let guard = 0; guard < 100; guard++) {
    const run = ctx.db.skillRun.id.find(runId);
    if (!run) return;
    const act = actionOf(ctx, run.skillId, run.action);
    const data = dataOf(run);
    const fateStep = data.fateAt >= 0 ? act?.onUse[data.fateAt] : undefined;
    const steps = !act ? [] : run.branch === 'fail' ? (fateStep?.kind === 'fate' ? fateStep.onFail : []) : act.onUse;
    if (run.step >= steps.length) return finishRun(ctx, run, act);
    if (steps[run.step].kind === 'fate' && run.branch === 'main') {
      data.fateAt = run.step;
      saveRun(ctx, run, data);
    }
    const r = doStep(ctx, ctx.db.skillRun.id.find(runId)!, steps[run.step]);
    if (r === 'wait') return;
    if (!advance(ctx, runId, r)) return;
  }
}

/** Move a run on after a step. Returns false when the run is over. */
function advance(ctx: Ctx, runId: bigint, r: StepResult): boolean {
  const run = ctx.db.skillRun.id.find(runId);
  if (!run) return false;
  const act = actionOf(ctx, run.skillId, run.action);
  if (r === 'end') { finishRun(ctx, run, act); return false; }
  if (r === 'fail') {
    const data = dataOf(run);
    const f = act?.onUse[data.fateAt];
    if (run.branch === 'main' && f?.kind === 'fate' && f.onFail.length) {
      saveRun(ctx, run, data, { branch: 'fail', step: 0 });
      return true;
    }
    finishRun(ctx, run, act);
    return false;
  }
  ctx.db.skillRun.id.update({ ...run, step: run.step + 1 });
  return true;
}

/** Resume a run after its pop-up was answered. */
function resumeRun(ctx: Ctx, runId: bigint, r: StepResult) {
  if (advance(ctx, runId, r)) continueRun(ctx, runId);
}

function finishRun(ctx: Ctx, run: RunRow, act: Action | undefined) {
  if (act && xpTiming(act) === 'end') awardXp(ctx, run.creatureId, run.skillId, act, dataOf(run).state, run.targetId);
  ctx.db.skillRun.id.delete(run.id);
}

function newRequest(
  ctx: Ctx,
  r: { kind: string; responder: Identity; actorId: bigint; targetId: bigint; skillId: bigint; text: string; note?: string; rollId?: bigint; runId?: bigint }
) {
  const req = ctx.db.request.insert({
    id: 0n,
    kind: r.kind,
    status: 'pending',
    requester: ctx.sender,
    responder: r.responder,
    actorId: r.actorId,
    targetId: r.targetId,
    skillId: r.skillId,
    text: r.text,
    result: '',
    createdAt: ctx.timestamp,
    statId: 0n,
    note: r.note ?? '',
    rollId: r.rollId ?? 0n,
    runId: r.runId ?? 0n,
  });
  return req;
}

function doStep(ctx: Ctx, run: RunRow, step: Step): StepResult {
  const c = getCreature(ctx, run.creatureId);
  const def = ctx.db.skillDef.id.find(run.skillId)!;
  const level = skillLevel(ctx, c.id, def.id);
  const data = dataOf(run);
  const target = run.targetId !== 0n ? ctx.db.creature.id.find(run.targetId) : undefined;
  const vars = varsWith(ctx, c.id, level, data.state, run.targetId);

  switch (step.kind) {
    case 'attack': {
      if (!target) return 'next';
      startAttack(ctx, c, target, def, level, run.action);
      return 'next';
    }
    case 'reveal': {
      if (!target) return 'next';
      if (step.askTarget) {
        data.show = step.show;
        data.onRefuse = step.onRefuse;
        saveRun(ctx, run, data);
        const req = newRequest(ctx, {
          kind: 'appraisal',
          responder: responderFor(ctx, target.id),
          actorId: c.id,
          targetId: target.id,
          skillId: def.id,
          text: `${c.name} would like to look at ${target.name} with ${def.name}.`,
          runId: run.id,
        });
        notify(ctx, req.responder, req.text, 'request', req.id);
        return 'wait';
      }
      resolveAppraisal(ctx, c.id, target.id, def.id, step.show, [], true, step.covert, run.requester, data.state);
      return 'next';
    }
    case 'fate': {
      if (step.against === 'sm') {
        const sm = smIdentities(ctx)[0];
        if (!sm) throw new SenderError('There is no System Master to set the challenge.');
        const what = `${c.name} uses ${def.name}${target && target.id !== c.id ? ` on ${target.name}` : ''}${data.note ? `: ${data.note}` : ''}`;
        const req = newRequest(ctx, { kind: 'challenge', responder: sm, actorId: c.id, targetId: run.targetId, skillId: def.id, text: `${what}.`, runId: run.id });
        notify(ctx, sm, `${req.text} Set the challenge.`, 'request', req.id);
        return 'wait';
      }
      return rollRunFate(ctx, run, Math.max(1, Math.round(evalSafe(step.against, vars))), step.covert);
    }
    case 'message': {
      if (!target) return 'next';
      openChannel(ctx, c, target, def.name, Math.max(1, evalSafe(step.minutes, vars)));
      return 'next';
    }
    case 'link': {
      if (!target) return 'next';
      const max = Math.max(0, Math.floor(evalSafe(step.max, vars)));
      const held = linksOf(ctx, c.id);
      if (held.some(ch => ch.aId === target.id || ch.bId === target.id)) {
        notifyCreature(ctx, c.id, `${c.name} already has a mind link with ${target.name}.`);
        return 'end';
      }
      if (held.length >= max) {
        notifyCreature(ctx, c.id, `${c.name} can hold ${max} mind link${max === 1 ? '' : 's'} and has ${held.length}.`);
        return 'end';
      }
      const req = newRequest(ctx, {
        kind: 'link',
        responder: responderFor(ctx, target.id),
        actorId: c.id,
        targetId: target.id,
        skillId: def.id,
        text: `${c.name} would like to form a mind link with you.`,
        runId: run.id,
      });
      notify(ctx, req.responder, req.text, 'request', req.id);
      return 'wait';
    }
    case 'heal': {
      const who = target ?? c;
      const amount = Math.max(0, rollSpecDice(ctx, step.roll, vars));
      const now = getCreature(ctx, who.id);
      const max = step.pool === 'hp' ? now.maxHp : step.pool === 'mp' ? now.maxMp : now.maxStamina;
      ctx.db.creature.id.update({ ...now, [step.pool]: Math.min(max, now[step.pool] + amount) });
      const msg = `${c.name}'s ${def.name} restores ${amount} ${step.pool.toUpperCase()} to ${now.name}.`;
      notifyCreature(ctx, c.id, msg);
      if (who.id !== c.id) notifyCreature(ctx, who.id, msg);
      return 'next';
    }
    case 'effect': {
      const mods: Record<string, number> = {};
      for (const m of step.mods) mods[m.key] = evalSafe(m.value, vars);
      // Using it again replaces the last one.
      for (const e of [...ctx.db.effect.byCreature.filter(c.id)]) if (e.skillId === def.id) endEffect(ctx, e.id, true);
      const e = ctx.db.effect.insert({
        id: 0n,
        creatureId: c.id,
        skillId: def.id,
        name: def.name,
        mods: JSON.stringify(mods),
        hide: step.hide,
        lasts: step.lasts,
        createdAt: ctx.timestamp,
      });
      if (step.hide) rollSightings(ctx, e.id);
      notifyCreature(ctx, c.id, `${def.name} is active on ${c.name}.`);
      return 'next';
    }
    case 'ask_sm': {
      askSm(ctx, c, def.name, def.id, target ? [target] : [], data.note);
      return 'next';
    }
  }
}

/**
 * A Fate during a skill use: this skill's level against the challenge. A
 * failure offers Luck when Luck could still save it.
 */
function rollRunFate(ctx: Ctx, run: RunRow, challenge: number, covert: boolean): StepResult {
  const c = getCreature(ctx, run.creatureId);
  const def = ctx.db.skillDef.id.find(run.skillId)!;
  const level = skillLevel(ctx, c.id, def.id);
  const target = run.targetId !== 0n ? ctx.db.creature.id.find(run.targetId) : undefined;
  const f = fate(rngOf(ctx), level, challenge);
  const bonus = takeLuckBonus(ctx, c.id, f.roll);
  const locked = takeDisadvantage(ctx, c.id);
  const success = !locked && bonus.roll <= level;
  const on = target && target.id !== c.id ? ` on ${target.name}` : '';
  const row = logRoll(ctx, {
    creatureId: c.id,
    skillId: def.id,
    kind: covert ? 'insight' : 'fate',
    locked,
    description: `${c.name} uses ${def.name}${on}${bonus.note}`,
    text: `${c.name}'s ${def.name} ${level} vs ${challenge}: ${bonus.roll}${bonus.note}`,
    roll: bonus.roll,
    ceiling: f.ceiling,
    level,
    success,
    luckable: false,
    opponentId: run.targetId,
  });
  const data = dataOf(run);
  data.state.success = success ? 1 : 0;
  data.state.challenge = challenge;
  data.state.roll = bonus.roll;
  data.state.ceiling = f.ceiling;
  data.rollId = String(row.id);
  saveRun(ctx, run, data);

  if (covert && target) noticeCovert(ctx, c, target, def.name);
  if (success) return 'next';
  if (offerLuck(ctx, c.id, row.id, run.targetId, def.id, `${c.name}'s ${def.name} failed (${bonus.roll} vs ${level}). Use Luck?`, `run:${run.id}`, run.id)) return 'wait';
  return 'fail';
}

/** A covert skill: the target notices if their Awareness beats the user's Obscurity. */
function noticeCovert(ctx: Ctx, user: Creature, target: Creature, skillName: string) {
  const awareness = statLevelByRole(ctx, target.id, 'awareness');
  const obscurity = statLevelByRole(ctx, user.id, 'obscurity');
  if (fate(rngOf(ctx), awareness, obscurity).success) {
    notifyCreature(ctx, target.id, `${target.name} notices ${user.name} using ${skillName} on them.`);
  }
}

/** The SM gets a pop-up to accept, decline or roll Fate. The SM's own actions just happen. */
function askSm(ctx: Ctx, c: Creature, skillName: string, skillId: bigint, targets: Creature[], note: string) {
  const on = targets.filter(x => x.id !== c.id).map(x => x.name).join(', ');
  const what = `${c.name} uses ${skillName}${on ? ` on ${on}` : ''}${note ? `: ${note}` : ''}`;
  for (const target of targets) if (target.id !== c.id) notifyCreature(ctx, target.id, `${what}.`);
  if (isSm(ctx)) return;
  const sm = smIdentities(ctx)[0];
  if (!sm) return;
  const req = newRequest(ctx, { kind: 'action', responder: sm, actorId: c.id, targetId: targets[0]?.id ?? 0n, skillId, text: `${what}.` });
  notify(ctx, sm, req.text, 'request', req.id);
}

/** Roll a YAML dice expression. */
function rollSpecDice(ctx: Ctx, d: ReturnType<typeof parseDice>, vars: Vars) {
  const count = evalSafe(d.count, vars);
  const sides = evalSafe(d.sides, vars);
  return rollDice(rngOf(ctx), count, sides) + Math.round(evalSafe(d.bonus, vars));
}

// ---------------------------------------------------------------------------
// Hiding (Sneak, Invisibility)
// ---------------------------------------------------------------------------

/** The action of a skill that hides its user, for its XP. */
function hideAction(ctx: Ctx, skillId: bigint): Action | undefined {
  const def = ctx.db.skillDef.id.find(skillId);
  return def ? actionsOf(specOf(ctx, def)).find(a => a.onUse.some(s => s.kind === 'effect' && s.hide)) : undefined;
}

/**
 * Roll whether each creature around spots the hider. `skill`: the hiding
 * skill Fated against each watcher's Awareness. `obscurity`: each watcher's
 * Awareness Fated against the hider's Obscurity. XP for each one fooled.
 */
export function rollSightings(ctx: Ctx, effectId: bigint) {
  const e = ctx.db.effect.id.find(effectId);
  if (!e || !e.hide) return;
  const hider = getCreature(ctx, e.creatureId);
  for (const s of [...ctx.db.sighting.byHider.filter(hider.id)]) if (s.effectId === effectId) ctx.db.sighting.id.delete(s.id);
  const enc = activeEncounterFor(ctx, hider.id);
  const fighting = new Set(enc ? [...ctx.db.participant.byEncounter.filter(enc.id)].map(p => p.creatureId) : []);
  const level = skillLevel(ctx, hider.id, e.skillId);
  const act = hideAction(ctx, e.skillId);
  const rng = rngOf(ctx);
  let fooled = 0;
  let total = 0;
  // Watchers: anyone sharing a scene with the hider, and anyone in their fight.
  const near = new Set(fighting);
  for (const mine of ctx.db.sceneToken.byCreature.filter(hider.id)) {
    for (const tok of ctx.db.sceneToken.byScene.filter(mine.sceneId)) near.add(tok.creatureId);
  }
  for (const w of [...ctx.db.creature.iter()]) {
    if (w.id === hider.id || !w.alive || !near.has(w.id)) continue;
    const awareness = statLevelByRole(ctx, w.id, 'awareness');
    const seen = e.hide === 'skill'
      ? !fate(rng, level, awareness).success
      : fate(rng, awareness, statLevelByRole(ctx, hider.id, 'obscurity')).success;
    ctx.db.sighting.insert({ id: 0n, effectId, hiderId: hider.id, viewerId: w.id, seen });
    total++;
    if (!seen) {
      fooled++;
      awardXp(ctx, hider.id, e.skillId, act, { success: 1 }, w.id);
    }
  }
  notifyCreature(ctx, hider.id, `${e.name}: ${fooled} of ${total} around ${hider.name} can't see them.`);
}

// ---------------------------------------------------------------------------
// Messaging (Telepathy and the like)
// ---------------------------------------------------------------------------

function linksOf(ctx: Ctx, creatureId: bigint) {
  return [...ctx.db.channel.byA.filter(creatureId), ...ctx.db.channel.byB.filter(creatureId)].filter(ch => ch.permanent);
}

function openChannel(ctx: Ctx, from: Creature, to: Creature, via: string, minutes: number, permanent = false) {
  const until = ctx.timestamp.microsSinceUnixEpoch + BigInt(Math.round(minutes * 60_000_000));
  ctx.db.channel.insert({
    id: 0n,
    aId: from.id,
    bId: to.id,
    via,
    openedAt: ctx.timestamp,
    expiresAtMicros: until,
    permanent,
  });
  if (permanent) {
    notifyCreature(ctx, to.id, `${to.name} and ${from.name} share a mind link.`);
    notifyCreature(ctx, from.id, `${from.name} and ${to.name} share a mind link.`);
  } else {
    notifyCreature(ctx, to.id, `${from.name} reaches into ${to.name}'s mind (${via}, ${Math.round(minutes)} min).`);
    notifyCreature(ctx, from.id, `${via} links ${from.name} with ${to.name} for ${Math.round(minutes)} min.`);
  }
}

/** Say something down an open channel. */
export const sendMessage = spacetimedb.reducer(
  { channelId: t.u64(), fromId: t.u64(), text: t.string() },
  (ctx, { channelId, fromId, text }) => {
    const from = requireControl(ctx, fromId);
    const ch = ctx.db.channel.id.find(channelId);
    if (!ch || (ch.aId !== fromId && ch.bId !== fromId)) throw new SenderError(`${from.name} isn't in that conversation.`);
    if (!ch.permanent && ctx.timestamp.microsSinceUnixEpoch > ch.expiresAtMicros) throw new SenderError('That link has faded.');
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

/** A skill action's attack step, if it has one. */
function attackStep(ctx: Ctx, skillId: bigint, action: string) {
  const step = actionOf(ctx, skillId, action)?.onUse.find(s => s.kind === 'attack');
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
  /** The attacking skill's action. */
  action: string;
}

/** Reaction (the defend skill) and what Defend costs. Undefined: no way to defend. */
function defenceOf(ctx: Ctx, creatureId: bigint) {
  const best = bestHook(ctx, creatureId, 'defend');
  if (!best) return undefined;
  const ap = activeEncounterFor(ctx, creatureId) ? best.level * getSetting(ctx, 'ap_cost_per_level') : 0;
  return { ...best, ap };
}

/** Attack one creature: ask them to Defend or take it, or resolve straight away if they can't defend. */
function startAttack(ctx: Ctx, a: Creature, d: Creature, def: SkillDef, level: number, action: string) {
  const ref: AttackRef = { actorId: a.id, targetId: d.id, skillId: def.id, action };
  const defence = defenceOf(ctx, d.id);
  if (!defence || d.ap < defence.ap) {
    notifyCreature(ctx, d.id, `${a.name} attacks ${d.name} with ${def.name}. ${d.name} can't defend.`);
    afterDefence(ctx, ref, 0);
    return;
  }
  const req = newRequest(ctx, {
    kind: 'attack',
    responder: responderFor(ctx, d.id),
    actorId: a.id,
    targetId: d.id,
    skillId: def.id,
    text: `${a.name} attacks ${d.name} with ${def.name} (level ${level}).`,
    note: action,
  });
  notify(ctx, req.responder, `${req.text} Defend or take it?`, 'request', req.id);
}

/** Can Luck still turn this failed roll into a success? */
function luckCanSave(ctx: Ctx, creatureId: bigint, roll: { roll: number; level: number }) {
  const lv = bestHook(ctx, creatureId, 'luck')?.level ?? 0;
  return lv > 0 && roll.roll - lv <= roll.level;
}

/**
 * A failed Fate: if Luck could save it, ask whether to use it. `note` tells
 * the answer where to pick up. Returns true when something now waits.
 */
function offerLuck(ctx: Ctx, owner: bigint, rollId: bigint, otherId: bigint, skillId: bigint, text: string, note: string, runId = 0n): boolean {
  const roll = ctx.db.rollLog.id.find(rollId);
  if (!roll || roll.locked || roll.success) return false;
  if (!luckCanSave(ctx, owner, roll)) return false;
  const r = newRequest(ctx, { kind: 'luck', responder: responderFor(ctx, owner), actorId: owner, targetId: otherId, skillId, text, note, rollId, runId });
  notify(ctx, r.responder, r.text, 'request', r.id);
  return true;
}

/** Luck during an attack belongs to the defender. */
function offerAttackLuck(ctx: Ctx, req: AttackRef, rollId: bigint, stage: string, what: string): boolean {
  const roll = ctx.db.rollLog.id.find(rollId);
  const a = getCreature(ctx, req.actorId);
  const d = getCreature(ctx, req.targetId);
  const def = ctx.db.skillDef.id.find(req.skillId);
  const text = `${d.name}'s ${what} failed against ${a.name}'s ${def?.name ?? 'attack'} (${roll?.roll} vs ${roll?.level}). Use Luck?`;
  // The attack's details ride on the note: stage|attacker|action.
  return offerLuck(ctx, d.id, rollId, a.id, req.skillId, text, `${stage}|${a.id}|${req.action}`);
}

/**
 * Defend: Reaction Fated against the attack's level, costing its level in AP.
 * Committed defence skills (Shield Block) are paid now; if Reaction fails each
 * is Fated against the attack, and a success takes its number off the
 * Reaction result.
 */
function defendStep(ctx: Ctx, req: AttackRef, committed: bigint[]): string {
  const a = getCreature(ctx, req.actorId);
  const def = ctx.db.skillDef.id.find(req.skillId);
  if (!def) throw new SenderError('That skill no longer exists.');
  const attackLevel = skillLevel(ctx, a.id, def.id);
  const defence = defenceOf(ctx, req.targetId);
  let d = getCreature(ctx, req.targetId);
  if (!defence) throw new SenderError(`${d.name} has no way to defend.`);
  if (d.ap < defence.ap) throw new SenderError(`${d.name} needs ${defence.ap} AP to defend and has ${d.ap}.`);
  ctx.db.creature.id.update({ ...d, ap: d.ap - defence.ap });

  // Defence skills: paid whether or not Reaction holds.
  const extras: Array<{ def: SkillDef; level: number; act: Action }> = [];
  for (const id of new Set(committed)) {
    const sd = ctx.db.skillDef.id.find(id);
    const lv = skillLevel(ctx, req.targetId, id);
    if (!sd || lv < 1 || !specOf(ctx, sd).defence) continue;
    const act = actionsOf(specOf(ctx, sd))[0];
    payCosts(ctx, req.targetId, sd.name, act.costs, lv, {});
    recordUse(ctx, req.targetId, id, act.xp === undefined);
    extras.push({ def: sd, level: lv, act });
  }
  d = getCreature(ctx, req.targetId);

  recordUse(ctx, d.id, defence.def.id);
  const rng = rngOf(ctx);
  const f = fate(rng, defence.level, attackLevel);
  const bonus = takeLuckBonus(ctx, d.id, f.roll);
  const locked = takeDisadvantage(ctx, d.id);
  let roll = bonus.roll;
  let success = !locked && roll <= defence.level;
  const row = logRoll(ctx, {
    creatureId: d.id,
    skillId: defence.def.id,
    kind: 'defend',
    locked,
    description: `${d.name} defends against ${a.name}'s ${def.name}${bonus.note}`,
    text: `${d.name} defends with ${defence.def.name} ${defence.level} vs ${attackLevel}: ${roll}${bonus.note}`,
    roll,
    ceiling: f.ceiling,
    level: defence.level,
    success,
    luckable: false,
    opponentId: a.id,
  });

  for (const x of extras) {
    if (success || locked) break;
    const g = fate(rng, x.level, attackLevel);
    const before = roll;
    if (g.success) roll = Math.max(1, roll - g.roll);
    const saved = roll <= defence.level;
    logRoll(ctx, {
      creatureId: d.id,
      skillId: x.def.id,
      kind: 'defend',
      description: `${d.name}'s ${x.def.name} backs up the defence`,
      text: `${d.name}'s ${x.def.name} ${x.level} vs ${attackLevel}: ${g.roll}${g.success ? `, the ${before} becomes ${roll}` : ''}`,
      roll: g.roll,
      ceiling: g.ceiling,
      level: x.level,
      success: g.success,
      opponentId: a.id,
    });
    if (saved) {
      success = true;
      ctx.db.rollLog.id.update({ ...ctx.db.rollLog.id.find(row.id)!, roll, success: true });
    }
    awardXp(ctx, d.id, x.def.id, x.act, { success: saved ? 1 : 0, attack: attackLevel }, a.id);
  }

  if (success) {
    notifyCreature(ctx, a.id, `${d.name} defended. ${def.name} misses.`);
    awardAttackXp(ctx, req, 0, false);
    return 'defended';
  }
  if (!locked && offerAttackLuck(ctx, req, row.id, 'defend', 'defence')) return 'defence failed';
  return afterDefence(ctx, req, 0);
}

/** The attacker's XP for one target, once it's resolved. */
function awardAttackXp(ctx: Ctx, req: AttackRef, damage: number, hit: boolean) {
  const act = actionOf(ctx, req.skillId, req.action);
  if (!act || xpTiming(act) !== 'attack') return;
  awardXp(ctx, req.actorId, req.skillId, act, { damage, success: hit ? 1 : 0, attack: skillLevel(ctx, req.actorId, req.skillId) }, req.targetId);
}

/** Does a resist or immune hook answer this attack? Either half of "magic (fire)" matches. */
function matches(step: { type: string; sub: string } | undefined, element: string) {
  return !!step && (element === step.type || (!!step.sub && element === step.sub));
}

/** The skills of a creature with a hook matching the attack. */
function hooksFor(ctx: Ctx, creatureId: bigint, kind: 'resist' | 'immune', step: { type: string; sub: string } | undefined) {
  if (!step) return [];
  const seen = new Set<bigint>();
  const out = [];
  for (const el of [step.type, step.sub].filter(Boolean)) {
    for (const s of hookSkills(ctx, creatureId, kind, el)) {
      if (seen.has(s.def.id)) continue;
      seen.add(s.def.id);
      out.push(s);
    }
  }
  return out;
}

/** Queue a named resistance for a creature whose Resistance halved a hit, unless it has one or one is queued. */
function earnNamedResistance(ctx: Ctx, creatureId: bigint, step: { type: string; sub: string }) {
  if (hooksFor(ctx, creatureId, 'resist', step).length) return;
  const def = [...ctx.db.skillDef.iter()].find(s => specOf(ctx, s).hooks.some(h => h.kind === 'resist' && matches(step, h.element)));
  if (!def) return;
  const queued = [...ctx.db.queuedEvent.iter()].some(e => e.kind === 'grant_skill' && e.creatureId === creatureId && e.defId === def.id);
  if (queued) return;
  ctx.db.queuedEvent.insert({
    id: 0n,
    seq: nextSeq(ctx),
    kind: 'grant_skill',
    creatureId,
    otherId: 0n,
    defId: def.id,
    amount: 1,
    text: 'Resistance halved a hit',
    encounterId: 0n,
    queuedAt: ctx.timestamp,
  });
}

/** Steps 2 to 4, starting from immunity number `from`. */
function afterDefence(ctx: Ctx, req: AttackRef, from: number): string {
  const a = getCreature(ctx, req.actorId);
  const d = getCreature(ctx, req.targetId);
  const def = ctx.db.skillDef.id.find(req.skillId);
  if (!def) throw new SenderError('That skill no longer exists.');
  const attackLevel = skillLevel(ctx, a.id, def.id);
  const rng = rngOf(ctx);
  const step = attackStep(ctx, def.id, req.action);

  // 2. Immunity: each one Fated against the attack. A success negates it.
  const immunities = hooksFor(ctx, d.id, 'immune', step);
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
      awardAttackXp(ctx, req, 0, false);
      return 'immune';
    }
    if (offerAttackLuck(ctx, req, row.id, `immune:${i}`, s.name)) return 'immunity failed';
  }

  // 3. Damage: the attack's dice.
  const raw = step ? Math.max(0, rollSpecDice(ctx, step.roll, varsFor(ctx, a.id, attackLevel))) : rollDice(rng, 1, attackLevel);

  // 4. Resistance: base Resistance, then each matching named resistance, each on what's left.
  const layers: Array<{ name: string; skillId: bigint; level: number }> = [
    { name: statByRole(ctx, 'resistance')?.name ?? 'Resistance', skillId: 0n, level: statLevelByRole(ctx, d.id, 'resistance') },
  ];
  for (const r of hooksFor(ctx, d.id, 'resist', step)) layers.push({ name: r.def.name, skillId: r.def.id, level: r.level });
  let damage = raw;
  const parts: string[] = [];
  for (const layer of layers) {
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
    const absorbed = damage - res.damage;
    if (layer.skillId !== 0n) {
      const rd = ctx.db.skillDef.id.find(layer.skillId);
      const act = rd ? actionsOf(specOf(ctx, rd))[0] : undefined;
      recordUse(ctx, d.id, layer.skillId, act?.xp === undefined);
      awardXp(ctx, d.id, layer.skillId, act, { absorbed, fraction: res.fraction, damage }, a.id);
    } else if (step && res.fraction <= 0.5) {
      earnNamedResistance(ctx, d.id, step);
    }
    parts.push(`${layer.name} ${Math.round(res.fraction * 100)}%`);
    damage = res.damage;
  }
  takeDamage(ctx, d.id, damage);
  const msg = `${a.name}'s ${def.name} hits ${d.name} for ${dmg(damage)} (${raw} rolled; ${parts.join(', ')} through).`;
  notifyCreature(ctx, a.id, msg);
  notifyCreature(ctx, d.id, msg);
  awardAttackXp(ctx, req, damage, true);
  return 'hit';
}

/** The answer to a Luck pop-up during an attack. */
function resolveAttackLuck(ctx: Ctx, req: { actorId: bigint; targetId: bigint; skillId: bigint; rollId: bigint; note: string }, useIt: boolean): string {
  const [stage, attackerId, action] = req.note.split('|');
  // A Luck request's actor is the one with the Luck: the defender.
  const ref: AttackRef = { actorId: BigInt(attackerId), targetId: req.actorId, skillId: req.skillId, action: action ?? '' };
  const saved = useIt ? applyLuck(ctx, req.rollId) : false;
  const a = getCreature(ctx, ref.actorId);
  const d = getCreature(ctx, ref.targetId);
  const name = ctx.db.skillDef.id.find(ref.skillId)?.name ?? 'attack';
  if (stage === 'defend') {
    if (saved) {
      notifyCreature(ctx, a.id, `${d.name} defended. ${name} misses.`);
      awardAttackXp(ctx, ref, 0, false);
      return 'defended';
    }
    return afterDefence(ctx, ref, 0);
  }
  const i = Number(stage.split(':')[1] ?? 0);
  if (saved) {
    notifyCreature(ctx, a.id, `${d.name} is immune. ${name} does nothing.`);
    awardAttackXp(ctx, ref, 0, false);
    return 'immune';
  }
  return afterDefence(ctx, ref, i + 1);
}

// ---------------------------------------------------------------------------
// Appraisal, Scrutinise and Insight
// ---------------------------------------------------------------------------

/** What a creature's sheet shows, section by section. */
function snapshotOf(ctx: Ctx, targetId: bigint, sections: Set<string>, fineGrained: boolean) {
  const c = getCreature(ctx, targetId);
  const round = (xp: number) => (fineGrained ? Math.round(xp * 1000) / 1000 : Math.round(xp));
  const snap: Record<string, unknown> = {};
  if (sections.has('basics')) snap.basics = { name: c.name, species: c.species, age: c.age, className: c.className };
  if (sections.has('level')) snap.level = c.level;
  if (sections.has('titles')) snap.titles = c.titles;
  if (sections.has('pools')) {
    snap.pools = { hp: c.hp, maxHp: c.maxHp, mp: c.mp, maxMp: c.maxMp, stamina: c.stamina, maxStamina: c.maxStamina };
  }
  if (sections.has('bars') && !sections.has('pools')) {
    const frac = (v: number, max: number) => (max > 0 ? Math.max(0, Math.min(1, v / max)) : 0);
    snap.bars = { hp: frac(c.hp, c.maxHp), mp: frac(c.mp, c.maxMp), stamina: frac(c.stamina, c.maxStamina) };
  }
  if (sections.has('stats')) {
    snap.stats = [...ctx.db.creatureStat.byCreature.filter(targetId)].map(r => ({
      name: ctx.db.statDef.id.find(r.statId)?.name ?? '?',
      level: r.level,
      ...(sections.has('xp') ? { xp: round(r.xp) } : {}),
    }));
  }
  const skills = [...ctx.db.creatureSkill.byCreature.filter(targetId)].map(r => {
    const def = ctx.db.skillDef.id.find(r.skillId);
    const active = def ? actionsOf(specOf(ctx, def)).some(a => a.onUse.length > 0) : false;
    return { active, name: def?.name ?? '?', level: r.level, ...(sections.has('xp') ? { xp: round(r.xp) } : {}) };
  });
  if (sections.has('actions')) snap.actions = skills.filter(s => s.active).map(({ active: _, ...s }) => s);
  if (sections.has('skills')) snap.skills = skills.filter(s => !s.active).map(({ active: _, ...s }) => s);
  if (sections.has('items')) snap.items = [];
  return JSON.stringify(snap);
}

/**
 * Show the viewer part of a creature's sheet. `shared` is what the target
 * chose to share (Revealed). `forced` shows every section in `show` whatever
 * they shared (Perceived), after a Fate the viewer won.
 */
function resolveAppraisal(
  ctx: Ctx,
  viewerId: bigint,
  targetId: bigint,
  skillId: bigint,
  show: string[],
  shared: string[],
  forced: boolean,
  covert: boolean,
  /** Who pressed the button: sees the result if the viewer creature has no owner (the SM's creatures). */
  requester: Identity,
  state: RunState,
  /** Seen though nothing was shared (on_refuse). */
  apparent: string[] = []
) {
  const v = getCreature(ctx, viewerId);
  const tgt = getCreature(ctx, targetId);
  const def = ctx.db.skillDef.id.find(skillId)!;
  const revealed = forced ? [] : show.filter(s => shared.includes(s));
  const perceived = forced ? show : revealed.length === 0 ? apparent : [];
  const fineGrained = show.includes('xp') && creatureCan(ctx, viewerId, 'entity.xp.fractions');
  const viewer = v.owner ?? requester;
  ctx.db.appraisal.insert({
    id: 0n,
    viewer,
    viewerCreatureId: viewerId,
    targetId,
    skillName: def.name,
    roll: state.roll ?? 0,
    ceiling: state.ceiling ?? 0,
    success: forced || revealed.length > 0,
    revealed,
    perceived,
    fineGrained,
    snapshot: snapshotOf(ctx, targetId, new Set([...revealed, ...perceived]), fineGrained),
    createdAt: ctx.timestamp,
  });
  const got = [...revealed, ...perceived];
  notify(ctx, viewer, `${def.name} on ${tgt.name}: ${got.length ? `you see ${got.join(', ')}` : 'they share nothing'}.`);
  if (!covert && !forced) notifyCreature(ctx, targetId, `${v.name} looked at ${tgt.name} with ${def.name}.`);
}

// ---------------------------------------------------------------------------
// Answering requests
// ---------------------------------------------------------------------------

/**
 * Answer a pop-up. Appraisal: yes, no or choose (with sections). Action:
 * accept, decline or fate (with a target level). Challenge: roll (with a
 * target level). Attack: defend (sections = defence skill ids) or take.
 * Luck: luck or no. Link: yes or no.
 */
export const respondRequest = spacetimedb.reducer(
  { requestId: t.u64(), response: t.string(), sections: t.array(t.string()), targetLevel: t.u32() },
  (ctx, { requestId, response, sections, targetLevel }) => {
    const req = ctx.db.request.id.find(requestId);
    if (!req) throw new SenderError('No such request.');
    if (req.status !== 'pending') throw new SenderError('That has already been answered.');
    const smOnly = req.kind === 'action' || req.kind === 'fate' || req.kind === 'challenge';
    const answerer = req.kind === 'luck' ? req.actorId : req.targetId;
    const mine =
      req.responder.isEqual(ctx.sender) ||
      (isSm(ctx) && isSm(ctx, req.responder)) ||
      (!smOnly && canControl(ctx, answerer));
    if (!mine) throw new SenderError("That request isn't yours to answer.");
    // Close it first: answering can raise the next pop-up.
    ctx.db.request.id.update({ ...req, status: 'done' });
    for (const n of [...ctx.db.notification.iter()]) if (n.requestId === requestId) ctx.db.notification.id.delete(n.id);

    let result = response;
    if (req.kind === 'fate') {
      if (response === 'roll') {
        doFateRoll(ctx, req.actorId, req.skillId, req.statId, targetLevel, req.targetId, req.note, req.rollId);
        result = `challenge ${targetLevel}`;
      } else {
        if (req.rollId !== 0n) ctx.db.rollLog.id.delete(req.rollId);
        notifyCreature(ctx, req.actorId, `The System Master says no roll needed: ${req.text}`);
      }
    } else if (req.kind === 'challenge') {
      const run = ctx.db.skillRun.id.find(req.runId);
      if (run) {
        if (response === 'roll') {
          const f = actionOf(ctx, run.skillId, run.action)?.onUse[run.step];
          const r = rollRunFate(ctx, run, Math.max(1, targetLevel), f?.kind === 'fate' && f.covert);
          if (r !== 'wait') resumeRun(ctx, run.id, r);
          result = `challenge ${targetLevel}`;
        } else {
          notifyCreature(ctx, run.creatureId, `The System Master says no roll needed: ${req.text}`);
          const data = dataOf(run);
          data.state.success = 1;
          saveRun(ctx, run, data);
          resumeRun(ctx, run.id, 'next');
        }
      }
    } else if (req.kind === 'appraisal') {
      const run = req.runId !== 0n ? ctx.db.skillRun.id.find(req.runId) : undefined;
      const show = run ? dataOf(run).show : ['basics'];
      const shared = response === 'yes' ? show : response === 'choose' ? sections : [];
      // Refused outright: what's apparent anyway (bars: pools without numbers).
      const apparent = shared.length === 0 && run ? (dataOf(run).onRefuse ?? []) : [];
      resolveAppraisal(ctx, req.actorId, req.targetId, req.skillId, show, shared, false, false, req.requester, run ? dataOf(run).state : {}, apparent);
      result = response === 'choose' ? `shared ${shared.join(', ') || 'nothing'}` : response;
      if (run) resumeRun(ctx, run.id, 'next');
    } else if (req.kind === 'link') {
      const run = ctx.db.skillRun.id.find(req.runId);
      const a = getCreature(ctx, req.actorId);
      const b = getCreature(ctx, req.targetId);
      if (response === 'yes') openChannel(ctx, a, b, ctx.db.skillDef.id.find(req.skillId)?.name ?? 'Mind link', 0, true);
      else notifyCreature(ctx, a.id, `${b.name} refuses the mind link.`);
      if (run) resumeRun(ctx, run.id, response === 'yes' ? 'next' : 'end');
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
      const ref: AttackRef = { actorId: req.actorId, targetId: req.targetId, skillId: req.skillId, action: req.note };
      result = response === 'defend' ? defendStep(ctx, ref, sections.map(s => BigInt(s))) : afterDefence(ctx, ref, 0);
    } else if (req.kind === 'luck') {
      if (req.runId !== 0n) {
        const saved = response === 'luck' ? applyLuck(ctx, req.rollId) : false;
        const run = ctx.db.skillRun.id.find(req.runId);
        if (run) {
          const data = dataOf(run);
          data.state.success = saved ? 1 : 0;
          saveRun(ctx, run, data);
          resumeRun(ctx, run.id, saved ? 'next' : 'fail');
        }
        result = saved ? 'saved' : 'failed';
      } else {
        result = resolveAttackLuck(ctx, req, response === 'luck');
      }
    }
    const now = ctx.db.request.id.find(requestId);
    if (now) ctx.db.request.id.update({ ...now, result });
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

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

const DAY_MICROS = 86_400_000_000;

/** How stale an entry is for a creature: 1, plus staleness_per_day for each day since it was last recalled. */
function stalenessOf(ctx: Ctx, creatureId: bigint, key: string) {
  const row = [...ctx.db.knowledgeSeen.byCreature.filter(creatureId)].find(r => r.key === key);
  if (!row) return { row, staleness: 1 };
  const days = Number(ctx.timestamp.microsSinceUnixEpoch - row.openedAt.microsSinceUnixEpoch) / DAY_MICROS;
  return { row, staleness: 1 + Math.floor(Math.max(0, days) * getSetting(ctx, 'staleness_per_day')) };
}

/**
 * Open a knowledge entry. Memory is Fated against its staleness; a success
 * shows it and resets the staleness. Perfect Recall always succeeds.
 */
export const recallKnowledge = spacetimedb.reducer({ creatureId: t.u64(), key: t.string() }, (ctx, { creatureId, key }) => {
  const c = requireControl(ctx, creatureId);
  if (!key.trim()) throw new SenderError('Nothing to open.');
  const { row, staleness } = stalenessOf(ctx, creatureId, key);
  const memory = bestHook(ctx, creatureId, 'memory');
  let recalled = true;
  if (staleness > 1 && !bestHook(ctx, creatureId, 'recall') && !memory) recalled = false;
  else if (staleness > 1 && memory && !bestHook(ctx, creatureId, 'recall')) {
    const f = fate(rngOf(ctx), memory.level, staleness);
    const locked = takeDisadvantage(ctx, creatureId);
    recalled = !locked && f.success;
    logRoll(ctx, {
      creatureId,
      skillId: memory.def.id,
      kind: 'insight',
      locked,
      description: `${c.name} tries to remember`,
      text: `${c.name}'s ${memory.def.name} ${memory.level} vs staleness ${staleness}: ${f.roll}`,
      roll: f.roll,
      ceiling: f.ceiling,
      level: memory.level,
      success: recalled,
    });
    if (recalled) {
      const act = actionsOf(specOf(ctx, memory.def))[0];
      awardXp(ctx, creatureId, memory.def.id, act, { success: 1, staleness });
    }
  }
  const now = ctx.timestamp;
  if (row) ctx.db.knowledgeSeen.id.update({ ...row, openedAt: recalled ? now : row.openedAt, recalled, checkedAt: now });
  else ctx.db.knowledgeSeen.insert({ id: 0n, creatureId, key, openedAt: now, recalled, checkedAt: now });
});
