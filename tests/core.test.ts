import { describe, it, expect } from 'vitest';
import { regexIsSafe } from '../server/safeRegex';
import { webBase, pullRequestUrl } from '../src/utils/gitHost';
import { alignLines } from '../src/utils/blameSync';
import { fuzzyScore } from '../src/utils/fuzzy';

describe('regexIsSafe', () => {
  it('accepts plain patterns', () => expect(regexIsSafe('foo\\d+bar')).toBe(true));
  it('rejects nested quantifiers', () => {
    expect(regexIsSafe('(a+)+')).toBe(false);
    expect(regexIsSafe('(.*a)*')).toBe(false);
  });
});

describe('gitHost', () => {
  it('maps ssh and https remotes to a web base', () => {
    expect(webBase('git@github.com:owner/repo.git')).toEqual({ host: 'github.com', base: 'https://github.com/owner/repo' });
    expect(webBase('https://gitlab.com/a/b.git')?.base).toBe('https://gitlab.com/a/b');
  });
  it('builds a pull request url', () => {
    const w = webBase('git@github.com:o/r.git')!;
    expect(pullRequestUrl(w, 'feature/x')).toBe('https://github.com/o/r/compare/feature/x?expand=1');
  });
});

describe('alignLines', () => {
  it('shifts blame past an inserted line', () => {
    const m = alignLines('a\nb\nc', 'a\nX\nb\nc');
    expect(m.get(3)).toBe(2);
    expect(m.get(2)).toBeUndefined();
  });
});

describe('fuzzyScore', () => {
  it('matches subsequences only', () => {
    expect(fuzzyScore('abc', 'a_b_c')).toBeGreaterThanOrEqual(0);
    expect(fuzzyScore('xyz', 'abc')).toBe(-1);
  });
});
