import { type MoveOptions, type PlannedEdit, type MovePlan, makeMapper, getWorkspaceFiles } from './helpers';
import { tsPass } from './tsPass';
import { pyPass } from './pyPass';
import { javaPass } from './javaPass';

export type { MoveOptions, PlannedEdit, MovePlan };
export { makeMapper };

// ===================================================================== entry point
/** Computes every text edit needed for the move WITHOUT touching the disk. */
export async function planMove(ws: string, src: string, dest: string, opt: MoveOptions): Promise<MovePlan> {
  const map = makeMapper(src, dest);
  const files = await getWorkspaceFiles(ws);
  const plan: MovePlan = new Map();
  if (opt.imports) {
    await tsPass(ws, files, map, plan);
    await pyPass(ws, files, src, dest, map, plan);
  }
  await javaPass(files, src, map, opt, plan);
  return plan;
}
