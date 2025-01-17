import { describe, it, expect } from 'vitest';
import { regexIsSafe } from '../server/safeRegex';
import { webBase } from '../src/utils/gitHost';
import { computeGutterChanges } from '../src/utils/blameSync';
import { parseCompilerOutput } from '../src/utils/compilerOutput';

describe('regexIsSafe', () => {
  it('rejects nested quantifiers', () => expect(regexIsSafe('(a+)+')).toBe(false));
  it('accepts plain patterns', () => expect(regexIsSafe('foo.*bar')).toBe(true));
});
describe('webBase', () => {
  it('handles ssh and https remotes', () => {
    expect(webBase('git@github.com:me/repo.git')?.base).toBe('https://github.com/me/repo');
    expect(webBase('https://github.com/me/repo.git')?.base).toBe('https://github.com/me/repo');
  });
});
describe('computeGutterChanges', () => {
  it('marks an appended line as added', () => {
    expect(computeGutterChanges('a\nb', 'a\nb\nc')).toEqual([{ startLine: 3, endLine: 3, type: 'added' }]);
  });
});
describe('parseCompilerOutput', () => {
  it('parses tsc', () => {
    expect(parseCompilerOutput("src/a.ts(12,5): error TS2304: Cannot find name 'x'.")[0]).toMatchObject({ line: 12, col: 5, severity: 'error' });
  });
  it('parses gcc', () => {
    expect(parseCompilerOutput("main.c:7:3: error: expected ';'")[0]).toMatchObject({ line: 7, col: 3, severity: 'error' });
  });
});
