import { useGame } from '@/game/GameContext';
import { RULES, ruleWords } from '@/game/rules';

/** One rule of the game, opened in the detail panel. */
export function RuleDetail({ ruleId }: { ruleId: string }) {
  const g = useGame();
  const rule = RULES.find(r => r.id === ruleId);
  if (!rule) return <p className="text-sm text-muted-foreground">No such rule.</p>;
  const blocks = rule.body(ruleWords(g)).split(/\n\s*\n/);
  return (
    <div className="space-y-3 pr-8">
      <div>
        <p className="text-xs uppercase tracking-widest text-muted-foreground">Rule</p>
        <h2 className="text-lg font-bold">{rule.title}</h2>
      </div>
      {blocks.map((b, i) => {
        const lines = b.split('\n');
        if (lines.every(l => l.startsWith('- '))) {
          return (
            <ul key={i} className="list-disc space-y-1 pl-5 text-sm">
              {lines.map((l, j) => <li key={j}>{l.slice(2)}</li>)}
            </ul>
          );
        }
        if (lines.every(l => l.startsWith('| '))) {
          const [head, ...rows] = lines.map(l => l.slice(2).split(' | '));
          return (
            <table key={i} className="text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  {head.map((h, j) => <th key={j} className="pb-1 pr-6 font-medium">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, j) => (
                  <tr key={j} className="border-t border-border/50">
                    {row.map((c, k) => <td key={k} className="py-1 pr-6 tabular-nums">{c}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }
        return <p key={i} className="text-sm">{b}</p>;
      })}
    </div>
  );
}
