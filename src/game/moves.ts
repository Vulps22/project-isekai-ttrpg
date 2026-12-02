import type { Game } from './GameContext';
import { gridMetres, type Grid } from './rules';

export type Point = { x: number; y: number };

export const toPoints = (path: readonly number[]): Point[] => {
  const out: Point[] = [];
  for (let i = 0; i + 1 < path.length; i += 2) out.push({ x: path[i], y: path[i + 1] });
  return out;
};

export const toPath = (points: readonly Point[]) => points.flatMap(p => [p.x, p.y]);

/** Metres walked from `from` through each point in turn. */
export function pathMetres(scene: Grid & { metresPerSquare: number }, from: Point, points: readonly Point[]) {
  let m = 0;
  let at = from;
  for (const p of points) {
    m += gridMetres(scene, scene.metresPerSquare, at.x, at.y, p.x, p.y);
    at = p;
  }
  return m;
}

/** Product of a move modifier (move_cost, move_limit) over the creature's effects. */
function effectMod(g: Game, creatureId: bigint, key: string) {
  let mult = 1;
  for (const e of g.effects) {
    if (e.creatureId !== creatureId) continue;
    const v = (JSON.parse(e.mods || '{}') as Record<string, number>)[key];
    if (typeof v === 'number' && Number.isFinite(v)) mult *= v;
  }
  return mult;
}

/** What walking `metres` costs this creature in an encounter, and how far it may still go this turn. */
export function moveCost(g: Game, creatureId: bigint, metres: number) {
  const c = g.creatureById.get(creatureId);
  const perMetre = g.settings.get('move_stamina_per_metre')?.value ?? 1;
  const stamina = metres * perMetre * effectMod(g, creatureId, 'move_cost');
  const left = c ? Math.max(0, c.maxStamina * effectMod(g, creatureId, 'move_limit') - c.moved) : 0;
  return { stamina, ap: g.settings.get('move_ap')?.value ?? 1, left };
}

/** Is this creature in an active encounter? Moves there are planned, then paid for. */
export const inEncounter = (g: Game, creatureId: bigint) =>
  g.encounters.some(e => e.active && g.participants.some(p => p.encounterId === e.id && p.creatureId === creatureId));
