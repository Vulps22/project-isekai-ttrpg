import { parseTitleYaml } from './titles';
import { describe, expect, it } from 'vitest';
import { allowed, grantCovers, hasPermission, parsePermission, sheetPerm } from './permissions';
import { evalExpr, parseDice, evalNode } from './expr';

describe('permissions', () => {
  it('matches exact, wildcard segments and trailing wildcards', () => {
    expect(grantCovers('entity.sheet.self.stats', 'entity.sheet.self.stats')).toBe(true);
    expect(grantCovers('entity.sheet.self.*', 'entity.sheet.self.stats')).toBe(true);
    expect(grantCovers('entity.sheet.self.*', 'entity.sheet.self.skills.xp')).toBe(true);
    expect(grantCovers('entity.sheet.self.*', 'entity.sheet.self')).toBe(true);
    expect(grantCovers('entity.sheet.self.*', 'entity.sheet.other.stats')).toBe(false);
    expect(grantCovers('entity.sheet.*.stats', 'entity.sheet.other.stats')).toBe(true);
    expect(grantCovers('entity.sheet.*.stats', 'entity.sheet.other.skills')).toBe(false);
    expect(grantCovers('entity.sheet', 'entity.sheet.self')).toBe(false);
    expect(grantCovers('*', 'admin.map.edit')).toBe(true);
    expect(hasPermission(['table.map', 'admin.*'], 'admin.skills.edit')).toBe(true);
    expect(hasPermission([], 'table.map')).toBe(false);
  });
  it('names sheet fields one by one, xp under each', () => {
    expect(sheetPerm('stats', 'Quick Wits')).toBe('entity.sheet.stats.quick_wits');
    expect(sheetPerm('skills', 'Fire Ball', true)).toBe('entity.sheet.skills.fire_ball.xp');
    expect(allowed(['entity.sheet.*'], ['entity.sheet.stats.*.xp'], 'entity.sheet.stats.strength')).toBe(true);
    expect(allowed(['entity.sheet.*'], ['entity.sheet.stats.*.xp'], 'entity.sheet.stats.strength.xp')).toBe(false);
  });
  it('rejects malformed permissions', () => {
    expect(parsePermission(' Entity.Sheet ').ok).toBe(true);
    expect(parsePermission('entity..sheet').ok).toBe(false);
    expect(parsePermission('entity.she et').ok).toBe(false);
  });
});

describe('expressions', () => {
  const vars = (n: string) => ({ level: 4, 'stat.strength': 3 } as Record<string, number>)[n];
  it('does arithmetic with names and functions', () => {
    expect(evalExpr('1 + level / 2', vars)).toBe(3);
    expect(evalExpr('max(1, floor(level / 3)) * 2', vars)).toBe(2);
    expect(evalExpr('-(level - 6)', vars)).toBe(2);
    expect(evalExpr('stat.strength * level', vars)).toBe(12);
    expect(evalExpr(5, vars)).toBe(5);
  });
  it('explains mistakes', () => {
    expect(() => evalExpr('level +', vars)).toThrow(/ends too early/);
    expect(() => evalExpr('lvl', vars)).toThrow(/Unknown name "lvl"/);
    expect(() => evalExpr('eval(1)', vars)).toThrow(/Unknown function/);
    expect(() => evalExpr('process.exit()', vars)).toThrow();
  });
  it('reads dice with expressions inside braces', () => {
    const d = parseDice('{stat.strength}d{level}+2');
    expect([evalNode(d.count, vars), evalNode(d.sides, vars), evalNode(d.bonus, vars)]).toEqual([3, 4, 2]);
    const e = parseDice('2d6');
    expect([evalNode(e.count, vars), evalNode(e.sides, vars), evalNode(e.bonus, vars)]).toEqual([2, 6, 0]);
    expect(() => parseDice('12')).toThrow(/isn't dice/);
  });
});

import { grantsAt, parseSkillYaml, revokesAt } from './spec';

describe('skill YAML', () => {
  const known = ['stat.strength', 'stat.intelligence'];
  it('reads a full skill', () => {
    const r = parseSkillYaml(`
item: Staff
target: area(1 + level/5)
costs:
  mana: level
grants:
  1: [table.messaging]
  10: [entity.sheet.self.xp]
on_use:
  - attack:
      roll: "{stat.intelligence}d{level}"
      type: Heat
hooks:
  - resist: heat
  - luck
`, known);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.item).toBe('Staff');
    expect(r.spec.target.kind).toBe('area');
    expect(r.spec.onUse[0]).toMatchObject({ kind: 'attack', type: 'heat' });
    expect(r.spec.hooks).toEqual([{ kind: 'resist', element: 'heat' }, { kind: 'luck' }]);
    expect(grantsAt(r.spec, 5)).toEqual(['table.messaging']);
    expect(grantsAt(r.spec, 10)).toEqual(['table.messaging', 'entity.sheet.self.xp']);
  });
  it('skips the name check when no names are given (already-saved YAML)', () => {
    expect(parseSkillYaml('on_use:\n  - attack: { roll: "{stat.anything}d6" }').ok).toBe(true);
    expect(parseSkillYaml('on_use:\n  - attack: { roll: "{stat.anything}d6" }', []).ok).toBe(false);
  });
  it('treats empty YAML as passive', () => {
    const r = parseSkillYaml('');
    expect(r.ok && r.spec.onUse.length === 0 && r.spec.target.kind === 'one').toBe(true);
  });
  it('lists every mistake in plain words', () => {
    const r = parseSkillYaml(`
targit: one
target: cone
costs: { gold: 3, ap: lvl }
grants: [entity..sheet]
on_use:
  - fly: {}
  - attack: { roll: 12 }
hooks: [resist]
`, known);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const all = r.errors.join('\n');
    for (const bit of ['Unknown key "targit"', 'target: "cone"', 'unknown cost "gold"', 'unknown name "lvl"', 'bad part', 'unknown step "fly"', 'dice look like', 'resist needs an element']) {
      expect(all).toContain(bit);
    }
  });
  it('reports broken YAML', () => {
    const r = parseSkillYaml('on_use: [attack: {roll: "1d4"');
    expect(r.ok).toBe(false);
  });
});

describe('revokes', () => {
  it('beat grants', () => {
    expect(allowed(['entity.self.*'], [], 'entity.self.move')).toBe(true);
    expect(allowed(['entity.self.*'], ['entity.self.move'], 'entity.self.move')).toBe(false);
    expect(allowed(['entity.self.*'], ['entity.self.move'], 'entity.self.act')).toBe(true);
    expect(allowed([], [], 'table.map')).toBe(false);
  });
  it('parse like grants', () => {
    const r = parseSkillYaml('revokes: [entity.self.move]');
    expect(r.ok && revokesAt(r.spec, 1)).toEqual(['entity.self.move']);
  });
});

describe('title yaml', () => {
  it('reads levels, skills, grants and revokes', () => {
    const r = parseTitleYaml('levels: 2\nskills:\n  fireball: 3\ngrants: [Table.Messaging]\nrevokes: entity.self.move', ['Fireball']);
    expect(r).toEqual({ ok: true, spec: { levels: 2, skills: [{ name: 'Fireball', level: 3 }], grants: ['table.messaging'], revokes: ['entity.self.move'] } });
  });

  it('lists every mistake', () => {
    const r = parseTitleYaml('levels: -1\nskills: [Nope]\nperks: 1', ['Fireball']);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toHaveLength(3);
  });
});
