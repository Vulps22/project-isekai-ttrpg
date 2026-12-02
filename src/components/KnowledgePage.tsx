import { useMemo, useState } from 'react';
import { BookOpen, Eye, Gavel, NotebookPen, Search, Sparkles, Swords } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { sameId, useGame } from '@/game/GameContext';
import { cn } from '@/lib/utils';
import { DetailPanel, type Detail } from './DetailPanel';
import { noteWriter } from './Notes';
import { plainText } from '@/game/rules';

interface Entry {
  key: string;
  kind: 'note' | 'creature' | 'skill' | 'item' | 'lore' | 'rule';
  title: string;
  /** Extra words the search matches on (titles, species, descriptions). */
  words: string;
  sub: string;
  detail: Detail;
}

const KIND_ICON = { note: NotebookPen, creature: Eye, skill: Sparkles, item: Swords, lore: BookOpen, rule: Gavel } as const;
/** Entries a creature has to remember (Memory vs staleness); notes and rules are written down. */
const REMEMBERED = new Set<Entry['kind']>(['creature', 'skill', 'item', 'lore']);
const KIND_LABEL = { note: 'Notes', creature: 'Creatures', skill: 'Skills', item: 'Items', lore: 'Lore', rule: 'Rules' } as const;

/**
 * Everything I know: creatures I've appraised (as remembered), skills I've
 * come across, items, and, later, lore the SM has shared. Searchable.
 */
export function KnowledgePage() {
  const g = useGame();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Detail | null>(null);
  const [openKey, setOpenKey] = useState('');
  const mine = g.creatures.filter(c => c.owner && sameId(c.owner, g.identity));
  const actorId = mine[0]?.id;

  const entries = useMemo(() => {
    const out: Entry[] = [];
    const skillNames = new Set<string>();

    // Creatures I've looked at: newest look first, but the sheet merges them all.
    const seen = new Map<bigint, { name: string; words: string; at: number }>();
    for (const a of [...g.appraisals].sort((x, y) => Number(y.id - x.id))) {
      const snap = JSON.parse(a.snapshot) as {
        basics?: { name: string; species: string; className: string };
        titles?: string[];
        actions?: Array<{ name: string }>;
        skills?: Array<{ name: string }>;
      };
      for (const s of [...(snap.actions ?? []), ...(snap.skills ?? [])]) skillNames.add(s.name);
      const prev = seen.get(a.targetId);
      const b = snap.basics;
      const words = [...(b ? [b.name, b.species, b.className] : []), ...(snap.titles ?? [])].join(' ');
      if (!prev) {
        seen.set(a.targetId, {
          name: b?.name ?? g.creatureById.get(a.targetId)?.name ?? 'Someone',
          words,
          at: Number(a.createdAt.toDate()),
        });
      } else if (words) {
        prev.words += ` ${words}`;
      }
    }
    for (const [id, s] of seen) {
      // You don't need to remember yourself.
      if (!g.isSm && g.controls(g.creatureById.get(id))) continue;
      out.push({
        key: `c${id}`,
        kind: 'creature',
        title: s.name,
        words: s.words,
        sub: `Last looked at ${new Date(s.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`,
        detail: { kind: 'creature', id },
      });
    }

    // Skills: my own, anything I've seen on someone else, and anything used in front of me.
    for (const r of g.creatureSkills) {
      if (g.controls(g.creatureById.get(r.creatureId)) && !g.isSm) {
        const d = g.skillById.get(r.skillId);
        if (d) skillNames.add(d.name);
      }
    }
    for (const r of g.rolls) {
      const d = r.skillId ? g.skillById.get(r.skillId) : undefined;
      if (d && (r.kind !== 'insight' || g.controls(g.creatureById.get(r.creatureId)))) skillNames.add(d.name);
    }
    const known = g.isSm ? g.skills : g.skills.filter(s => skillNames.has(s.name));
    const items = new Set<string>();
    for (const s of known) {
      if (s.item) items.add(s.item);
      out.push({
        key: `s${s.id}`,
        kind: 'skill',
        title: s.name,
        words: `${s.description} ${s.item} ${s.element}`,
        sub: s.description,
        detail: { kind: 'skill', id: s.id },
      });
    }
    for (const name of items) {
      const by = known.filter(s => s.item === name).map(s => s.name);
      out.push({ key: `i${name}`, kind: 'item', title: name, words: by.join(' '), sub: by.join(', '), detail: { kind: 'item', name } });
    }
    // The rules of the game (pushed after the A to Z sort).
    const rules: Entry[] = [...g.articles].sort((a, b) => a.title.localeCompare(b.title)).map(r => {
      const text = plainText(r.body);
      return {
        key: `r${r.id}`,
        kind: r.kind === 'lore' ? 'lore' : 'rule',
        title: r.title,
        words: text,
        sub: text.slice(0, 120),
        detail: { kind: 'rule', id: r.id },
      };
    });

    // Everything else A to Z, then notes newest first.
    out.sort((a, b) => a.title.localeCompare(b.title));
    for (const n of [...g.notes].sort((a, b) => Number(b.id - a.id))) {
      const who = noteWriter(g, n);
      const when = n.createdAt.toDate().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
      out.push({
        key: `n${n.id}`,
        kind: 'note',
        title: n.title,
        words: `${n.body} ${who}`,
        sub: `${who} · ${when}`,
        detail: { kind: 'note', id: n.id },
      });
    }
    out.push(...rules);
    return out;
  }, [g]);

  const openKind = entries.find(e => e.key === openKey)?.kind;
  const forgotten =
    !g.isSm &&
    !!openKind &&
    REMEMBERED.has(openKind) &&
    g.knowledge.find(k => k.creatureId === actorId && k.key === openKey)?.recalled === false;

  const q = query.trim().toLowerCase();
  const hits = q ? entries.filter(e => `${e.title} ${e.words}`.toLowerCase().includes(q)) : entries;
  const groups = (['note', 'creature', 'skill', 'item', 'lore', 'rule'] as const).map(kind => ({ kind, list: hits.filter(e => e.kind === kind) }));

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_440px]">
      <div className="system-panel space-y-4 p-4">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            className="pl-9"
            placeholder="Search everything you know: a name, a title, a skill, a rule, a note…"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </div>
        {groups.map(({ kind, list }) => {
          const Icon = KIND_ICON[kind];
          return (
            <section key={kind}>
              <h3 className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                <Icon className="size-3.5" /> {KIND_LABEL[kind]} <span className="font-normal">({list.length})</span>
              </h3>
              {list.length === 0 ? (
                <p className="text-sm text-muted-foreground">{q ? 'Nothing matches.' : 'Nothing yet.'}</p>
              ) : (
                <ul className="divide-y divide-border/50">
                  {list.map(e => (
                    <li key={e.key}>
                      <button
                        className={cn(
                          'w-full rounded px-2 py-1.5 text-left hover:bg-muted/50',
                          openKey === e.key && 'bg-muted/60'
                        )}
                        onClick={() => {
                          setOpen(e.detail);
                          setOpenKey(e.key);
                          if (!g.isSm && actorId !== undefined && REMEMBERED.has(e.kind)) {
                            void g.call(conn => conn.reducers.recallKnowledge({ creatureId: actorId, key: e.key }));
                          }
                        }}
                      >
                        <div className="font-medium">{e.title}</div>
                        {e.sub && <div className="truncate text-xs text-muted-foreground">{e.sub}</div>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
        <section>
          <h3 className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            <BookOpen className="size-3.5" /> Lore
          </h3>
          <p className="text-sm text-muted-foreground">Lore the System Master shares with you will collect here.</p>
        </section>
      </div>

      <aside className="lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
        {open && forgotten ? (
          <p className="system-panel p-4 text-sm text-muted-foreground">
            {mine[0]?.name} can't remember this. Try again later.
          </p>
        ) : open ? (
          <DetailPanel detail={open} actorId={actorId} onOpen={setOpen} onClose={() => setOpen(null)} />
        ) : (
          <p className="system-panel p-4 text-sm text-muted-foreground">Pick something to recall it.</p>
        )}
      </aside>
    </div>
  );
}
