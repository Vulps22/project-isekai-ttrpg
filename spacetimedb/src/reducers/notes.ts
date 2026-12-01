import { SenderError, t } from 'spacetimedb/server';
import spacetimedb from '../schema';
import { canControl, isSm, requireControl, requirePlayer } from '../helpers';
import { creatureCan } from '../skills/engine';

/** Write a private note as one of your creatures. The SM may write without one (creatureId 0). */
export const createNote = spacetimedb.reducer(
  { creatureId: t.u64(), title: t.string(), body: t.string() },
  (ctx, { creatureId, title, body }) => {
    requirePlayer(ctx);
    if (creatureId === 0n) {
      if (!isSm(ctx)) throw new SenderError('Pick the creature writing the note.');
    } else {
      const c = requireControl(ctx, creatureId);
      if (!isSm(ctx) && !creatureCan(ctx, creatureId, 'table.notes')) throw new SenderError(`${c.name} can't keep notes.`);
    }
    const tt = title.trim();
    const bb = body.trim();
    if (!tt && !bb) throw new SenderError('The note is empty.');
    if (tt.length > 200) throw new SenderError('That title is too long.');
    if (bb.length > 20000) throw new SenderError('That note is too long.');
    ctx.db.note.insert({
      id: 0n,
      author: ctx.sender,
      creatureId,
      title: tt || bb.split('\n')[0].slice(0, 60),
      body: bb,
      createdAt: ctx.timestamp,
    });
  }
);

/** Throw away a note: one your creature wrote, or any as the SM. */
export const deleteNote = spacetimedb.reducer({ noteId: t.u64() }, (ctx, { noteId }) => {
  const n = ctx.db.note.id.find(noteId);
  if (!n) throw new SenderError('That note is gone.');
  const mine = n.creatureId !== 0n ? canControl(ctx, n.creatureId) : n.author.isEqual(ctx.sender);
  if (!mine && !isSm(ctx)) throw new SenderError("That isn't your note.");
  ctx.db.note.id.delete(noteId);
});
