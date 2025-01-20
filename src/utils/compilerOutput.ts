export interface BuildProblem {
  id: string;
  message: string;
  severity: 'error' | 'warning';
  fileName: string;
  filePath: string;
  line: number;
  col: number;
  source: string;
}

/**
 * Parses raw terminal compiler/build output (javac, tsc, gcc, python, cargo/rustc, go, etc.)
 * into structured BuildProblem objects.
 */
export function parseCompilerOutput(output: string, baseDir: string = ''): BuildProblem[] {
  if (!output || typeof output !== 'string') return [];
  const lines = output.split(/\r?\n/);
  const problems: BuildProblem[] = [];
  const seen = new Set<string>();

  const pathIsAbs = (p: string) => /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('/');
  const toAbs = (p: string) => {
    if (!p) return '';
    if (pathIsAbs(p)) return p;
    return baseDir ? `${baseDir.replace(/[\\/]$/, '')}/${p.replace(/^[\\/]/, '')}` : p;
  };

  const add = (p: Omit<BuildProblem, 'id'>) => {
    const key = `${p.filePath || p.fileName}:${p.line}:${p.col}:${p.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    problems.push({
      ...p,
      id: `build-${problems.length}-${key}`,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // 1. Rust / cargo style: `error[E0425]: cannot find value ... --> src/main.rs:12:5`
    const rustLocMatch = line.match(/^-->\s+([^:]+):(\d+):(\d+)/);
    if (rustLocMatch && i > 0) {
      const prevLine = lines[i - 1].trim();
      const prevMatch = prevLine.match(/^(error|warning)(?:\[\w+\])?: (.+)$/);
      if (prevMatch) {
        const rawPath = rustLocMatch[1].trim();
        const fileName = rawPath.split(/[\\/]/).pop() || rawPath;
        add({
          message: prevMatch[2].trim(),
          severity: prevMatch[1] === 'error' ? 'error' : 'warning',
          fileName,
          filePath: toAbs(rawPath),
          line: parseInt(rustLocMatch[2], 10),
          col: parseInt(rustLocMatch[3], 10),
          source: 'cargo',
        });
        continue;
      }
    }

    // 2. TypeScript / GCC / Clang style: `path/to/file.ts(12,5): error TS2304: Cannot find name 'x'.`
    // or `path/to/file.ts:12:5 - error TS2304: Cannot find name 'x'.`
    const tsMatch = line.match(/^([a-zA-Z]:[\\/][^:(]+|[^\s:(]+)(?:\((\d+),(\d+)\)|:(\d+):(\d+))(?::\s*|\s+-\s+|\s+)(error|warning)(?:\s+([A-Za-z0-9]+))?:\s*(.+)$/i);
    if (tsMatch) {
      const rawPath = tsMatch[1].trim();
      const l = parseInt(tsMatch[2] || tsMatch[4], 10);
      const c = parseInt(tsMatch[3] || tsMatch[5], 10);
      const sev = tsMatch[6].toLowerCase() === 'error' ? 'error' : 'warning';
      const msg = (tsMatch[7] ? `[${tsMatch[7]}] ` : '') + tsMatch[8].trim();
      const fileName = rawPath.split(/[\\/]/).pop() || rawPath;
      add({
        message: msg,
        severity: sev,
        fileName,
        filePath: toAbs(rawPath),
        line: l,
        col: c,
        source: tsMatch[7] ? 'tsc' : 'compiler',
      });
      continue;
    }

    // 3. Javac style: `[ERROR] /path/to/File.java:[12,5] cannot find symbol` or `File.java:12: error: cannot find symbol`
    const javacMatch = line.match(/^(?:\[(ERROR|WARNING)\]\s+)?([a-zA-Z]:[\\/][^:]+|[^\s:]+\.java):(?:\[(\d+),(\d+)\]|(\d+):(?:\s*(error|warning):)?)\s*(.+)$/i);
    if (javacMatch) {
      const rawSev = javacMatch[1] || javacMatch[6] || 'ERROR';
      const rawPath = javacMatch[2].trim();
      const l = parseInt(javacMatch[3] || javacMatch[5], 10);
      const c = javacMatch[4] ? parseInt(javacMatch[4], 10) : 1;
      const msg = javacMatch[7].trim();
      const fileName = rawPath.split(/[\\/]/).pop() || rawPath;
      add({
        message: msg,
        severity: rawSev.toUpperCase() === 'ERROR' ? 'error' : 'warning',
        fileName,
        filePath: toAbs(rawPath),
        line: l,
        col: c,
        source: 'javac',
      });
      continue;
    }

    // 4. Python Traceback: `File "path/to/file.py", line 12, in <module>`
    const pyMatch = line.match(/^File "([^"]+)", line (\d+)(?:, in (.+))?/);
    if (pyMatch) {
      const rawPath = pyMatch[1].trim();
      const lineNum = parseInt(pyMatch[2], 10);
      const fileName = rawPath.split(/[\\/]/).pop() || rawPath;
      // Look ahead for the error type line (e.g., ValueError: ...)
      let errMsg = 'Python Exception';
      for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
        const next = lines[j].trim();
        if (/^[A-Za-z0-9_]+Error:/.test(next) || /^[A-Za-z0-9_]+Exception:/.test(next)) {
          errMsg = next;
          break;
        }
      }
      add({
        message: errMsg,
        severity: 'error',
        fileName,
        filePath: toAbs(rawPath),
        line: lineNum,
        col: 1,
        source: 'python',
      });
      continue;
    }

    // 5. Go compiler: `path/to/file.go:12:5: undefined: myVar`
    const goMatch = line.match(/^([a-zA-Z]:[\\/][^:]+|[^\s:]+\.go):(\d+):(\d+):\s*(.+)$/i);
    if (goMatch) {
      const rawPath = goMatch[1].trim();
      const l = parseInt(goMatch[2], 10);
      const c = parseInt(goMatch[3], 10);
      const msg = goMatch[4].trim();
      const fileName = rawPath.split(/[\\/]/).pop() || rawPath;
      add({
        message: msg,
        severity: 'error',
        fileName,
        filePath: toAbs(rawPath),
        line: l,
        col: c,
        source: 'go',
      });
      continue;
    }
  }

  return problems;
}
