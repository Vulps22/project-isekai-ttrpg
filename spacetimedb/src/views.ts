import { t } from 'spacetimedb/server';
import spacetimedb, { appraisal, channel, chatMessage, note, notification, queuedEvent, request } from './schema';

/** Your own notifications only. */
export const myNotifications = spacetimedb.view(
  { name: 'my_notifications', public: true },
  t.array(notification.rowType),
  ctx => [...ctx.db.notification.byRecipient.filter(ctx.sender)]
);

/** Requests you made or must answer. The SM sees every request. */
export const myRequests = spacetimedb.view(
  { name: 'my_requests', public: true },
  t.array(request.rowType),
  ctx => {
    if (ctx.db.player.identity.find(ctx.sender)?.isSm) return [...ctx.db.request.iter()];
    const rows = [...ctx.db.request.byResponder.filter(ctx.sender), ...ctx.db.request.byRequester.filter(ctx.sender)];
    return rows.filter((r, i) => rows.findIndex(x => x.id === r.id) === i);
  }
);

/** What your Appraisals and Insights have shown you. */
export const myAppraisals = spacetimedb.view(
  { name: 'my_appraisals', public: true },
  t.array(appraisal.rowType),
  ctx => [...ctx.db.appraisal.byViewer.filter(ctx.sender)]
);

/** The SM's queue. Empty for players, so changes stay behind the scenes. */
export const smQueue = spacetimedb.view(
  { name: 'sm_queue', public: true },
  t.array(queuedEvent.rowType),
  ctx => (ctx.db.player.identity.find(ctx.sender)?.isSm ? [...ctx.db.queuedEvent.iter()] : [])
);

/** Your own notes. The SM sees everyone's. */
export const myNotes = spacetimedb.view(
  { name: 'my_notes', public: true },
  t.array(note.rowType),
  ctx => (ctx.db.player.identity.find(ctx.sender)?.isSm ? [...ctx.db.note.iter()] : [...ctx.db.note.byAuthor.filter(ctx.sender)])
);

/** Creature ids this person speaks for: their own, or every creature for the SM. */
function myCreatureIds(ctx: { db: any; sender: any }): Set<bigint> | 'all' {
  if (ctx.db.player.identity.find(ctx.sender)?.isSm) return 'all';
  const out = new Set<bigint>();
  for (const c of ctx.db.creature.iter()) if (c.owner && c.owner.isEqual(ctx.sender)) out.add(c.id);
  return out;
}

/** Links (Telepathy and the like) with one of your creatures at either end. */
export const myChannels = spacetimedb.view(
  { name: 'my_channels', public: true },
  t.array(channel.rowType),
  ctx => {
    const mine = myCreatureIds(ctx);
    if (mine === 'all') return [...ctx.db.channel.iter()];
    const rows = [...mine].flatMap(id => [...ctx.db.channel.byA.filter(id), ...ctx.db.channel.byB.filter(id)]);
    return rows.filter((r, i) => rows.findIndex(x => x.id === r.id) === i);
  }
);

/** Messages down those links. */
export const myMessages = spacetimedb.view(
  { name: 'my_messages', public: true },
  t.array(chatMessage.rowType),
  ctx => {
    const mine = myCreatureIds(ctx);
    if (mine === 'all') return [...ctx.db.chatMessage.iter()];
    const ids = new Set<bigint>();
    for (const id of mine) {
      for (const ch of ctx.db.channel.byA.filter(id)) ids.add(ch.id);
      for (const ch of ctx.db.channel.byB.filter(id)) ids.add(ch.id);
    }
    return [...ids].flatMap(id => [...ctx.db.chatMessage.byChannel.filter(id)]);
  }
);
