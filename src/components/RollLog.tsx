import { Clover, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';

/** Every public roll at the table, newest first, with Luck and disadvantage buttons. */
export function RollLog() {
  const g = useGame();
  const rolls = [...g.rolls].sort((a, b) => Number(b.id - a.id)).slice(0, 60);
  return (
    <div className="system-panel p-3">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Fate log</h3>
      <ScrollArea className="h-72 pr-2">
        {rolls.length === 0 && <p className="text-sm text-muted-foreground">No rolls yet.</p>}
        <ul className="space-y-1.5">
          {rolls.map(r => {
            const c = g.creatureById.get(r.creatureId);
            const canLuck = r.luckable && !r.locked && !r.success && g.controls(c);
            return (
              <li key={String(r.id)} className="text-sm">
                <div className="flex items-start gap-2">
                  <span
                    className={cn(
                      'mt-0.5 rounded px-1.5 text-xs font-bold tabular-nums',
                      r.kind === 'speed' ? 'bg-muted' : r.success ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300'
                    )}
                  >
                    {r.kind === 'speed' ? r.roll : r.success ? 'PASS' : 'FAIL'}
                  </span>
                  <span className="flex-1">{r.text}</span>
                  {r.locked && <Lock className="mt-0.5 size-3.5 text-amber-300" />}
                </div>
                {(canLuck || (g.isSm && !r.locked && (r.kind === 'fate' || r.kind === 'attack'))) && (
                  <div className="mt-1 flex gap-2 pl-12">
                    {canLuck && (
                      <Button size="xs" variant="secondary" onClick={() => g.call(conn => conn.reducers.useLuck({ rollId: r.id }))}>
                        <Clover /> Use Luck
                      </Button>
                    )}
                    {g.isSm && !r.locked && (r.kind === 'fate' || r.kind === 'attack') && (
                      <Button size="xs" variant="ghost" onClick={() => g.call(conn => conn.reducers.smDisadvantage({ rollId: r.id }))}>
                        Disadvantage
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </ScrollArea>
    </div>
  );
}
