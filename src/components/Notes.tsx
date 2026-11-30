import { useState } from 'react';
import { NotebookPen, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { sameId, useGame } from '@/game/GameContext';

/** The Note button under the Fate log button, and the form it opens. */
export function NoteButton() {
  const g = useGame();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const submit = async () => {
    const ok = await g.call(conn => conn.reducers.createNote({ title, body }).then(() => true));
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
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>New note</DialogTitle>
            <DialogDescription>Private to you{g.isSm ? '' : ' (and the System Master)'}. It goes in your Knowledge tab.</DialogDescription>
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

/** Who wrote a note, for the SM's eyes. */
export function noteAuthor(g: ReturnType<typeof useGame>, author: { toHexString(): string }) {
  return g.players.find(p => p.identity.toHexString() === author.toHexString())?.name ?? 'someone';
}

/** A note, opened in the detail panel. */
export function NoteDetail({ noteId, onGone }: { noteId: bigint; onGone: () => void }) {
  const g = useGame();
  const n = g.notes.find(x => x.id === noteId);
  if (!n) return <p className="text-sm text-muted-foreground">That note is gone.</p>;
  const mine = sameId(n.author, g.identity);
  return (
    <div className="space-y-3 pr-8">
      <div>
        <p className="text-xs uppercase tracking-widest text-muted-foreground">
          Note{!mine && ` by ${noteAuthor(g, n.author)}`} · {n.createdAt.toDate().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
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
