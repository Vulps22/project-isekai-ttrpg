/**
 * The System's rules maths. Pure functions with no SpacetimeDB imports, so they
 * can be unit tested on their own and reused by the reducers.
 *
 * Every tunable number comes in through `RuleSettings`, which the reducers read
 * from the `setting` table, so the SM can change them on the admin page.
 */

/** A source of random whole numbers, inclusive at both ends. */
export interface Rng {
  int(min: number, max: number): number;
}

export interface RuleSettings {
  /** XP to go from level 1 to 2. */
  xpBase: number;
  /** Each level costs this much more than the one before (0.11 = 11%). */
  xpGrowth: number;
  /** Share of the victim's total level XP that a kill pays when punching up. */
  killShare: number;
  /** XP multiplier per level the killer is above the victim. */
  punchDownFactor: number;
  /** Smallest share of damage a landed hit can do (0.1 = 10%). */
  damageFloor: number;
}

export const DEFAULT_RULES: RuleSettings = {
  xpBase: 100,
  xpGrowth: 0.11,
  // Calibrated so a level 1 killing a level 70 earns about 5,700 XP (doc anchor).
  killShare: 0.004676,
  punchDownFactor: 0.8,
  damageFloor: 0.1,
};

// ---------------------------------------------------------------------------
// XP curve
// ---------------------------------------------------------------------------

/** XP it costs to go from level n to n + 1. */
export function levelCost(n: number, s: RuleSettings = DEFAULT_RULES): number {
  return s.xpBase * Math.pow(1 + s.xpGrowth, n - 1);
}

/** Total XP needed to stand at `level` (level 1 needs 0). */
export function xpForLevel(level: number, s: RuleSettings = DEFAULT_RULES): number {
  if (level <= 1) return 0;
  const g = 1 + s.xpGrowth;
  return (s.xpBase * (Math.pow(g, level - 1) - 1)) / s.xpGrowth;
}

/** The level that a pile of XP reads as on the curve. No cap. */
export function levelForXp(xp: number, s: RuleSettings = DEFAULT_RULES): number {
  if (!(xp > 0)) return 1;
  const g = 1 + s.xpGrowth;
  let level = Math.floor(1 + Math.log((xp * s.xpGrowth) / s.xpBase + 1) / Math.log(g));
  // Guard against floating point landing either side of a boundary.
  const eps = 1e-9 * Math.max(1, xp);
  while (xpForLevel(level + 1, s) <= xp + eps) level++;
  while (level > 1 && xpForLevel(level, s) > xp + eps) level--;
  return level;
}

/** Overall creature level, read off the combined XP of all its stats. */
export function creatureLevel(statXp: number[], s: RuleSettings = DEFAULT_RULES): number {
  return levelForXp(statXp.reduce((a, b) => a + b, 0), s);
}

// ---------------------------------------------------------------------------
// Kill XP
// ---------------------------------------------------------------------------

/**
 * XP a kill pays. Punching up pays a share of the victim's level worth, which
 * grows exponentially. Punching down is cut by `punchDownFactor` per level of
 * gap. Never zero.
 */
export function killXp(
  killerLevel: number,
  victimLevel: number,
  s: RuleSettings = DEFAULT_RULES
): number {
  // A level 1 victim is worth 0 on the curve, so use at least the level 1→2 cost.
  const worth = Math.max(xpForLevel(victimLevel, s), levelCost(1, s));
  const base = worth * s.killShare;
  const above = killerLevel - victimLevel;
  if (above <= 0) return base;
  return base * Math.pow(s.punchDownFactor, above);
}

/**
 * Split an XP amount across skills in proportion to how often each was used.
 * With no recorded use, returns an empty map (the caller decides the fallback).
 */
export function splitByUse(total: number, uses: Map<bigint, number>): Map<bigint, number> {
  const out = new Map<bigint, number>();
  let sum = 0;
  for (const n of uses.values()) sum += n;
  if (sum <= 0) return out;
  for (const [id, n] of uses) out.set(id, (total * n) / sum);
  return out;
}

/** Split an XP amount across stats by weight. Even split when weights are all zero. */
export function splitByWeight(total: number, weights: Map<bigint, number>): Map<bigint, number> {
  const out = new Map<bigint, number>();
  if (weights.size === 0) return out;
  let sum = 0;
  for (const w of weights.values()) sum += Math.max(0, w);
  for (const [id, w] of weights) {
    out.set(id, sum > 0 ? (total * Math.max(0, w)) / sum : total / weights.size);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rolls
// ---------------------------------------------------------------------------

export interface FateResult {
  roll: number;
  ceiling: number;
  level: number;
  success: boolean;
}

/** Fate roll: 1..target level, success at or under your level. Read low. */
export function fate(rng: Rng, yourLevel: number, targetLevel: number): FateResult {
  const ceiling = Math.max(1, Math.floor(targetLevel));
  const roll = rng.int(1, ceiling);
  return { roll, ceiling, level: yourLevel, success: roll <= yourLevel };
}

/** Chance a Fate roll succeeds, for showing odds in the UI. */
export function fateChance(yourLevel: number, targetLevel: number): number {
  const ceiling = Math.max(1, Math.floor(targetLevel));
  return Math.min(1, Math.max(0, Math.floor(yourLevel)) / ceiling);
}

/** Speed roll: 1..your Reaction level. Read high. */
export function speed(rng: Rng, reactionLevel: number): number {
  return rng.int(1, Math.max(1, Math.floor(reactionLevel)));
}

export interface LuckResult {
  luckRoll: number;
  luckSuccess: boolean;
  /** The failed roll after Luck's subtraction (unchanged when Luck fails). */
  newRoll: number;
  /** True when the subtraction turned the original roll into a success. */
  rescued: boolean;
  /** When Luck misses, the margin becomes a penalty (0 on success). */
  penalty: number;
}

/**
 * Luck after a failed Fate roll. Rolls 1..2×Luck and succeeds at or under Luck
 * (always 50/50). On success the roll is subtracted from the failed roll.
 */
export function luck(rng: Rng, luckLevel: number, failed: FateResult): LuckResult {
  const lv = Math.max(1, Math.floor(luckLevel));
  const luckRoll = rng.int(1, lv * 2);
  if (luckRoll > lv) {
    return { luckRoll, luckSuccess: false, newRoll: failed.roll, rescued: false, penalty: luckRoll - lv };
  }
  const newRoll = failed.roll - luckRoll;
  return { luckRoll, luckSuccess: true, newRoll, rescued: newRoll <= failed.level, penalty: 0 };
}

// ---------------------------------------------------------------------------
// Damage
// ---------------------------------------------------------------------------

/**
 * Share of damage taken for an attacker roll of `roll` (1..resistance).
 * A roll of 1 does full damage, a roll at the resistance level does the floor,
 * sliding evenly between.
 */
export function damageFraction(roll: number, resistanceLevel: number, s: RuleSettings = DEFAULT_RULES): number {
  const r = Math.max(1, Math.floor(resistanceLevel));
  if (r <= 1) return 1;
  const clamped = Math.min(Math.max(roll, 1), r);
  return 1 - (1 - s.damageFloor) * ((clamped - 1) / (r - 1));
}

/**
 * Roll damage dice: `count` dice of size `sides`. Very large pools use a normal
 * approximation so a god's two hundred d200s stays cheap.
 */
export function rollDice(rng: Rng, count: number, sides: number): number {
  const n = Math.max(0, Math.floor(count));
  const d = Math.max(1, Math.floor(sides));
  if (n === 0) return 0;
  if (n <= 500) {
    let total = 0;
    for (let i = 0; i < n; i++) total += rng.int(1, d);
    return total;
  }
  const mean = (n * (d + 1)) / 2;
  const sd = Math.sqrt((n * (d * d - 1)) / 12);
  // Irwin-Hall from 12 uniforms, built from the integer RNG.
  let z = -6;
  for (let i = 0; i < 12; i++) z += rng.int(0, 1_000_000) / 1_000_000;
  return Math.max(n, Math.min(n * d, Math.round(mean + z * sd)));
}

export interface ResistResult {
  /** Attacker's Fate result, 1..resistance (after any subtraction). */
  roll: number;
  resistance: number;
  fraction: number;
  /** Damage left after this resistance. */
  damage: number;
}

/**
 * One resistance step: the attacker Fates against the resistance and the result
 * sets the share of `damage` that gets through. `minus` comes off the result
 * (an enemy's missed Luck). Damage is never rounded, so it never reaches zero.
 */
export function resist(
  rng: Rng,
  damage: number,
  resistanceLevel: number,
  s: RuleSettings = DEFAULT_RULES,
  minus = 0
): ResistResult {
  const resistance = Math.max(1, Math.floor(resistanceLevel));
  const roll = Math.max(1, rng.int(1, resistance) - minus);
  const fraction = damageFraction(roll, resistance, s);
  return { roll, resistance, fraction, damage: damage * fraction };
}

// ---------------------------------------------------------------------------
// Pools and zero HP
// ---------------------------------------------------------------------------

/**
 * Pool growth when a stat climbs from `fromLevel` to `toLevel`: one Fate of
 * 1..new level for each level gained.
 */
export function poolGain(rng: Rng, fromLevel: number, toLevel: number): number {
  let gain = 0;
  for (let lv = fromLevel + 1; lv <= toLevel; lv++) gain += rng.int(1, lv);
  return gain;
}

/** Turns a creature gets at zero HP: level / 10, minimum one. */
export function zeroHpTurns(level: number): number {
  return Math.max(1, Math.floor(level / 10));
}

// ---------------------------------------------------------------------------
// Generator helpers
// ---------------------------------------------------------------------------

/** Split `total` into `n` random positive parts. */
export function randomParts(rng: Rng, total: number, n: number): number[] {
  if (n <= 0) return [];
  const weights = Array.from({ length: n }, () => rng.int(50, 150));
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map(w => (total * w) / sum);
}

/** A scene's grid: cell size and where the lines start, in map pixels. */
export interface Grid {
  cellW: number;
  cellH: number;
  offsetX: number;
  offsetY: number;
}

/** Metres between two map points on a grid with `metresPerSquare`. */
export function gridMetres(g: Grid, metresPerSquare: number, ax: number, ay: number, bx: number, by: number) {
  return Math.hypot((ax - bx) / g.cellW, (ay - by) / g.cellH) * metresPerSquare;
}

/** The centre of the grid square a map point falls in. */
export function snapToCell(g: Grid, x: number, y: number) {
  return {
    x: g.offsetX + (Math.floor((x - g.offsetX) / g.cellW) + 0.5) * g.cellW,
    y: g.offsetY + (Math.floor((y - g.offsetY) / g.cellH) + 0.5) * g.cellH,
  };
}

/** The grid a 3×3 box drawn from (x1, y1) to (x2, y2) lines up with. */
export function gridFromBox(x1: number, y1: number, x2: number, y2: number): Grid {
  const cellW = Math.abs(x2 - x1) / 3;
  const cellH = Math.abs(y2 - y1) / 3;
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  const mod = (a: number, n: number) => (n > 0 ? ((a % n) + n) % n : 0);
  return { cellW, cellH, offsetX: mod(left, cellW), offsetY: mod(top, cellH) };
}
