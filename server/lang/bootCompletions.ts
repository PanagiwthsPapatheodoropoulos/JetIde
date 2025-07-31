import * as fs from 'fs';
import * as path from 'path';
import { indexWorkspaceSymbols } from '../languageEngine/languageDefinitionEngine';
import { resolveNpmPackageDir } from '../lspBootstrap/lspBootstrap';

const MONACO_GRAMMAR: Record<string, string> = { typescriptreact: 'typescript', javascriptreact: 'javascript', c: 'cpp' };
const grammarCache = new Map<string, string[]>();

/** Keywords come from the Monarch grammar Monaco itself ships; the small table below only fills gaps. */
function keywordsFor(language: string): string[] {
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(language)) return [];          // `language` comes from the request: never build a path from it unchecked
  let list = grammarCache.get(language);
  if (list) return list;
  const found = new Set<string>();
  try {
    const dir = resolveNpmPackageDir('monaco-editor');
    const id = MONACO_GRAMMAR[language] ?? language;
    const file = dir ? path.join(dir, 'esm', 'vs', 'basic-languages', id, `${id}.js`) : '';
    if (file && fs.existsSync(file)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/\b(?:keywords|typeKeywords|constants)\s*:\s*\[([^\]]*)\]/g)) {
        for (const w of m[1].matchAll(/['"]([A-Za-z_][\w-]*)['"]/g)) found.add(w[1]);
      }
    }
  } catch {}
  for (const k of KEYWORDS[language] ?? []) found.add(k);
  list = [...found];
  grammarCache.set(language, list);
  return list;
}

export interface BootItem {
  label: string; kind: number; detail: string;
  insertText?: string; insertTextFormat?: number; sortText: string;
}

const kw = (s: string) => s.split(/\s+/);

/** DATA only (no logic per language). Monaco kinds: Keyword = 17, Snippet = 27. */
const KEYWORDS: Record<string, string[]> = {
  java: kw('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits yield null true false'),
  kotlin: kw('as break class continue do else false for fun if in interface is null object package return super this throw true try typealias val var when while by catch constructor finally import init abstract annotation companion data enum final infix inline inner internal lateinit open operator override private protected public sealed suspend vararg it'),
  python: kw('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self'),
  typescript: kw('any as async await boolean break case catch class const continue declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface is keyof let namespace never new null number of private protected public readonly return satisfies set static string super switch symbol this throw true try type typeof undefined unknown var void while yield'),
  javascript: kw('async await break case catch class const continue debugger default delete do else export extends false finally for function if import in instanceof let new null return static super switch this throw true try typeof undefined var void while with yield'),
  rust: kw('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'),
  go: kw('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false iota make new len cap append copy delete panic recover error string int int64 int32 float64 bool byte rune any'),
  c: kw('auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while NULL'),
  cpp: kw('and auto bool break case catch char class const constexpr continue decltype default delete do double else enum explicit extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while'),
  csharp: kw('abstract as async await base bool break byte case catch char class const continue decimal default delegate do double else enum event false finally float for foreach if in int interface internal is lock long namespace new null object out override private protected public readonly record ref return sealed short static string struct switch this throw true try typeof using var virtual void while'),
  php: kw('abstract and array as break case catch class clone const continue default do echo else elseif empty enum extends final finally fn for foreach function global if implements include instanceof interface isset match namespace new null private protected public readonly require return static switch throw trait true false try use var while yield'),
  ruby: kw('alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require attr_accessor attr_reader attr_writer'),
  swift: kw('associatedtype class deinit enum extension fileprivate func import init inout internal let open private protocol public static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as false is nil self super throw throws true try'),
  dart: kw('abstract as assert async await break case catch class const continue default do dynamic else enum extends false final finally for if implements import in is late library mixin new null on required return static super switch this throw true try typedef var void while with yield'),
  lua: kw('and break do else elseif end false for function goto if in local nil not or repeat return then true until while'),
  shell: kw('if then else elif fi case esac for while until do done function in select break continue return exit local export readonly declare unset alias cd echo set trap source'),
  json: kw('true false null'),
  yaml: kw('true false null'),
};

const SNIPPETS: Record<string, Array<[string, string]>> = {
  java: [['sout', 'System.out.println(${1});'], ['main', 'public static void main(String[] args) {\n\t$0\n}'], ['fori', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n\t$0\n}']],
  kotlin: [['main', 'fun main() {\n\t$0\n}'], ['fun', 'fun ${1:name}(${2}) {\n\t$0\n}']],
  python: [['main', 'if __name__ == "__main__":\n\t$0'], ['def', 'def ${1:name}(${2}):\n\t$0'], ['class', 'class ${1:Name}:\n\tdef __init__(self${2}):\n\t\t$0']],
  typescript: [['fn', 'function ${1:name}(${2}) {\n\t$0\n}'], ['afn', 'const ${1:name} = (${2}) => {\n\t$0\n};'], ['log', 'console.log($0);']],
  javascript: [['fn', 'function ${1:name}(${2}) {\n\t$0\n}'], ['afn', 'const ${1:name} = (${2}) => {\n\t$0\n};'], ['log', 'console.log($0);']],
  rust: [['fn', 'fn ${1:name}(${2}) {\n\t$0\n}'], ['println', 'println!("{}", $0);']],
  go: [['func', 'func ${1:name}(${2}) {\n\t$0\n}'], ['iferr', 'if err != nil {\n\t$0\n}']],
  c: [['main', 'int main(int argc, char **argv) {\n\t$0\n\treturn 0;\n}']],
  cpp: [['main', 'int main() {\n\t$0\n\treturn 0;\n}'], ['cout', 'std::cout << $0 << std::endl;']],
  csharp: [['cw', 'Console.WriteLine($0);'], ['prop', 'public ${1:string} ${2:Name} { get; set; }']],
  php: [['func', 'function ${1:name}(${2}) {\n\t$0\n}']],
  ruby: [['def', 'def ${1:name}\n\t$0\nend']],
  lua: [['fn', 'function ${1:name}(${2})\n\t$0\nend']],
  shell: [['if', 'if [ ${1:cond} ]; then\n\t$0\nfi']],
};

// project symbols are only offered to files of the same language family
const LANG_FAMILY: Record<string, string> = {
  typescript: 'js', javascript: 'js', typescriptreact: 'js', javascriptreact: 'js',
  java: 'java', python: 'py', rust: 'rs', go: 'go', csharp: 'cs',
};
const EXT_FAMILY: Record<string, string> = {
  '.ts': 'js', '.tsx': 'js', '.js': 'js', '.jsx': 'js', '.java': 'java', '.py': 'py', '.rs': 'rs', '.go': 'go', '.cs': 'cs',
};
const SYMBOL_KIND: Record<string, number> = { class: 5, interface: 7, component: 5, function: 1, method: 0, variable: 4, type: 7, annotation: 5 };

/**
 * The ONLY completion fallback (server missing or still booting): keywords + snippets + project symbols.
 * Nothing is offered after "." / "::" / "@" (only a real server knows members).
 */
export function bootCompletions(language: string, linePrefix: string, workspacePath: string): BootItem[] {
  if (/(?:\.|::|->)[\w$]*$/.test(linePrefix) || /[@#][\w$]*$/.test(linePrefix)) return [];
  const word = linePrefix.match(/[A-Za-z0-9_$]*$/)?.[0] ?? '';
  const q = word.toLowerCase();
  const out: BootItem[] = [];

  for (const k of keywordsFor(language)) {
    if (!q || k.toLowerCase().startsWith(q)) out.push({ label: k, kind: 17, detail: `${language} keyword`, sortText: `2_${k}` });
  }
  for (const [label, body] of SNIPPETS[language] ?? []) {
    if (!q || label.startsWith(q)) out.push({ label, kind: 27, detail: 'snippet', insertText: body, insertTextFormat: 2, sortText: `3_${label}` });
  }

  const family = LANG_FAMILY[language];
  if (family && workspacePath && q.length >= 2) {
    try {
      let n = 0;
      for (const [name, defs] of indexWorkspaceSymbols(workspacePath).symbols) {
        if (!name.toLowerCase().includes(q)) continue;
        const d = defs.find((x) => EXT_FAMILY[path.extname(x.filePath).toLowerCase()] === family);
        if (!d) continue;
        out.push({ label: name, kind: SYMBOL_KIND[d.kind] ?? 5, detail: d.signature || d.kind, insertText: name, sortText: `1_${name}` });
        if (++n >= 200) break;
      }
    } catch {}
  }
  return out;
}

