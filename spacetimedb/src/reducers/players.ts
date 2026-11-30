import { SenderError, t } from 'spacetimedb/server';
import spacetimedb from '../schema';
import { smIdentities } from '../helpers';
import { requirePerm } from '../skills/engine';
import { seedDefaults } from '../seed';

export const init = spacetimedb.init(ctx => {
  seedDefaults(ctx);
});

export const onConnect = spacetimedb.clientConnected(ctx => {
  // Picks up built-in skills and settings added since this database was created.
  seedDefaults(ctx);
  const p = ctx.db.player.identity.find(ctx.sender);
  if (p) ctx.db.player.identity.update({ ...p, online: true });
});

export const onDisconnect = spacetimedb.clientDisconnected(ctx => {
  const p = ctx.db.player.identity.find(ctx.sender);
  if (p) ctx.db.player.identity.update({ ...p, online: false });
});

/** Join the table, or change your display name. */
export const join = spacetimedb.reducer({ name: t.string() }, (ctx, { name }) => {
  const clean = name.trim();
  if (!clean) throw new SenderError('Pick a name.');
  const p = ctx.db.player.identity.find(ctx.sender);
  if (p) {
    ctx.db.player.identity.update({ ...p, name: clean, online: true });
  } else {
    ctx.db.player.insert({ identity: ctx.sender, name: clean, isSm: false, online: true, joinedAt: ctx.timestamp });
  }
});

/** Become the System Master. Only works when the table has none. */
export const claimSm = spacetimedb.reducer(ctx => {
  const p = ctx.db.player.identity.find(ctx.sender);
  if (!p) throw new SenderError('Join the table first.');
  if (smIdentities(ctx).length > 0) throw new SenderError('This table already has a System Master.');
  ctx.db.player.identity.update({ ...p, isSm: true });
});

export const setSm = spacetimedb.reducer(
  { identity: t.identity(), isSm: t.bool() },
  (ctx, { identity, isSm }) => {
    requirePerm(ctx, 'admin.players');
    const p = ctx.db.player.identity.find(identity);
    if (!p) throw new SenderError('No such player.');
    if (!isSm && smIdentities(ctx).length <= 1 && p.isSm) throw new SenderError('The table needs at least one System Master.');
    ctx.db.player.identity.update({ ...p, isSm });
  }
);

/** Remove a player. Their creatures pass to the SM. */
export const removePlayer = spacetimedb.reducer({ identity: t.identity() }, (ctx, { identity }) => {
  requirePerm(ctx, 'admin.players');
  if (identity.isEqual(ctx.sender)) throw new SenderError("You can't remove yourself.");
  for (const c of [...ctx.db.creature.iter()]) {
    if (c.owner && c.owner.isEqual(identity)) ctx.db.creature.id.update({ ...c, owner: undefined });
  }
  ctx.db.player.identity.delete(identity);
});
