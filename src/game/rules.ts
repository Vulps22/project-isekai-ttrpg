/**
 * The rules of the game for the Knowledge tab, read straight from the
 * knowledgebase pages in docs/knowledgebase/rules.
 */
export interface Rule {
  id: string;
  title: string;
  /** The page's Markdown, without its title line. */
  body: string;
}

const pages = import.meta.glob('../../docs/knowledgebase/rules/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export const RULES: Rule[] = Object.entries(pages)
  .map(([path, text]) => {
    const id = path.split('/').pop()!.replace(/\.md$/, '');
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const t = lines.findIndex(l => /^#\s/.test(l));
    const title = t >= 0 ? lines[t].replace(/^#\s+/, '').trim() : id;
    const body = (t >= 0 ? lines.slice(t + 1) : lines).join('\n').trim();
    return { id, title: title.charAt(0).toUpperCase() + title.slice(1), body };
  })
  .sort((a, b) => a.title.localeCompare(b.title));

/** Plain text of a page, for searching. */
export function plainText(md: string): string {
  return md.replace(/[*_>#|`]/g, ' ').replace(/-{3,}/g, ' ').replace(/\s+/g, ' ').trim();
}
