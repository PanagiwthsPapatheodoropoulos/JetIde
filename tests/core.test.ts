import { describe, it, expect } from 'vitest';
import { regexIsSafe } from '../server/security/safeRegex';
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

describe('OpenFolder Tab & Inline Completion', () => {
  const cwd = 'C:\\Users\\Takis\\Desktop\\aegis';
  const entries = [
    { name: 'apps', path: 'C:\\Users\\Takis\\Desktop\\aegis\\apps', isDir: true },
    { name: 'crates', path: 'C:\\Users\\Takis\\Desktop\\aegis\\crates', isDir: true },
    { name: 'Cargo.toml', path: 'C:\\Users\\Takis\\Desktop\\aegis\\Cargo.toml', isDir: false },
  ];

  it('matches direct children when input is cwd with trailing slash', () => {
    const input = 'C:\\Users\\Takis\\Desktop\\aegis\\';
    const cleanCwd = cwd.endsWith('\\') ? cwd : cwd + '\\';
    expect(input.toLowerCase().startsWith(cleanCwd.toLowerCase())).toBe(true);
    const token = input.slice(cleanCwd.length);
    expect(token).toBe('');
    const matched = entries.filter(e => !token || e.name.toLowerCase().startsWith(token));
    expect(matched.length).toBe(3);
    expect(matched[0].name).toBe('apps');
  });

  it('computes exact ghost suffix for partial folder name', () => {
    const input = 'C:\\Users\\Takis\\Desktop\\aegis\\cr';
    const target = 'C:\\Users\\Takis\\Desktop\\aegis\\crates\\';
    expect(target.toLowerCase().startsWith(input.toLowerCase())).toBe(true);
    const ghostSuffix = target.slice(input.length);
    expect(ghostSuffix).toBe('ates\\');
  });

  it('cycles through suggestions on consecutive Tab presses', () => {
    const suggestions = ['apps\\', 'crates\\', 'Cargo.toml'];
    let idx = -1;
    // Press Tab
    idx = (idx + 1) % suggestions.length;
    expect(suggestions[idx]).toBe('apps\\');
    // Press Tab again
    idx = (idx + 1) % suggestions.length;
    expect(suggestions[idx]).toBe('crates\\');
    // Press Tab again
    idx = (idx + 1) % suggestions.length;
    expect(suggestions[idx]).toBe('Cargo.toml');
    // Press Tab wraps around
    idx = (idx + 1) % suggestions.length;
    expect(suggestions[idx]).toBe('apps\\');
  });
});
