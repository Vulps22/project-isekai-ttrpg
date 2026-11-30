import { SenderError, t } from 'spacetimedb/server';
import spacetimedb from '../schema';
import { isSm, requirePlayer } from '../helpers';

/** Write a private note. Only you and the SM can read it. */
export const createNote = spacetimedb.reducer({ title: t.string(), body: t.string() }, (ctx, { title, body }) => {
  requirePlayer(ctx);
  const tt = title.trim();
  const bb = body.trim();
  if (!tt && !bb) throw new SenderError('The note is empty.');
  if (tt.length > 200) throw new SenderError('That title is too long.');
  if (bb.length > 20000) throw new SenderError('That note is too long.');
  ctx.db.note.insert({ id: 0n, author: ctx.sender, title: tt || bb.split('\n')[0].slice(0, 60), body: bb, createdAt: ctx.timestamp });
});

/** Throw away a note: your own, or any as the SM. */
export const deleteNote = spacetimedb.reducer({ noteId: t.u64() }, (ctx, { noteId }) => {
  const n = ctx.db.note.id.find(noteId);
  if (!n) throw new SenderError('That note is gone.');
  if (!n.author.isEqual(ctx.sender) && !isSm(ctx)) throw new SenderError("That isn't your note.");
  ctx.db.note.id.delete(noteId);
});
