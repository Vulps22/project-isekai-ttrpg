import { useState } from 'react';
import { NotebookPen, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { sameId, useGame } from '@/game/GameContext';
import type { Note } from '@/module_bindings/types';

/** The Note button under the Fate log button, and the form it opens. The note belongs to `creatureId`. */
export function NoteButton({ creatureId }: { creatureId?: bigint }) {
  const g = useGame();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const submit = async () => {
    const ok = await g.call(conn => conn.reducers.createNote({ creatureId: creatureId ?? 0n, title, body }).then(() => true));
    if (!ok) return;
    setTitle('');
    setBody('');
    setOpen(false);
  };
  return (
    <>
      <Button size="sm" variant="secondary" className="shadow-lg" onClick={() => setOpen(true)}>
        <NotebookPen /> Note
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>New note{creatureId ? ` by ${g.creatureById.get(creatureId)?.name ?? ''}` : ''}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="note-title">Title</Label>
              <Input id="note-title" autoFocus value={title} onChange={e => setTitle(e.target.value)} maxLength={200} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="note-body">Note</Label>
              <Textarea id="note-body" rows={8} value={body} onChange={e => setBody(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={!title.trim() && !body.trim()}>
              Submit
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The creature that wrote a note, or the player for notes without one. */
export function noteWriter(g: ReturnType<typeof useGame>, n: Note) {
  if (n.creatureId !== 0n) return g.creatureById.get(n.creatureId)?.name ?? 'someone';
  return g.players.find(p => sameId(p.identity, n.author))?.name ?? 'someone';
}

/** A note, opened in the detail panel. */
export function NoteDetail({ noteId, onGone }: { noteId: bigint; onGone: () => void }) {
  const g = useGame();
  const n = g.notes.find(x => x.id === noteId);
  if (!n) return <p className="text-sm text-muted-foreground">That note is gone.</p>;
  return (
    <div className="space-y-3 pr-8">
      <div>
        <p className="text-xs uppercase tracking-widest text-muted-foreground">
          Note by {noteWriter(g, n)} · {n.createdAt.toDate().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
        </p>
        <h2 className="text-lg font-bold">{n.title}</h2>
      </div>
      <p className="whitespace-pre-wrap text-sm">{n.body}</p>
      <Button
        size="xs"
        variant="ghost"
        className="text-muted-foreground"
        onClick={async () => {
          if (await g.call(conn => conn.reducers.deleteNote({ noteId }).then(() => true))) onGone();
        }}
      >
        <Trash2 /> Delete note
      </Button>
    </div>
  );
}
