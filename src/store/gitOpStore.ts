let currentOp: string | null = null;
export const setCurrentOp = (op: string | null) => { currentOp = op; };
export const takeCurrentOp = (): string | null => {
  const op = currentOp;
  currentOp = null;
  return op;
};
