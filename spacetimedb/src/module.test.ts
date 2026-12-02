import { describe, expect, it } from 'vitest';
import { ConnectionId, Timestamp } from 'spacetimedb';
import { createModuleTestHarness, TestAuth } from 'spacetimedb/server/test-utils';
import spacetimedb, * as mod from './index';
import { killXp } from './rules/rules';
import { seedDefaults } from './seed';
import { parseSkillYaml } from './skills/spec';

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
  // Everyone starts in the first scene (id 1).
  for (const p of [...test.db.player.iter()]) {
    test.withReducerTx(sm, ctx => mod.sendToScene(ctx, { identity: p.identity, sceneId: 1n }));
  }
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

    // Robert presses Running 5 times and Punch once (AP topped up each time).
    const press = (name: string, targetId = 0n) => {
      const c = test.db.creature.id.find(robert.id)!;
      test.withReducerTx(sm, ctx =>
        mod.setPools(ctx, { creatureId: c.id, hp: c.hp, maxHp: c.maxHp, mp: c.mp, maxMp: c.maxMp, stamina: 99, maxStamina: 99, ap: 99, alive: true })
      );
      test.withReducerTx(pl, ctx => mod.useSkill(ctx, { creatureId: robert.id, skillId: skill(name).id, action: '', choices: [], targetId, note: '' }));
    };
    for (let i = 0; i < 5; i++) press('Running');
    press('Punch', grub.id);
    expect([...test.db.actionLog.byEncounterCreature.filter([enc.id, robert.id])]).toHaveLength(6);

    test.withReducerTx(sm, ctx => mod.recordKill(ctx, { killerId: robert.id, victimId: grub.id }));
    // Queued, not applied.
    const running = () => [...test.db.creatureSkill.byCreatureSkill.filter([robert.id, skill('Running').id])][0];
    expect(running().xp).toBe(0);
    expect([...test.db.queuedEvent.iter()].filter(e => e.kind === 'kill')).toHaveLength(1);

    test.withReducerTx(sm, ctx => mod.endEncounter(ctx, { encounterId: enc.id }));
    expect(test.db.queuedEvent.count()).toBe(0n);
    const total = killXp(1, 10);
    expect(running().xp).toBeCloseTo((total * 5) / 6);
    const punch = [...test.db.creatureSkill.byCreatureSkill.filter([robert.id, skill('Punch').id])][0];
    expect(punch.xp).toBeCloseTo(total / 6);
    // Running feeds Agility, so Agility got Running's share.
    expect(test.db.creature.id.find(grub.id)!.alive).toBe(false);
  });

  it('keeps the tokens of each scene apart and shows players only their own scene', () => {
    const { test, sm, pl, robert } = setup();
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 1, skillIds: [] }));
    const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
    test.withReducerTx(sm, ctx => mod.createScene(ctx, { name: 'Cellar', imageUrl: '' }));
    const cellar = [...test.db.scene.iter()].find(s => s.name === 'Cellar')!;
    expect(cellar.metresPerSquare).toBe(1.5);
    for (const sceneId of [1n, cellar.id]) {
      test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId, creatureId: grub.id, x: 25, y: 25 }));
      test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId, creatureId: robert.id, x: 75, y: 25 }));
    }
    test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId: cellar.id, creatureId: grub.id, x: 225, y: 225 }));
    const tokens = (sceneId: bigint) => [...test.db.sceneToken.byScene.filter(sceneId)];
    expect(tokens(1n).find(t => t.creatureId === grub.id)!.x).toBe(25);
    expect(tokens(cellar.id).find(t => t.creatureId === grub.id)!.x).toBe(225);

    // Robert's player is in the first scene: they move there, not in the Cellar.
    test.withReducerTx(pl, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 125, y: 25 }));
    expect(() => test.withReducerTx(pl, ctx => mod.placeToken(ctx, { sceneId: cellar.id, creatureId: robert.id, x: 125, y: 25 }))).toThrow(/not in Cellar/);
    const look = () => {
      const v = test.viewContext(pl) as any;
      return {
        scenes: (mod.visibleScenes as any)(v) as Array<{ name: string }>,
        tokens: (mod.visibleSceneTokens as any)(v) as Array<{ sceneId: bigint }>,
      };
    };
    expect(look().scenes.map(s => s.name)).toEqual(['Map']);
    expect(look().tokens.every(t => t.sceneId === 1n)).toBe(true);

    const robertsPlayer = [...test.db.player.iter()].find(p => p.name === 'Robert')!.identity;
    test.withReducerTx(sm, ctx => mod.sendToScene(ctx, { identity: robertsPlayer, sceneId: cellar.id }));
    expect(look().scenes.map(s => s.name)).toEqual(['Cellar']);
    expect(() => test.withReducerTx(pl, ctx => mod.sendToScene(ctx, { identity: robertsPlayer, sceneId: 1n }))).toThrow();

    test.withReducerTx(sm, ctx => mod.deleteScene(ctx, { sceneId: cellar.id }));
    expect(tokens(cellar.id)).toHaveLength(0);
    expect(look().scenes).toHaveLength(0);
  });

  it('resolves an attack the defender chooses to take', () => {
    const { test, sm, pl, robert, skill } = setup(3);
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Ogre', species: 'Ogre', level: 30, skillIds: [skill('Swordcraft').id] }));
    const ogre = [...test.db.creature.iter()].find(c => c.name === 'Ogre')!;
    test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: ogre.id, skillId: skill('Swordcraft').id, action: '', choices: [], targetId: robert.id, note: '' }));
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

  it('offers Luck after a failed defence, and carries on to the hit when declined', () => {
    for (let seed = 1; seed < 20; seed++) {
      const { test, sm, pl, robert, skill } = setup(seed);
      test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Ogre', species: 'Ogre', level: 30, skillIds: [skill('Swordcraft').id] }));
      const ogre = [...test.db.creature.iter()].find(c => c.name === 'Ogre')!;
      // Luck 40 can always reach a success, so it's always offered.
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'set_skill_level', creatureId: robert.id, otherId: 0n, defId: skill('Luck').id, amount: 40, text: '', applyNow: true }));
      test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: ogre.id, skillId: skill('Swordcraft').id, action: '', choices: [], targetId: robert.id, note: '' }));
      const req = [...test.db.request.iter()].find(r => r.kind === 'attack')!;
      test.withReducerTx(pl, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'defend', sections: [], targetLevel: 0 }));
      if (test.db.request.id.find(req.id)!.result === 'defended') continue;
      expect(test.db.request.id.find(req.id)!.result).toBe('defence failed');
      const luckReq = [...test.db.request.iter()].find(r => r.kind === 'luck')!;
      expect(luckReq.note.split('|')[0]).toBe('defend');
      test.withReducerTx(pl, ctx => mod.respondRequest(ctx, { requestId: luckReq.id, response: 'take', sections: [], targetLevel: 0 }));
      expect(test.db.request.id.find(luckReq.id)!.result).toBe('hit');
      expect(test.db.creature.id.find(robert.id)!.hp).toBeLessThan(10);
      return;
    }
    throw new Error('No seed failed the defence');
  });

  it('stacks a matching named resistance on top of base Resistance', () => {
    const { test, sm, pl, robert, skill } = setup(4);
    test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: skill('Heat Resistance').id, amount: 5, text: '', applyNow: true }));
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Imp', species: 'Imp', level: 5, skillIds: [skill('Fireball').id] }));
    const imp = [...test.db.creature.iter()].find(c => c.name === 'Imp')!;
    test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: imp.id, hp: 10, maxHp: 10, mp: 999, maxMp: 999, stamina: 10, maxStamina: 10, ap: 0, alive: true }));
    test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: imp.id, skillId: skill('Fireball').id, action: '', choices: [], targetId: robert.id, note: '' }));
    const req = [...test.db.request.iter()].find(r => r.kind === 'attack' && r.targetId === robert.id)!;
    test.withReducerTx(pl, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'take', sections: [], targetLevel: 0 }));
    expect(test.db.request.id.find(req.id)!.result).toBe('hit');
    const layers = [...test.db.rollLog.iter()].filter(r => r.kind === 'resist').map(r => r.ceiling);
    expect(layers).toEqual([1, 5]);
  });

  it('queues use XP outside an encounter, one event per skill, until pushed', () => {
    const { test, sm, pl, robert, skill } = setup();
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 1, skillIds: [] }));
    const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
    for (let i = 0; i < 3; i++) {
      test.withReducerTx(pl, ctx => mod.useSkill(ctx, { creatureId: robert.id, skillId: skill('Punch').id, action: '', choices: [], targetId: grub.id, note: '' }));
    }
    const punch = () => [...test.db.creatureSkill.byCreatureSkill.filter([robert.id, skill('Punch').id])][0];
    expect(punch().xp).toBe(0);
    const queued = [...test.db.queuedEvent.iter()].filter(e => e.defId === skill('Punch').id);
    expect(queued).toHaveLength(1);
    expect(queued[0].amount).toBe(3);
    test.withReducerTx(sm, ctx => mod.pushQueue(ctx, {}));
    expect(punch().xp).toBe(3);
  });

  it('breaks a Speed tie with Reaction XP', () => {
    for (let seed = 1; seed < 6; seed++) {
      const { test, sm, robert, skill } = setup(seed);
      test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 1, skillIds: [] }));
      const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
      const reaction = skill('Reaction').id;
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'set_skill_level', creatureId: grub.id, otherId: 0n, defId: reaction, amount: 1, text: '', applyNow: true }));
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'award_skill_xp', creatureId: robert.id, otherId: 0n, defId: reaction, amount: 50, text: '', applyNow: true }));
      test.withReducerTx(sm, ctx => mod.startEncounter(ctx, { name: 'Tie', creatureIds: [grub.id, robert.id] }));
      const first = [...test.db.participant.iter()].find(p => p.order === 0)!;
      expect(first.creatureId).toBe(robert.id);
    }
  });

  it('runs Appraisal by consent: a decline shows only the pool bars', () => {
    const { test, sm, pl, robert, skill } = setup();
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 3, skillIds: [] }));
    const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
    test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: grub.id, skillId: skill('Appraisal').id, action: '', choices: [], targetId: robert.id, note: '' }));
    const req = [...test.db.request.iter()].find(r => r.kind === 'appraisal')!;
    test.withReducerTx(pl, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'no', sections: [], targetLevel: 0 }));
    const a = [...test.db.appraisal.iter()][0];
    expect(a.revealed).toEqual([]);
    expect(a.perceived).toEqual(['bars']);
    const snap = JSON.parse(a.snapshot);
    expect(Object.keys(snap)).toEqual(['bars']);
    expect(Object.keys(snap.bars)).toEqual(['hp', 'mp', 'stamina']);
    expect(snap.bars.hp).toBeGreaterThan(0);
    expect(snap.bars.hp).toBeLessThanOrEqual(1);
    expect(test.db.skillRun.count()).toBe(0n);
  });

  it('runs Scrutinise: the Appraisal step, then a Fate against Obscurity for the rest', () => {
    const { test, sm, pl, robert, skill } = setup();
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 3, skillIds: [skill('Scrutinise').id] }));
    const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
    test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: grub.id, skillId: skill('Scrutinise').id, action: '', choices: [], targetId: robert.id, note: '' }));
    const req = [...test.db.request.iter()].find(r => r.kind === 'appraisal')!;
    test.withReducerTx(pl, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'yes', sections: [], targetLevel: 0 }));
    const [first, second] = [...test.db.appraisal.iter()].sort((x, y) => Number(x.id - y.id));
    expect(first.revealed).toEqual(['basics']);
    // Robert's Obscurity is 1: Fate 1..1 always wins.
    expect(second.perceived).toEqual(['stats', 'pools', 'titles', 'level']);
    expect(JSON.parse(second.snapshot).skills).toBeUndefined();
    expect(test.db.skillRun.count()).toBe(0n);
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
    test.withReducerTx(pl, ctx => mod.askFate(ctx, { creatureId: robert.id, skillId: skill('Running').id, statId: 0n, opponentId: 0n, note: 'over the wall' }));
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
    test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'award_skill_xp', creatureId: robert.id, otherId: 0n, defId: skill('Swordcraft').id, amount: 50, text: '', applyNow: false }));
    const queued = [...test.db.queuedEvent.iter()].sort((a, b) => Number(a.seq - b.seq)).map(q => q.kind);
    expect(queued).toEqual(['grant_skill', 'award_skill_xp']);
    // A second award doesn't add a second grant.
    test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'award_skill_xp', creatureId: robert.id, otherId: 0n, defId: skill('Swordcraft').id, amount: 5, text: '', applyNow: false }));
    expect([...test.db.queuedEvent.iter()].filter(q => q.kind === 'grant_skill').length).toBe(1);
  });

  it('keeps notes with the creature that wrote them, and lets the SM delete them', () => {
    const { test, sm, pl, robert } = setup();
    test.withReducerTx(pl, ctx => mod.createNote(ctx, { creatureId: robert.id, title: '  ', body: 'Dumbledoor owes me 5 gold\nAsk later' }));
    const n = [...test.db.note.iter()][0];
    expect(n.title).toBe('Dumbledoor owes me 5 gold');
    expect(n.creatureId).toBe(robert.id);
    expect(() => test.withReducerTx(pl, ctx => mod.createNote(ctx, { creatureId: robert.id, title: '', body: '' }))).toThrow();
    expect(() => test.withReducerTx(pl, ctx => mod.createNote(ctx, { creatureId: 0n, title: 'x', body: '' }))).toThrow(/Pick the creature/);
    test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 3, skillIds: [] }));
    const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
    // Grub's note belongs to Grub, so Robert's player can't read it.
    test.withReducerTx(sm, ctx => mod.createNote(ctx, { creatureId: grub.id, title: 'Grub', body: 'shiny' }));
    const notes = () => ((mod.myNotes as any)(test.viewContext(pl)) as Array<{ title: string }>).map(x => x.title);
    expect(notes()).toEqual(['Dumbledoor owes me 5 gold']);
    test.withReducerTx(sm, ctx => mod.deleteNote(ctx, { noteId: n.id }));
    expect(notes()).toEqual([]);
  });

  it('gates each knowledgebase article on its own permission', () => {
    const { test, sm, pl, robert } = setup();
    const read = () => ((mod.myArticles as any)(test.viewContext(pl)) as Array<{ id: string }>).map(a => a.id);
    expect(read()).toContain('rules.luck');
    expect(read().length).toBe([...test.db.article.iter()].length);
    test.withReducerTx(sm, ctx => mod.saveLore(ctx, { id: '', title: 'The Old War', body: 'It was long.' }));
    expect(read()).not.toContain('lore.the_old_war');
    test.withReducerTx(sm, ctx => mod.createSkill(ctx, { input: { name: 'Scholar', description: '', starter: false, yaml: 'grants:\n  - knowledge.lore.the_old_war\nrevokes:\n  - knowledge.rules.luck\n' } }));
    const scholar = [...test.db.skillDef.iter()].find(s => s.name === 'Scholar')!;
    test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: scholar.id, amount: 1, text: '', applyNow: true }));
    expect(read()).toContain('lore.the_old_war');
    expect(read()).not.toContain('rules.luck');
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

  describe('skills as YAML', () => {
    it('starts characters with the senses, and converts every skill to YAML', () => {
      const { test, robert, skill } = setup();
      for (const name of ['Sight', 'Body', 'Memory', 'Appraisal']) {
        expect([...test.db.creatureSkill.byCreatureSkill.filter([robert.id, skill(name).id])]).toHaveLength(1);
      }
      for (const s of test.db.skillDef.iter()) expect(s.yaml.trim().length).toBeGreaterThan(0);
      expect(skill('Sight').yaml).toContain('table.map');
    });

    it('lets Paralysis stop a creature moving, and no Body stop it acting', () => {
      const { test, sm, pl, robert, skill } = setup();
      test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 0, y: 0 }));
      test.withReducerTx(pl, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 50, y: 0 }));
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: skill('Paralysis').id, amount: 1, text: '', applyNow: true }));
      expect(() => test.withReducerTx(pl, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 100, y: 0 }))).toThrow(/can't move/);
      expect([...test.db.sceneToken.byCreature.filter(robert.id)][0].x).toBe(50);
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'remove_skill', creatureId: robert.id, otherId: 0n, defId: skill('Body').id, amount: 0, text: '', applyNow: true }));
      expect(() => test.withReducerTx(pl, ctx => mod.useSkill(ctx, { creatureId: robert.id, skillId: skill('Running').id, action: '', choices: [], targetId: 0n, note: '' }))).toThrow(/can't act/);
    });

    it('spreads Fireball over the radius chosen, up to its level', () => {
      const { test, sm, skill } = setup();
      test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Mage', species: 'Elf', level: 5, skillIds: [skill('Fireball').id] }));
      const mage = [...test.db.creature.iter()].find(c => c.name === 'Mage')!;
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'set_skill_level', creatureId: mage.id, otherId: 0n, defId: skill('Fireball').id, amount: 5, text: '', applyNow: true }));
      for (const n of ['A', 'B', 'Far']) test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: n, species: 'Goblin', level: 1, skillIds: [] }));
      const by = (n: string) => [...test.db.creature.iter()].find(c => c.name === n)!;
      const place = (n: string, x: number) => { const id = by(n).id; test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: id, x, y: 0 })); };
      place('Mage', 0); place('A', 500); place('B', 550); place('Far', 800);
      const fire = (radius: number) => {
        const m = by('Mage');
        test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: m.id, hp: m.hp, maxHp: m.maxHp, mp: 999, maxMp: 999, stamina: m.stamina, maxStamina: m.maxStamina, ap: 99, alive: true }));
        const before = test.db.request.count();
        const aId = by('A').id;
        test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: m.id, skillId: skill('Fireball').id, action: '', choices: [radius], targetId: aId, note: '' }));
        return [...test.db.request.iter()].filter(r => r.kind === 'attack').slice(Number(before)).map(r => test.db.creature.id.find(r.targetId)!.name).sort();
      };
      // A square is 1.5 m. B is one square from A, Far six.
      expect(fire(0)).toEqual(['A']);
      expect(fire(3)).toEqual(['A', 'B']);
      // 1 MP per metre of radius.
      expect(by('Mage').mp).toBe(999 - 3);
      // No bigger than the Fireball level.
      expect(() => fire(6)).toThrow(/radius must be from 0 to 5/);
    });

    it('forms a permanent mind link, with consent, only the two ends can use', () => {
      const { test, sm, pl, robert, skill } = setup();
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: skill('Telepathy').id, amount: 1, text: '', applyNow: true }));
      test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 1, skillIds: [] }));
      const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
      test.withReducerTx(pl, ctx => mod.useSkill(ctx, { creatureId: robert.id, skillId: skill('Telepathy').id, action: 'Mind link', choices: [], targetId: grub.id, note: '' }));
      const ask = [...test.db.request.iter()].find(r => r.kind === 'link')!;
      test.withReducerTx(sm, ctx => mod.respondRequest(ctx, { requestId: ask.id, response: 'yes', sections: [], targetLevel: 0 }));
      const ch = [...test.db.channel.iter()][0];
      expect([ch.aId, ch.bId]).toEqual([robert.id, grub.id]);
      test.withReducerTx(pl, ctx => mod.sendMessage(ctx, { channelId: ch.id, fromId: robert.id, text: 'Can you hear me?' }));
      test.withReducerTx(sm, ctx => mod.sendMessage(ctx, { channelId: ch.id, fromId: grub.id, text: 'Aye.' }));
      expect([...test.db.chatMessage.iter()].map(m => m.text)).toEqual(['Can you hear me?', 'Aye.']);
    });

    it('lets a defence skill back up a failed Reaction', () => {
      for (let seed = 1; seed < 40; seed++) {
        const { test, sm, pl, robert, skill } = setup(seed);
        test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: skill('Shield Block').id, amount: 30, text: '', applyNow: true }));
        test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Ogre', species: 'Ogre', level: 10, skillIds: [skill('Swordcraft').id] }));
        const ogre = [...test.db.creature.iter()].find(c => c.name === 'Ogre')!;
        test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'set_skill_level', creatureId: ogre.id, otherId: 0n, defId: skill('Swordcraft').id, amount: 10, text: '', applyNow: true }));
        test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: robert.id, hp: 10, maxHp: 10, mp: 10, maxMp: 10, stamina: 99, maxStamina: 99, ap: 0, alive: true }));
        test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: ogre.id, skillId: skill('Swordcraft').id, action: '', choices: [], targetId: robert.id, note: '' }));
        const req = [...test.db.request.iter()].find(r => r.kind === 'attack')!;
        test.withReducerTx(pl, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'defend', sections: [String(skill('Shield Block').id)], targetLevel: 0 }));
        // Shield Block is paid whether or not it's needed: 30 Stamina.
        expect(test.db.creature.id.find(robert.id)!.stamina).toBe(69);
        const block = [...test.db.rollLog.iter()].find(r => r.skillId === skill('Shield Block').id);
        const reaction = [...test.db.rollLog.iter()].find(r => r.skillId === skill('Reaction').id)!;
        // Reaction failed, Shield Block was rolled, and it brought the result back under.
        if (!block || !reaction.success) continue;
        expect(test.db.request.id.find(req.id)!.result).toBe('defended');
        return;
      }
      throw new Error('Shield Block never saved a failed defence');
    });

    it('takes the hit without asking when the defender cannot afford Reaction', () => {
      const { test, sm, robert, skill } = setup(2);
      test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Ogre', species: 'Ogre', level: 5, skillIds: [skill('Swordcraft').id] }));
      const ogre = [...test.db.creature.iter()].find(c => c.name === 'Ogre')!;
      test.withReducerTx(sm, ctx => mod.startEncounter(ctx, { name: 'Fight', creatureIds: [ogre.id, robert.id] }));
      test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: robert.id, hp: 10, maxHp: 10, mp: 10, maxMp: 10, stamina: 10, maxStamina: 10, ap: 0, alive: true }));
      test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: ogre.id, hp: 10, maxHp: 10, mp: 10, maxMp: 10, stamina: 99, maxStamina: 99, ap: 99, alive: true }));
      test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: ogre.id, skillId: skill('Swordcraft').id, action: '', choices: [], targetId: robert.id, note: '' }));
      expect([...test.db.request.iter()].filter(r => r.kind === 'attack')).toHaveLength(0);
      expect(test.db.creature.id.find(robert.id)!.hp).toBeLessThan(10);
    });

    it('asks the SM for a challenge, then pays XP by the result', () => {
      const { test, sm, pl, robert, skill } = setup(5);
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: skill('Cooking').id, amount: 50, text: '', applyNow: true }));
      test.withReducerTx(pl, ctx => mod.useSkill(ctx, { creatureId: robert.id, skillId: skill('Cooking').id, action: '', choices: [], targetId: 0n, note: 'stew' }));
      const req = [...test.db.request.iter()].find(r => r.kind === 'challenge')!;
      expect(req.text).toContain('stew');
      test.withReducerTx(sm, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'roll', sections: [], targetLevel: 4 }));
      // Cooking 50 against 4 always succeeds: XP equal to the challenge.
      const xp = [...test.db.queuedEvent.iter()].find(e => e.defId === skill('Cooking').id)!;
      expect(xp.amount).toBe(4);
      expect(test.db.skillRun.count()).toBe(0n);
    });

    it('charges AP and Stamina for moves in an encounter, and Running stretches the limit', () => {
      const { test, sm, pl, robert, skill } = setup();
      test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 1, skillIds: [] }));
      const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
      test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 0, y: 0 }));
      test.withReducerTx(sm, ctx => mod.startEncounter(ctx, { name: 'Chase', creatureIds: [robert.id, grub.id] }));
      test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: robert.id, hp: 10, maxHp: 10, mp: 10, maxMp: 10, stamina: 10, maxStamina: 10, ap: 10, alive: true }));
      // 4 squares = 6 m: 1 AP, 6 Stamina.
      test.withReducerTx(pl, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 200, y: 0 }));
      let r = test.db.creature.id.find(robert.id)!;
      expect([r.ap, r.stamina, r.moved]).toEqual([9, 4, 6]);
      // Another 6 m would pass the 10 m limit.
      expect(() => test.withReducerTx(pl, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 400, y: 0 }))).toThrow(/4 m more/);
      test.withReducerTx(pl, ctx => mod.useSkill(ctx, { creatureId: robert.id, skillId: skill('Running').id, action: '', choices: [], targetId: 0n, note: '' }));
      test.withReducerTx(pl, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 400, y: 0 }));
      r = test.db.creature.id.find(robert.id)!;
      expect(r.stamina).toBe(1);
      expect([...test.db.queuedEvent.iter()].find(e => e.defId === skill('Running').id)?.amount).toBe(6);
    });

    it('plans a move for free, then pays for the whole path when it is done', () => {
      const { test, sm, pl, robert } = setup();
      test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 1, skillIds: [] }));
      const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
      test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 0, y: 0 }));
      test.withReducerTx(sm, ctx => mod.startEncounter(ctx, { name: 'Chase', creatureIds: [robert.id, grub.id] }));
      test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: robert.id, hp: 10, maxHp: 10, mp: 10, maxMp: 10, stamina: 10, maxStamina: 10, ap: 10, alive: true }));
      // Round a corner: 2 squares right, 2 down = 6 m.
      const path = [100, 0, 100, 100];
      test.withReducerTx(pl, ctx => mod.planMove(ctx, { sceneId: 1n, creatureId: robert.id, path }));
      expect(test.db.movePlan.creatureId.find(robert.id)?.path).toEqual(path);
      expect(test.db.creature.id.find(robert.id)!.ap).toBe(10);
      test.withReducerTx(pl, ctx => mod.moveAlong(ctx, { sceneId: 1n, creatureId: robert.id, path }));
      const r = test.db.creature.id.find(robert.id)!;
      expect([r.ap, r.stamina, r.moved]).toEqual([9, 4, 6]);
      const tok = [...test.db.sceneToken.iter()].find(t => t.creatureId === robert.id)!;
      expect([tok.x, tok.y]).toEqual([100, 100]);
      expect(test.db.movePlan.count()).toBe(0n);
    });

    it('hides a sneaking creature from those it slips past', () => {
      const { test, sm, pl, robert, skill } = setup();
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: skill('Sneak').id, amount: 40, text: '', applyNow: true }));
      test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 1, skillIds: [] }));
      const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
      test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: robert.id, x: 0, y: 0 }));
      test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: grub.id, x: 100, y: 0 }));
      test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: robert.id, hp: 10, maxHp: 10, mp: 10, maxMp: 10, stamina: 99, maxStamina: 99, ap: 10, alive: true }));
      test.withReducerTx(pl, ctx => mod.useSkill(ctx, { creatureId: robert.id, skillId: skill('Sneak').id, action: '', choices: [], targetId: 0n, note: '' }));
      // Sneak 40 against Grub's Awareness 1 always wins.
      const s = [...test.db.sighting.iter()].find(x => x.viewerId === grub.id)!;
      expect(s.seen).toBe(false);
      expect([...test.db.queuedEvent.iter()].find(e => e.defId === skill('Sneak').id)?.amount).toBe(1);
    });

    it("grants a named resistance when Resistance halves a hit", () => {
      for (let seed = 1; seed < 40; seed++) {
        const { test, sm, pl, robert, skill, stat } = setup(seed);
        test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'set_stat_level', creatureId: robert.id, otherId: 0n, defId: stat('Resistance').id, amount: 20, text: '', applyNow: true }));
        test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Imp', species: 'Imp', level: 5, skillIds: [skill('Fireball').id] }));
        const imp = [...test.db.creature.iter()].find(c => c.name === 'Imp')!;
        test.withReducerTx(sm, ctx => mod.setPools(ctx, { creatureId: imp.id, hp: 10, maxHp: 10, mp: 999, maxMp: 999, stamina: 10, maxStamina: 10, ap: 0, alive: true }));
        test.withReducerTx(sm, ctx => mod.useSkill(ctx, { creatureId: imp.id, skillId: skill('Fireball').id, action: '', choices: [0], targetId: robert.id, note: '' }));
        const req = [...test.db.request.iter()].find(r => r.kind === 'attack')!;
        test.withReducerTx(pl, ctx => mod.respondRequest(ctx, { requestId: req.id, response: 'take', sections: [], targetLevel: 0 }));
        const layer = [...test.db.rollLog.iter()].find(r => r.kind === 'resist')!;
        const halved = layer.roll - 1 >= (layer.ceiling - 1) * 0.5 / 0.9;
        const grant = [...test.db.queuedEvent.iter()].find(e => e.kind === 'grant_skill' && e.defId === skill('Heat Resistance').id);
        if (!halved) continue;
        expect(grant).toBeTruthy();
        return;
      }
      throw new Error('Resistance never halved a hit');
    });

    it('Fates Memory against staleness when opening an old entry', () => {
      const { test, pl, robert } = setup();
      test.withReducerTx(pl, ctx => mod.recallKnowledge(ctx, { creatureId: robert.id, key: 'rules.luck' }));
      const row = [...test.db.knowledgeSeen.iter()][0];
      expect(row.recalled).toBe(true);
      // A year unopened: Memory 1 against staleness 366 nearly always fails.
      test.withReducerTx(TestAuth.internal(), ctx => {
        ctx.db.knowledgeSeen.id.update({ ...row, openedAt: new Timestamp(row.openedAt.microsSinceUnixEpoch - 365n * 86_400_000_000n) });
      });
      test.withReducerTx(pl, ctx => mod.recallKnowledge(ctx, { creatureId: robert.id, key: 'rules.luck' }));
      const after = [...test.db.knowledgeSeen.iter()][0];
      expect(after.checkedAt.microsSinceUnixEpoch).toBeGreaterThanOrEqual(row.checkedAt.microsSinceUnixEpoch);
      expect([...test.db.rollLog.iter()].some(r => r.text.includes('staleness 366'))).toBe(true);
    });

    it('refuses to save broken skill YAML, listing the mistakes', () => {
      const { test, sm } = setup();
      expect(() => test.withReducerTx(sm, ctx => mod.createSkill(ctx, { input: { name: 'Oops', description: '', starter: false, yaml: 'on_use:\n  - attack: { roll: "{stat.strenth}d6" }' } }))).toThrow(/unknown name "stat.strenth"/);
      test.withReducerTx(sm, ctx => mod.createSkill(ctx, { input: { name: 'Heal', description: '', starter: false, yaml: 'target: any\non_use:\n  - heal: { roll: "{level}d4", pool: hp }' } }));
      expect([...test.db.skillDef.iter()].some(s => s.name === 'Heal')).toBe(true);
    });

    it('writes YAML for skills the SM made before YAML existed', () => {
      const { test, stat } = setup();
      const intel = stat('Intelligence').id;
      test.withReducerTx(TestAuth.internal(), ctx => {
        ctx.db.skillDef.insert({
          id: 0n, name: 'Ice Lance', description: '', role: '', element: 'cold', usesMana: true, usesStamina: false,
          dealsDamage: true, damageStatId: intel, starter: false, item: 'Wand', noTarget: false, yaml: '',
        });
        ctx.db.skillDef.insert({
          id: 0n, name: 'Frost Ward', description: '', role: 'immunity', element: 'cold', usesMana: false, usesStamina: false,
          dealsDamage: false, damageStatId: 0n, starter: false, item: '', noTarget: false, yaml: '',
        });
        seedDefaults(ctx);
      });
      const by = (n: string) => [...test.db.skillDef.iter()].find(s => s.name === n)!;
      const lance = parseSkillYaml(by('Ice Lance').yaml, ['stat.intelligence', 'setting.mana_cost_per_level']);
      expect(lance.ok).toBe(true);
      if (!lance.ok) return;
      expect(lance.spec.item).toBe('Wand');
      expect(lance.spec.onUse[0]).toMatchObject({ kind: 'attack', type: 'cold' });
      expect(by('Ice Lance').yaml).toContain('{stat.intelligence}d{level}');
      expect(lance.spec.costs.mana).toBeTruthy();
      const ward = parseSkillYaml(by('Frost Ward').yaml);
      expect(ward.ok && ward.spec.hooks).toEqual([{ kind: 'immune', element: 'cold' }]);
    });

    it('only shows each player what their skills let them see', () => {
      const { test, sm, pl, robert, skill } = setup();
      test.withReducerTx(sm, ctx => mod.generateCreature(ctx, { name: 'Grub', species: 'Goblin', level: 3, skillIds: [] }));
      const grub = [...test.db.creature.iter()].find(c => c.name === 'Grub')!;
      test.withReducerTx(sm, ctx => mod.placeToken(ctx, { sceneId: 1n, creatureId: grub.id, x: 0, y: 0 }));
      const look = () => {
        const v = test.viewContext(pl) as any;
        return {
          creatures: (mod.visibleCreatures as any)(v) as Array<{ id: bigint; hp: number; species: string }>,
          stats: (mod.visibleCreatureStats as any)(v) as Array<{ creatureId: bigint; xp: number }>,
          skills: (mod.visibleCreatureSkills as any)(v) as Array<{ creatureId: bigint; level: number }>,
          map: (mod.visibleScenes as any)(v) as unknown[],
        };
      };
      // Starter Sight shows the map and Grub's token; Appraisal's entity.sheet.* reads every sheet in view.
      let seen = look();
      expect(seen.map).toHaveLength(1);
      const g1 = seen.creatures.find(c => c.id === grub.id)!;
      expect(g1.hp).toBeGreaterThan(0);
      expect(g1.species).toBe('Goblin');
      expect(seen.creatures.find(c => c.id === robert.id)!.hp).toBeGreaterThan(0);
      expect(seen.stats.some(r => r.creatureId === grub.id)).toBe(true);
      expect(seen.skills.find(r => r.creatureId === robert.id)!.level).toBeGreaterThan(0);

      // Blind (no Sight) and no Appraisal: no map, no Grub, own sheet blank but skills still listed to use.
      for (const name of ['Sight', 'Appraisal']) {
        test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'remove_skill', creatureId: robert.id, otherId: 0n, defId: skill(name).id, amount: 0, text: '', applyNow: true }));
      }
      seen = look();
      expect(seen.map).toHaveLength(0);
      expect(seen.creatures.map(c => c.id)).toEqual([robert.id]);
      expect(seen.creatures[0].hp).toBe(-1);
      expect(seen.stats).toHaveLength(0);
      expect(seen.skills.length).toBeGreaterThan(0);
      expect(seen.skills.every(r => r.level === 0)).toBe(true);

      // Field by field: HP and Strength (but not its XP), and nothing else. Sheet permissions open every sheet in view.
      test.withReducerTx(sm, ctx => mod.createSkill(ctx, { input: { name: 'Body Sense', description: '', starter: false, yaml: 'grants:\n  - entity.sheet.pools.hp\n  - entity.sheet.stats.*\n  - entity.sheet.skills.punch\nrevokes:\n  - entity.sheet.stats.*.xp\n  - entity.sheet.stats.charisma' } }));
      const sense = [...test.db.skillDef.iter()].find(s => s.name === 'Body Sense')!;
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: sense.id, amount: 1, text: '', applyNow: true }));
      seen = look();
      const me = seen.creatures.find(c => c.id === robert.id)! as any;
      expect(me.hp).toBeGreaterThan(0);
      expect(me.mp).toBe(-1);
      expect(me.name).toBe('');
      const statNames = new Map([...test.db.statDef.iter()].map(d => [d.id, d.name]));
      const shown = seen.stats.map(r => statNames.get((r as any).statId));
      expect(shown).toContain('Strength');
      expect(shown).not.toContain('Charisma');
      expect(seen.stats.every(r => r.xp === -1)).toBe(true);
      const levels = new Map(seen.skills.map(r => [(r as any).skillId, r.level]));
      expect(levels.get(skill('Punch').id)).toBeGreaterThan(0);
      expect(levels.get(skill('Running').id)).toBe(0);
      // Blind, so Grub isn't in view at all. Give Sight back and Grub's HP and stats show too.
      expect(seen.creatures.some(c => c.id === grub.id)).toBe(false);
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: skill('Sight').id, amount: 1, text: '', applyNow: true }));
      seen = look();
      const g2 = seen.creatures.find(c => c.id === grub.id)! as any;
      expect(g2.hp).toBeGreaterThan(0);
      expect(g2.mp).toBe(-1);
      expect(seen.stats.some(r => r.creatureId === grub.id)).toBe(true);
    });

    it('hands SM powers to a player through an admin cheat skill', () => {
      const { test, sm, pl, robert } = setup();
      expect(() => test.withReducerTx(pl, ctx => mod.generateCreature(ctx, { name: 'Pet', species: 'Slime', level: 1, skillIds: [] }))).toThrow(/System Master/);
      test.withReducerTx(sm, ctx => mod.createSkill(ctx, { input: { name: 'Creation', description: '', starter: false, yaml: 'grants:\n  - admin.creatures.*' } }));
      const cheat = [...test.db.skillDef.iter()].find(s => s.name === 'Creation')!;
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: cheat.id, amount: 1, text: '', applyNow: true }));
      test.withReducerTx(pl, ctx => mod.generateCreature(ctx, { name: 'Pet', species: 'Slime', level: 1, skillIds: [] }));
      expect([...test.db.creature.iter()].some(c => c.name === 'Pet')).toBe(true);
      // Still not a rules editor.
      expect(() => test.withReducerTx(pl, ctx => mod.setSetting(ctx, { key: 'use_xp', value: 5 }))).toThrow(/System Master/);
    });

    it('gives a title its levels, skills and permissions, and takes them back with it', () => {
      const { test, sm, pl, robert, skill } = setup();
      const title = (kind: string, text: string) =>
        test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind, creatureId: robert.id, otherId: 0n, defId: 0n, amount: 0, text, applyNow: true }));
      test.withReducerTx(sm, ctx => mod.createTitle(ctx, { input: { name: 'Dragon Slayer', description: '', yaml: 'levels: 2\nskills:\n  Fireball: 3\ngrants:\n  - admin.creatures.*' } }));
      expect(() => test.withReducerTx(sm, ctx => mod.createTitle(ctx, { input: { name: 'Bad', description: '', yaml: 'skills: [Nope]' } }))).toThrow(/no skill called/);
      const level = test.db.creature.id.find(robert.id)!.level;
      const fireball = () => [...test.db.creatureSkill.byCreature.filter(robert.id)].find(r => r.skillId === skill('Fireball').id);

      title('grant_title', 'Dragon Slayer');
      expect(test.db.creature.id.find(robert.id)!.level).toBe(level + 2);
      expect(fireball()?.level).toBe(3);
      test.withReducerTx(pl, ctx => mod.generateCreature(ctx, { name: 'Pet', species: 'Slime', level: 1, skillIds: [] }));

      title('remove_title', 'Dragon Slayer');
      expect(test.db.creature.id.find(robert.id)!.level).toBe(level);
      expect(fireball()).toBeUndefined();
      expect(() => test.withReducerTx(pl, ctx => mod.generateCreature(ctx, { name: 'Pet2', species: 'Slime', level: 1, skillIds: [] }))).toThrow(/System Master/);
    });

    it('keeps a skill the creature already had when a title granting it goes', () => {
      const { test, sm, robert, skill } = setup();
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_skill', creatureId: robert.id, otherId: 0n, defId: skill('Swordcraft').id, amount: 4, text: '', applyNow: true }));
      test.withReducerTx(sm, ctx => mod.createTitle(ctx, { input: { name: 'Knight', description: '', yaml: 'skills: [Swordcraft]' } }));
      const ev = (kind: string) => test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind, creatureId: robert.id, otherId: 0n, defId: 0n, amount: 0, text: 'Knight', applyNow: true }));
      ev('grant_title');
      ev('remove_title');
      expect([...test.db.creatureSkill.byCreature.filter(robert.id)].find(r => r.skillId === skill('Swordcraft').id)?.level).toBe(4);
    });

    it('follows title edits, renames and deletes on creatures holding it', () => {
      const { test, sm, robert, skill } = setup();
      test.withReducerTx(sm, ctx => mod.createTitle(ctx, { input: { name: 'Hero', description: '', yaml: '' } }));
      test.withReducerTx(sm, ctx => mod.queueEvent(ctx, { kind: 'grant_title', creatureId: robert.id, otherId: 0n, defId: 0n, amount: 0, text: 'Hero', applyNow: true }));
      const hero = [...test.db.titleDef.iter()].find(t => t.name === 'Hero')!;
      const has = (name: string) => [...test.db.creatureSkill.byCreature.filter(robert.id)].some(r => r.skillId === skill(name).id);
      test.withReducerTx(sm, ctx => mod.updateTitle(ctx, { id: hero.id, input: { name: 'Great Hero', description: '', yaml: 'skills: [Telepathy]' } }));
      expect(has('Telepathy')).toBe(true);
      expect(test.db.creature.id.find(robert.id)!.titles).toEqual(['Great Hero']);
      test.withReducerTx(sm, ctx => mod.updateSkill(ctx, { id: skill('Telepathy').id, input: { name: 'Mind Link', description: skill('Telepathy').description, starter: false, yaml: skill('Telepathy').yaml } }));
      expect(test.db.titleDef.id.find(hero.id)!.yaml).toContain('Mind Link');
      test.withReducerTx(sm, ctx => mod.deleteTitle(ctx, { id: hero.id }));
      expect(has('Telepathy')).toBe(false);
      expect(test.db.creature.id.find(robert.id)!.titles).toEqual([]);
    });
  });
});
