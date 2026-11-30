import { t } from 'spacetimedb/server';
import spacetimedb, { appraisal, note, notification, queuedEvent, request } from './schema';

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
