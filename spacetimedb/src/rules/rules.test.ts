import { describe, expect, it } from 'vitest';
import {
  gridFromBox,
  gridMetres,
  snapToCell,
  creatureLevel,
  damageFraction,
  fate,
  fateChance,
  killXp,
  levelCost,
  levelForXp,
  luck,
  poolGain,
  resist,
  rollDice,
  splitByUse,
  splitByWeight,
  xpForLevel,
  zeroHpTurns,
  type Rng,
} from './rules';

/** RNG that returns queued values, then the low end of the range. */
function queued(...values: number[]): Rng {
  return {
    int(min, max) {
      const v = values.length ? values.shift()! : min;
      return Math.min(max, Math.max(min, v));
    },
  };
}

/** Small seeded RNG for statistical checks. */
function seeded(seed = 42): Rng {
  let s = seed >>> 0;
  return {
    int(min, max) {
      s = (s * 1664525 + 1013904223) >>> 0;
      return min + (s % (max - min + 1));
    },
  };
}

describe('XP curve', () => {
  it('costs 100 XP for level 1 to 2, then 11% more each level', () => {
    expect(levelCost(1)).toBe(100);
    expect(levelCost(2)).toBeCloseTo(111);
    expect(levelCost(3)).toBeCloseTo(123.21);
  });

  it('matches the design doc table', () => {
    expect(xpForLevel(20)).toBeGreaterThan(5_600);
    expect(xpForLevel(20)).toBeLessThan(5_800);
    expect(xpForLevel(40) / 1_000).toBeCloseTo(52, -1);
    expect(xpForLevel(70) / 1e6).toBeCloseTo(1.2, 1);
    expect(xpForLevel(100) / 1e6).toBeCloseTo(28, -1);
    expect(xpForLevel(200) / 1e9).toBeGreaterThan(900);
    expect(xpForLevel(200) / 1e9).toBeLessThan(1_000);
  });

  it('reads levels back off the curve with no cap', () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(99.99)).toBe(1);
    expect(levelForXp(100)).toBe(2);
    for (const lv of [2, 5, 20, 70, 150, 250]) {
      expect(levelForXp(xpForLevel(lv))).toBe(lv);
      expect(levelForXp(xpForLevel(lv) * (1 - 1e-6))).toBe(lv - 1);
    }
  });

  it('reads creature level from combined stat XP', () => {
    const third = xpForLevel(20) / 3;
    expect(creatureLevel([third, third, third])).toBe(20);
  });
});

describe('kill XP', () => {
  it('pays about 5,700 XP for a level 1 beating a level 70', () => {
    const xp = killXp(1, 70);
    expect(xp).toBeGreaterThan(5_600);
    expect(xp).toBeLessThan(5_800);
    expect(levelForXp(xp)).toBe(20);
  });

  it('cuts 20% per level when punching down', () => {
    const even = killXp(10, 10);
    expect(killXp(11, 10) / even).toBeCloseTo(0.8);
    expect(killXp(15, 10) / even).toBeCloseTo(0.33, 2);
    expect(killXp(20, 10) / even).toBeCloseTo(0.107, 2);
    expect(killXp(30, 10) / even).toBeCloseTo(0.0115, 3);
  });

  it('is never zero', () => {
    expect(killXp(200, 1)).toBeGreaterThan(0);
  });

  it('splits by use: 100 swings and 20 blocks gives 5/6 and 1/6', () => {
    const split = splitByUse(600, new Map([[1n, 100], [2n, 20]]));
    expect(split.get(1n)).toBeCloseTo(500);
    expect(split.get(2n)).toBeCloseTo(100);
  });

  it('splits by weight, evenly when weights are zero', () => {
    expect(splitByWeight(90, new Map([[1n, 1], [2n, 2]])).get(2n)).toBeCloseTo(60);
    expect(splitByWeight(90, new Map([[1n, 0], [2n, 0]])).get(1n)).toBeCloseTo(45);
  });
});

describe('Fate rolls', () => {
  it('level 5 sword against level 50 needs 5 or under', () => {
    expect(fateChance(5, 50)).toBeCloseTo(0.1);
    expect(fate(queued(5), 5, 50).success).toBe(true);
    expect(fate(queued(6), 5, 50).success).toBe(false);
  });

  it('level 50 against level 5 always succeeds', () => {
    expect(fateChance(50, 5)).toBe(1);
    expect(fate(queued(5), 50, 5).success).toBe(true);
  });

  it('Luck follows the doc example: rolled 10, Luck 5 gets 4, result 6, still a fail', () => {
    const failed = fate(queued(10), 5, 50);
    const l = luck(queued(4), 5, failed);
    expect(l.luckSuccess).toBe(true);
    expect(l.newRoll).toBe(6);
    expect(l.rescued).toBe(false);
  });

  it('a missed Luck roll leaves a penalty of the margin', () => {
    const failed = fate(queued(60), 5, 100);
    const l = luck(queued(75), 50, failed);
    expect(l.luckSuccess).toBe(false);
    expect(l.penalty).toBe(25);
  });
});

describe('damage', () => {
  it('matches the Resistance 20 table', () => {
    expect(damageFraction(1, 20)).toBeCloseTo(1);
    expect(damageFraction(5, 20)).toBeCloseTo(0.81, 2);
    expect(damageFraction(10, 20)).toBeCloseTo(0.57, 2);
    expect(damageFraction(15, 20)).toBeCloseTo(0.34, 2);
    expect(damageFraction(20, 20)).toBeCloseTo(0.1);
  });

  it('ten d10s average about 55', () => {
    const rng = seeded(7);
    let total = 0;
    for (let i = 0; i < 2_000; i++) total += rollDice(rng, 10, 10);
    expect(total / 2_000).toBeCloseTo(55, 0);
  });

  it('two hundred d200s land around 20,000', () => {
    const v = rollDice(seeded(3), 200, 200);
    expect(v).toBeGreaterThan(17_000);
    expect(v).toBeLessThan(23_000);
  });

  it('a Fate result of 1 against Resistance lets everything through', () => {
    const r = resist(queued(1), 100, 20);
    expect(r.fraction).toBe(1);
    expect(r.damage).toBe(100);
  });

  it('a result equal to Resistance lets through 10%', () => {
    const r = resist(queued(20), 100, 20);
    expect(r.damage).toBeCloseTo(10);
  });

  it('stacked resistances work on what is left, and never reach zero', () => {
    const rng = queued(20, 20, 20);
    let dmg = 1;
    for (const lv of [20, 20, 20]) dmg = resist(rng, dmg, lv).damage;
    expect(dmg).toBeCloseTo(0.001);
    expect(dmg).toBeGreaterThan(0);
  });

  it('a subtraction from an enemy missed Luck lowers the result', () => {
    expect(resist(queued(10), 100, 20, undefined, 4).roll).toBe(6);
    expect(resist(queued(2), 100, 20, undefined, 4).roll).toBe(1);
  });
});

describe('pools and zero HP', () => {
  it('pool gain per level never exceeds the new level', () => {
    const rng = seeded(5);
    for (let i = 0; i < 200; i++) {
      const g = poolGain(rng, 9, 10);
      expect(g).toBeGreaterThanOrEqual(1);
      expect(g).toBeLessThanOrEqual(10);
    }
  });

  it('gives level / 10 turns at zero HP, minimum one', () => {
    expect(zeroHpTurns(5)).toBe(1);
    expect(zeroHpTurns(35)).toBe(3);
  });
});

describe('scene grids', () => {
  const g = { cellW: 40, cellH: 50, offsetX: 10, offsetY: 20 };

  it('measures in squares on each axis', () => {
    expect(gridMetres(g, 1.5, 0, 0, 120, 0)).toBeCloseTo(4.5);
    expect(gridMetres(g, 1.5, 0, 0, 0, 100)).toBeCloseTo(3);
  });

  it('snaps to the centre of a square past the offset', () => {
    expect(snapToCell(g, 15, 25)).toEqual({ x: 30, y: 45 });
    expect(snapToCell(g, 5, 15)).toEqual({ x: -10, y: -5 });
  });

  it('reads the grid off a 3x3 box', () => {
    expect(gridFromBox(130, 170, 250, 320)).toEqual({ cellW: 40, cellH: 50, offsetX: 10, offsetY: 20 });
    expect(gridFromBox(250, 320, 130, 170)).toEqual({ cellW: 40, cellH: 50, offsetX: 10, offsetY: 20 });
  });
});
