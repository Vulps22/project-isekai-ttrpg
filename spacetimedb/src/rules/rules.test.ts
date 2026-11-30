import { describe, expect, it } from 'vitest';
import {
  creatureLevel,
  damageFraction,
  fate,
  fateChance,
  killXp,
  levelCost,
  levelForXp,
  luck,
  poolGain,
  resolveAttack,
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

  it('a level 10 Fireball against Resistance 20 lands half the time', () => {
    const rng = seeded(11);
    let landed = 0;
    for (let i = 0; i < 4_000; i++) if (resolveAttack(rng, 10, 10, 20).landed) landed++;
    expect(landed / 4_000).toBeCloseTo(0.5, 1);
  });

  it('always does at least 10% when it lands', () => {
    const r = resolveAttack(queued(20, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10), 20, 10, 20);
    expect(r.landed).toBe(true);
    expect(r.fraction).toBeCloseTo(0.1);
    expect(r.damage).toBe(10);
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
