import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS build script
import { buildKnowledgebase } from '../../scripts/sync-knowledgebase.mjs';

describe('knowledgebase', () => {
  it('matches docs/knowledgebase/rules (run npm run kb:sync)', () => {
    const current = readFileSync(join(__dirname, 'knowledgebase.generated.ts'), 'utf8');
    expect(current).toBe(buildKnowledgebase());
  });
});
