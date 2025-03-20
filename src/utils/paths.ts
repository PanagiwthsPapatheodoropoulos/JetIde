export const sepOf = (p: string): '\\' | '/' =>
  /^[a-zA-Z]:[\\/]/.test(p) || (p.includes('\\') && !p.includes('/')) ? '\\' : '/';

export const joinPath = (base: string, ...parts: string[]): string => {
  const sep = sepOf(base);
  const head = base.replace(/[\\/]+$/, '');
  const tail = parts.map((p) => p.replace(/^[\\/]+|[\\/]+$/g, '')).filter(Boolean);
  return [head, ...tail].join(sep).replace(/[\\/]/g, sep);
};

export const dirname = (p: string): string => p.replace(/[\\/][^\\/]*$/, '') || p;

export const basename = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() || p;

export const isAbsolute = (p: string): boolean => /^([a-zA-Z]:[\\/]|[\\/]|~)/.test(p);
