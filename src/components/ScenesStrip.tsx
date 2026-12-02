import { useState } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import type { Identity } from 'spacetimedb';
import { sameId, useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';
import type { Scene } from '@/module_bindings/types';

/**
 * The SM's Scenes drawer on top of the map. Opened, it lists every scene. Hover a
 * preview to send players there; click a scene's name to go there yourself.
 */
export function ScenesStrip() {
  const g = useGame();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-center">
      <button
        className="system-panel flex items-center gap-1 rounded-b-none border-b-0 px-4 py-1 text-xs uppercase tracking-widest text-primary"
        onClick={() => setOpen(o => !o)}
      >
        Scenes {open ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
      </button>
      <div className={cn('grid w-full transition-[grid-template-rows] duration-300 ease-out', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
        <div className="overflow-hidden">
          <div className="system-panel mb-2 w-full overflow-x-auto p-3">
            {g.scenes.length === 0 ? (
              <p className="p-2 text-sm text-muted-foreground">No scenes yet. Make one on the admin page.</p>
            ) : (
              <div className="flex gap-3">
                {g.scenes.map(s => <SceneCard key={String(s.id)} scene={s} />)}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SceneCard({ scene }: { scene: Scene }) {
  const g = useGame();
  const here = (identity: Identity) => g.playerScenes.some(p => sameId(p.identity, identity) && p.sceneId === scene.id);
  const send = (identity: Identity) => g.call(conn => conn.reducers.sendToScene({ identity, sceneId: scene.id }));
  const players = g.players.filter(p => !p.isSm);
  const mine = g.scene?.id === scene.id;
  return (
    <div className="w-64 shrink-0">
      <div className={cn('group relative aspect-video overflow-hidden rounded-md border bg-black/40', mine && 'ring-2 ring-primary')}>
        {scene.imageUrl ? (
          <img src={scene.imageUrl} alt="" className="size-full object-cover" draggable={false} />
        ) : (
          <div className="grid size-full place-items-center text-sm text-muted-foreground">No image</div>
        )}
        <div className="absolute inset-0 hidden flex-col gap-1 overflow-y-auto bg-[oklch(0.22_0.06_225/30%)] p-1.5 group-hover:flex">
          {players.length === 0 && <span className="m-auto rounded bg-[oklch(0.18_0.04_235)] px-2 py-1 text-sm">No players</span>}
          {players.map(p => (
            <button
              key={p.identity.toHexString()}
              className={cn(
                'flex items-center gap-1.5 rounded px-2 py-1 text-left text-sm font-medium shadow',
                here(p.identity)
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-[oklch(0.18_0.04_235)] text-foreground hover:bg-[oklch(0.28_0.06_225)]'
              )}
              onClick={() => send(p.identity)}
            >
              {here(p.identity) && <Check className="size-3.5" />}
              <span className="truncate">{p.name}</span>
            </button>
          ))}
        </div>
      </div>
      <button
        className={cn('mt-1.5 w-full truncate text-center text-base font-medium hover:text-primary', mine && 'text-primary')}
        title="Go there yourself"
        onClick={() => g.identity && send(g.identity)}
      >
        {scene.name}
      </button>
    </div>
  );
}
