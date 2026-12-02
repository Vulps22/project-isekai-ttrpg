import { SenderError, t } from 'spacetimedb/server';
import type { Identity } from 'spacetimedb';
import spacetimedb, { type Ctx } from '../schema';
import { getSetting } from '../helpers';
import { requirePerm } from '../skills/engine';
import { gridMetres } from '../rules/rules';

type Scene = NonNullable<ReturnType<Ctx['db']['scene']['id']['find']>>;

export function getScene(ctx: Ctx, sceneId: bigint): Scene {
  const s = ctx.db.scene.id.find(sceneId);
  if (!s) throw new SenderError('No such scene.');
  return s;
}

/** The scene this person is in, if any. */
export function sceneIdOf(ctx: Ctx, identity: Identity): bigint | undefined {
  return ctx.db.playerScene.identity.find(identity)?.sceneId;
}

export function tokenOn(ctx: Ctx, sceneId: bigint, creatureId: bigint) {
  return [...ctx.db.sceneToken.byCreature.filter(creatureId)].find(t => t.sceneId === sceneId);
}

/** Metres between two points on a scene. */
export function sceneMetres(s: Scene, ax: number, ay: number, bx: number, by: number) {
  return gridMetres(s, s.metresPerSquare, ax, ay, bx, by);
}

/**
 * The scene a creature acts on: the caller's scene if the creature is there,
 * else the first scene it has a token on.
 */
export function actingScene(ctx: Ctx, creatureId: bigint): Scene | undefined {
  const tokens = [...ctx.db.sceneToken.byCreature.filter(creatureId)];
  const mine = sceneIdOf(ctx, ctx.sender);
  const tok = tokens.find(t => t.sceneId === mine) ?? tokens.sort((a, b) => Number(a.sceneId - b.sceneId))[0];
  return (tok && ctx.db.scene.id.find(tok.sceneId)) || undefined;
}

/** Makes the first scene from the old single map, once. */
export function migrateToScenes(ctx: Ctx) {
  if (ctx.db.seedApplied.name.find('scenes')) return;
  ctx.db.seedApplied.insert({ name: 'scenes' });
  if (ctx.db.scene.count() > 0n) return;
  const old = ctx.db.mapState.id.find(0);
  const cell = old?.gridSize ?? 50;
  const s = ctx.db.scene.insert({
    id: 0n,
    name: 'Map',
    imageUrl: old?.imageUrl ?? '',
    cellW: cell,
    cellH: cell,
    offsetX: 0,
    offsetY: 0,
    metresPerSquare: getSetting(ctx, 'metres_per_square'),
  });
  for (const c of ctx.db.creature.iter()) {
    if (c.onMap) ctx.db.sceneToken.insert({ id: 0n, sceneId: s.id, creatureId: c.id, x: c.mapX, y: c.mapY });
  }
  for (const p of ctx.db.player.iter()) ctx.db.playerScene.insert({ identity: p.identity, sceneId: s.id });
}

export const createScene = spacetimedb.reducer({ name: t.string(), imageUrl: t.string() }, (ctx, { name, imageUrl }) => {
  requirePerm(ctx, 'admin.map.edit');
  if (!name.trim()) throw new SenderError('Scenes need a name.');
  ctx.db.scene.insert({
    id: 0n,
    name: name.trim(),
    imageUrl: imageUrl.trim(),
    cellW: 50,
    cellH: 50,
    offsetX: 0,
    offsetY: 0,
    metresPerSquare: getSetting(ctx, 'metres_per_square'),
  });
});

export const updateScene = spacetimedb.reducer(
  {
    sceneId: t.u64(),
    name: t.string(),
    imageUrl: t.string(),
    cellW: t.f64(),
    cellH: t.f64(),
    offsetX: t.f64(),
    offsetY: t.f64(),
    metresPerSquare: t.f64(),
  },
  (ctx, a) => {
    requirePerm(ctx, 'admin.map.edit');
    const s = getScene(ctx, a.sceneId);
    if (!a.name.trim()) throw new SenderError('Scenes need a name.');
    for (const n of [a.cellW, a.cellH, a.offsetX, a.offsetY, a.metresPerSquare]) {
      if (!Number.isFinite(n)) throw new SenderError('Grid values must be numbers.');
    }
    if (a.cellW < 4 || a.cellH < 4) throw new SenderError('Grid squares must be at least 4 pixels.');
    if (a.metresPerSquare <= 0) throw new SenderError('Metres per square must be above 0.');
    ctx.db.scene.id.update({
      ...s,
      name: a.name.trim(),
      imageUrl: a.imageUrl.trim(),
      cellW: a.cellW,
      cellH: a.cellH,
      offsetX: a.offsetX,
      offsetY: a.offsetY,
      metresPerSquare: a.metresPerSquare,
    });
  }
);

export const deleteScene = spacetimedb.reducer({ sceneId: t.u64() }, (ctx, { sceneId }) => {
  requirePerm(ctx, 'admin.map.edit');
  getScene(ctx, sceneId);
  for (const tok of [...ctx.db.sceneToken.byScene.filter(sceneId)]) ctx.db.sceneToken.id.delete(tok.id);
  for (const p of [...ctx.db.playerScene.byScene.filter(sceneId)]) ctx.db.playerScene.identity.delete(p.identity);
  ctx.db.scene.id.delete(sceneId);
});

/** Send someone to a scene, or out of every scene (sceneId 0). */
export const sendToScene = spacetimedb.reducer({ identity: t.identity(), sceneId: t.u64() }, (ctx, { identity, sceneId }) => {
  requirePerm(ctx, 'admin.map.scenes');
  if (!ctx.db.player.identity.find(identity)) throw new SenderError('No such player.');
  ctx.db.playerScene.identity.delete(identity);
  if (sceneId === 0n) return;
  getScene(ctx, sceneId);
  ctx.db.playerScene.insert({ identity, sceneId });
});
