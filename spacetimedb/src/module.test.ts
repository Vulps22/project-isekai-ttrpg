import { describe, expect, it } from 'vitest';
import { ConnectionId } from 'spacetimedb';
import { createModuleTestHarness, TestAuth } from 'spacetimedb/server/test-utils';
import spacetimedb, * as mod from './index';
import { killXp } from './rules/rules';

function auth(sub: string, n: bigint) {
  return TestAuth.fromJwtPayload(JSON.stringify({ iss: 'test', sub }), new ConnectionId(n));
}

/** A table with an SM (Vulps) and a player (Robert) who has a character. */
function setup(seed = 1) {
  const test = createModuleTestHarness(spacetimedb, mod, { rngSeed: seed });
  const sm = auth('vulps', 1n);
  const pl = auth('robert', 2n);
  test.withReducerTx(TestAuth.internal(), ctx => mod.init(ctx, {}));
  test.withReducerTx(sm, ctx => mod.join(ctx, { name: 'Vulps' }));
  test.withReducerTx(sm, ctx => mod.claimSm(ctx, {}));
  test.withReducerTx(pl, ctx => mod.join(ctx, { name: 'Robert' }));
  test.withReducerTx(pl, ctx =>
    mod.createCharacter(ctx, { name: 'Robert', species: 'Human', age: '20', className: 'Rogue', tokenUrl: '' })
  );
  const robert = [...test.db.creature.iter()].find(c => c.name === 'Robert')!;
  // Look definitions up once, outside any transaction: reading test.db inside
  // withReducerTx deadlocks the harness.
  const skills = new Map([...test.db.skillDef.iter()].map(s => [s.name, s]));
  const stats = new Map([...test.db.statDef.iter()].map(s => [s.name, s]));
  const skill = (name: string) => skills.get(name)!;
  const stat = (name: string) => stats.get(name)!;
  return { test, sm, pl, robert, skill, stat };
}

describe('module', () => {
  it('seeds the doc stats, skills and settings', () => {
    const { test, robert, skill } = setup();
    expect(test.db.statDef.count()).toBe(9n);
    expect(skill('Reaction')).toBeTruthy();
    expect(test.db.setting.key.find('xp_growth')?.value).toBeCloseTo(0.11);
    // New characters start every stat at level 1 with the starter skills.
    expect([...test.db.creatureStat.byCreature.filter(robert.id)]).toHaveLength(9);
    const starters = [...test.db.creatureSkill.byCreature.filter(robert.id)].length;
    expect(starters).toBe([...test.db.skillDef.iter()].filter(s => s.starter).length);
  });

  it('only lets one person claim SM, and blocks players from SM actions', () => {
    const { test, pl } = setup();
    expect(() => test.withReducerTx(pl, ctx => mod.claimSm(ctx, {}))).toThrow(/already has/);
    expect(() =>
      test.withReducerTx(pl, ctx => mod.generateCreature(ctx, { name: '', species: 'Goblin', level: 5, skillIds: [] }))
    ).toThrow(/System Master/);
  });

  it('generates a level 5 goblin', () => {
    const { test, sm } = setup();
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 5, skillIds: [] }));
    const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
    expect(grub.level).toBe(5);
    expect(grub.owner).toBeUndefined();
  });

  it('holds queued changes until push, then splits kill XP by use', () => {
    const { test, sm, pl, robert, skill } = setup();
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 10, skillIds: [] }));
    const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
    test.withReducerTx(sm, ctx => mod.startEncounter(ctx, { name: 'Ambush', creatureIds: [robert.id, grub.id] }));
    const enc = [...test.db.encounter.iter()][0];

    // Robert presses Running 5 times and Reaction once (AP topped up each time).
    const press = (name: string) => {
      const c = test.db.creature.id.find(robert.id)!;
      test.withReducerTx(sm, ctx =>
        mod.setPools(ctx, { creatureId: c.id, hp: c.hp, maxHp: c.maxHp, mp: c.mp, maxMp: c.maxMp, stamina: 99, maxStamina: 99, ap: 99, alive: true })
      );
      test.withReducerTx(pl, ctx => mod.useSkill(ctx, { creatureId: robert.id, skillId: skill(name).id, targetId: 0n, note: '' }));
    };
    for (let i = 0; i < 5; i++) press('Running');
    press('Luck');
    expect([...test.db.actionLog.byEncounterCreature.filter([enc.id, robert.id])]).toHaveLength(6);

    test.withReducerTx(sm, ctx => mod.recordKill(ctx, { killerId: robert.id, victimId: grub.id }));
    // Queued, not applied.
    const running = () => [...test.db.creatureSkill.byCreatureSkill.filter([robert.id, skill('Running').id])][0];
    expect(running().xp).toBe(0);
    expect(test.db.queuedEvent.count()).toBe(1n);

    test.withReducerTx(sm, ctx => mod.endEncounter(ctx, { encounterId: enc.id }));
    expect(test.db.queuedEvent.count()).toBe(0n);
    const total = killXp(1, 10);
    expect(running().xp).toBeCloseTo((total * 5) / 6);
    const luck = [...test.db.creatureSkill.byCreatureSkill.filter([robert.id, skill('Luck').id])][0];
    expect(luck.xp).toBeCloseTo(total / 6);
    // Running feeds Agility, so Agility got Running's share.
    expect(test.db.creature.id.find(grub.id)!.alive).toBe(false);
  });

  it('resolves an attack the defender chooses to take', () => {
    const { test, sm, pl, robert, skill } = setup(3);
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Ogre', species: 'Ogre', level: 30, skillIds: [skill('Sword').id] }));
    const ogre = [...test.db.creature.iter()].find(c => c.name === 'Ogre')!;
    test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: ogre.id, skillId: skill('Sword').id, targetId: robert.id, note: '' }));
    const req = [...test.db.request.iter()].find(r => r.kind === 'attack')!;
    expect(req.status).toBe('pending');
    // The pop-up goes to Robert's player.
    expect([...test.db.notification.iter()].some(n => n.requestId === req.id)).toBe(true);
    test.withReducerTx(pl, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'take', sections: [], targetLevel: 0 }));
    const after = test.db.request.id.find(req.id)!;
    expect(after.status).toBe('done');
    // Robert's Resistance is 1, so a sword of any level lands for full damage.
    expect(after.result).toBe('hit');
    expect(test.db.creature.id.find(robert.id)!.hp).toBeLessThan(10);
  });

  it('runs Appraisal with permission: decline shares nothing but Fate still runs', () => {
    const { test, sm, pl, robert, skill } = setup();
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 3, skillIds: [] }));
    const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
    test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: grub.id, skillId: skill('Appraisal').id, targetId: robert.id, note: '' }));
    const req = [...test.db.request.iter()].find(r => r.kind === 'appraisal')!;
    test.withReducerTx(pl, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'no', sections: [], targetLevel: 0 }));
    const a = [...test.db.appraisal.iter()][0];
    expect(a.revealed).toEqual([]);
    // Robert's Obscurity is 1: Fate 1..1 always beats it, so Grub perceives everything Appraisal allows.
    expect(a.success).toBe(true);
    expect(a.perceived).toEqual(['basics', 'stats']);
    expect(JSON.parse(a.snapshot).skills).toBeUndefined();
    expect(JSON.parse(a.snapshot).pools).toBeUndefined();
  });

  it('lets Luck rescue a failed roll, and SM disadvantage fail the next', () => {
    for (let seed = 1; seed < 40; seed++) {
      const { test, sm, pl, robert, skill } = setup(seed);
      // Give Robert Lockpicking 5 and Luck 20 directly.
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: skill('Lockpicking').id, amount: 5, text: '', applyNow: true }));
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'set_skill_level', creatureId: robert.id, otherId: 0n, defId: skill('Luck').id, amount: 20, text: '', applyNow: true }));
      test.withReducerTx(sm, ctx => mod.fateRoll(ctx, { creatureId: robert.id, skillId: skill('Lockpicking').id, statId: 0n, targetLevel: 8, opponentId: 0n, note: '' }));
      const roll = [...test.db.rollLog.iter()].find(r => r.kind === 'fate')!;
      expect(roll.level).toBe(5);
      if (roll.success) continue;
      test.withReducerTx(pl, ctx => mod.useLuck(ctx, { rollId: roll.id }));
      const after = test.db.rollLog.id.find(roll.id)!;
      if (!after.success) continue;
      expect(after.roll).toBeLessThanOrEqual(5);
      // Disadvantage: the next roll fails outright, can't be Lucked, and is used up.
      test.withReducerTx(sm, ctx => mod.setDisadvantage(ctx, { creatureId: robert.id, on: true }));
      test.withReducerTx(sm, ctx => mod.fateRoll(ctx, { creatureId: robert.id, skillId: skill('Lockpicking').id, statId: 0n, targetLevel: 1, opponentId: 0n, note: '' }));
      const locked = [...test.db.rollLog.iter()].filter(r => r.kind === 'fate').sort((a, b) => Number(b.id - a.id))[0];
      expect(locked.success).toBe(false);
      expect(locked.locked).toBe(true);
      expect(test.db.creature.id.find(robert.id)!.disadvantage).toBe(false);
      expect(() => test.withReducerTx(pl, ctx => mod.useLuck(ctx, { rollId: locked.id }))).toThrow(/locked/);
      return;
    }
    throw new Error('No seed produced a rescued roll');
  });

  it('flat Fate rolls wait spinning for the SM to set the challenge', () => {
    const { test, sm, pl, robert, skill } = setup();
    test.withReducerTx(pl, ctx => mod.askFate(ctx, { creatureId: robert.id, skillId: skill('Running').id, statId: 0n, note: 'over the wall' }));
    const pending = [...test.db.rollLog.iter()].find(r => r.pending)!;
    expect(pending.description).toContain('over the wall');
    const req = [...test.db.request.iter()].find(r => r.kind === 'fate')!;
    expect(req.rollId).toBe(pending.id);
    // Players can't skip the SM by picking their own challenge.
    expect(() =>
      test.withReducerTx(pl, ctx => mod.fateRoll(ctx, { creatureId: robert.id, skillId: skill('Running').id, statId: 0n, targetLevel: 1, opponentId: 0n, note: '' }))
    ).toThrow(/System Master/);
    test.withReducerTx(sm, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'roll', sections: [], targetLevel: 1 }));
    const done = test.db.rollLog.id.find(pending.id)!;
    expect(done.pending).toBe(false);
    expect(done.ceiling).toBe(1);
    expect(done.success).toBe(true);
    expect([...test.db.rollLog.iter()].length).toBe(1);
  });

  it('queues a grant before skill XP for a skill the creature lacks', () => {
    const { test, sm, robert, skill } = setup();
    test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'award_skill_xp', creatureId: robert.id, otherId: 0n, defId: skill('Sword').id, amount: 50, text: '', applyNow: false }));
    const queued = [...test.db.queuedEvent.iter()].sort((a, b) => Number(a.seq - b.seq)).map(q => q.kind);
    expect(queued).toEqual(['grant_skill', 'award_skill_xp']);
    // A second award doesn't add a second grant.
    test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'award_skill_xp', creatureId: robert.id, otherId: 0n, defId: skill('Sword').id, amount: 5, text: '', applyNow: false }));
    expect([...test.db.queuedEvent.iter()].filter(q => q.kind === 'grant_skill').length).toBe(1);
  });

  it('keeps notes private to their author and lets them delete', () => {
    const { test, sm, pl } = setup();
    test.withReducerTx(pl, ctx => mod.createNote(ctx, { title: '  ', body: 'Dumbledoor owes me 5 gold\nAsk later' }));
    const n = [...test.db.note.iter()][0];
    expect(n.title).toBe('Dumbledoor owes me 5 gold');
    expect(() => test.withReducerTx(pl, ctx => mod.createNote(ctx, { title: '', body: '' }))).toThrow();
    test.withReducerTx(sm, ctx => mod.deleteNote(ctx, { noteId: n.id }));
    expect([...test.db.note.iter()].length).toBe(0);
  });

  it('regenerates pools by Recovery when the round wraps', () => {
    const { test, sm, robert } = setup();
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 3, skillIds: [] }));
    const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
    test.withReducerTx(sm, ctx => mod.startEncounter(ctx, { name: 'Fight', creatureIds: [robert.id, grub.id] }));
    const enc = [...test.db.encounter.iter()][0];
    const r = test.db.creature.id.find(robert.id)!;
    test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: r.id, hp: 5, maxHp: 10, mp: 10, maxMp: 10, stamina: 10, maxStamina: 10, ap: 0, alive: true }));
    test.withReducerTx(sm, ctx => mod.nextTurn(ctx, { encounterId: enc.id }));
    test.withReducerTx(sm, ctx => mod.nextTurn(ctx, { encounterId: enc.id }));
    expect(test.db.encounter.id.find(enc.id)!.round).toBe(2);
    expect(test.db.creature.id.find(robert.id)!.hp).toBe(6);
    expect(test.db.creature.id.find(robert.id)!.ap).toBe(1);
  });
});
