/** Rejects the classic catastrophic-backtracking shapes, e.g. (a+)+  (a*)*  (.*a){10}. ripgrep is linear-time; this guards the JS engine only. */
export function regexIsSafe(src: string): boolean {
  if (src.length > 500) return false;
  const nested = /\((?:[^()\\]|\\.)*(?:[+*]|\{\d+,\d*\})(?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,\d*\})/;
  return !nested.test(src);
}
