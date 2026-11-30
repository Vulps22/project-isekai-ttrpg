import { Clover, Lock, ScrollText, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';

/**
 * The Fate log: every roll at the table, newest first.
 * Status | Description | Challenge (SM only) | Fate.
 */
export function RollLog({ onClose }: { onClose: () => void }) {
  const g = useGame();
  // Insight is covert: only the side using it sees the roll.
  const rolls = [...g.rolls].filter(r => r.kind !== 'insight' || g.controls(g.creatureById.get(r.creatureId))).sort((a, b) => Number(b.id - a.id)).slice(0, 100);
  return (
    <div className="system-panel flex max-h-full flex-col bg-background/95 p-3 backdrop-blur">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Fate log</h3>
        <Button size="icon-sm" variant="ghost" title="Close" onClick={onClose}>
          <X />
        </Button>
      </div>
      {rolls.length === 0 ? (
        <p className="text-sm text-muted-foreground">No rolls yet.</p>
      ) : (
        <div className="min-h-0 overflow-y-auto pr-4">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-background">
              <tr className="text-left text-xs text-muted-foreground">
                <th className="pb-1 pr-2 font-medium">Status</th>
                <th className="pb-1 pr-2 font-medium">Description</th>
                {g.isSm && <th className="pb-1 pr-2 text-right font-medium">Challenge</th>}
                <th className="pb-1 text-right font-medium">Fate</th>
              </tr>
            </thead>
            <tbody>
              {rolls.map(r => {
                const c = g.creatureById.get(r.creatureId);
                const canLuck = r.luckable && !r.locked && !r.success && g.controls(c);
                const speed = r.kind === 'speed';
                return (
                  <tr key={String(r.id)} className="border-t border-border/50 align-top">
                    <td className="py-1.5 pr-2">
                      <span
                        className={cn(
                          'rounded px-1.5 text-xs font-bold',
                          speed ? 'bg-muted' : r.success ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300'
                        )}
                      >
                        {speed ? 'SPEED' : r.pending ? '…' : r.success ? 'PASS' : 'FAIL'}
                      </span>
                    </td>
                    <td className="py-1.5 pr-2">
                      <span className="flex items-start gap-1">
                        {r.description || r.text}
                        {r.locked && <Lock className="mt-0.5 size-3.5 shrink-0 text-amber-300" />}
                      </span>
                      {canLuck && (
                        <Button size="xs" variant="secondary" className="mt-1" onClick={() => g.call(conn => conn.reducers.useLuck({ rollId: r.id }))}>
                          <Clover /> Use Luck
                        </Button>
                      )}
                    </td>
                    {g.isSm && (
                      <td className="py-1.5 pr-2 text-right tabular-nums text-muted-foreground" title={`Needs ${r.level} or under, rolling 1 to ${r.ceiling}`}>
                        {speed ? '—' : r.pending ? 'waiting' : `${r.level} / ${r.ceiling}`}
                      </td>
                    )}
                    <td className="py-1.5 text-right font-semibold tabular-nums text-primary">{r.pending ? '?' : r.roll}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The button in the map's top-right corner. */
export function RollLogButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <Button size="sm" variant={open ? 'default' : 'secondary'} className="shadow-lg" onClick={onClick}>
      <ScrollText /> Fate log
    </Button>
  );
}
