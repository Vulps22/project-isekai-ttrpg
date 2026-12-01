import type { ReactNode } from 'react';
import { useGame } from '@/game/GameContext';

/** **bold** and _italic_ inside a line. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|_[^_]+_)/g).map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (/^_[^_]+_$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());

/** The small slice of Markdown the knowledgebase uses. */
function renderMarkdown(md: string): ReactNode[] {
  const lines = md.split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const take = (test: (l: string) => boolean) => {
      const block: string[] = [];
      while (i < lines.length && test(lines[i])) block.push(lines[i++]);
      return block;
    };
    if (!line.trim()) {
      i++;
    } else if (/^#{2,}\s/.test(line)) {
      out.push(<h3 key={i} className="pt-1 text-sm font-semibold">{inline(line.replace(/^#+\s+/, ''))}</h3>);
      i++;
    } else if (/^\s*[-*]\s/.test(line)) {
      const key = i;
      const block = take(l => /^\s*[-*]\s/.test(l));
      out.push(
        <ul key={key} className="list-disc space-y-1 pl-5 text-sm">
          {block.map((l, j) => <li key={j}>{inline(l.replace(/^\s*[-*]\s+/, ''))}</li>)}
        </ul>
      );
    } else if (/^\s*\d+\.\s/.test(line)) {
      const key = i;
      const block = take(l => /^\s*\d+\.\s/.test(l));
      out.push(
        <ol key={key} className="list-decimal space-y-1 pl-5 text-sm">
          {block.map((l, j) => <li key={j}>{inline(l.replace(/^\s*\d+\.\s+/, ''))}</li>)}
        </ol>
      );
    } else if (/^\s*\|/.test(line)) {
      const key = i;
      const block = take(l => /^\s*\|/.test(l)).filter(l => !/^\s*\|[\s|:-]+\|\s*$/.test(l));
      const [head, ...rows] = block.map(cells);
      out.push(
        <table key={key} className="text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              {head.map((h, j) => <th key={j} className="pb-1 pr-6 font-medium">{inline(h)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, j) => (
              <tr key={j} className="border-t border-border/50">
                {row.map((c, k) => <td key={k} className="py-1 pr-6 tabular-nums">{inline(c)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      );
    } else if (/^\s*>/.test(line)) {
      const key = i;
      const block = take(l => /^\s*>/.test(l));
      out.push(
        <blockquote key={key} className="border-l-2 border-border pl-3 text-sm text-muted-foreground">
          {inline(block.map(l => l.replace(/^\s*>\s?/, '')).join(' '))}
        </blockquote>
      );
    } else {
      out.push(<p key={i} className="text-sm">{inline(line.trim())}</p>);
      i++;
    }
  }
  return out;
}

/** One knowledgebase article (a rule or lore), opened in the detail panel. */
export function RuleDetail({ ruleId }: { ruleId: string }) {
  const g = useGame();
  const rule = g.articles.find(a => a.id === ruleId);
  if (!rule) return <p className="text-sm text-muted-foreground">You don't know about that.</p>;
  return (
    <div className="space-y-3 pr-8">
      <div>
        <p className="text-xs uppercase tracking-widest text-muted-foreground">{rule.kind === 'lore' ? 'Lore' : 'Rule'}</p>
        <h2 className="text-lg font-bold">{rule.title}</h2>
      </div>
      {renderMarkdown(rule.body)}
    </div>
  );
}
