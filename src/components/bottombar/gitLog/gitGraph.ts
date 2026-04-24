import { GitCommit } from '../../../types/ide';

export const ROW_H = 26;
export const LANE_W = 14;
export const LANE_VARS = ['--jb-blue', '--jb-purple', '--jb-green', '--jb-amber', '--jb-cyan', '--jb-red'];
export const PAGE = 200;
export const RANGES: Array<[string, string, number]> = [
  ['', 'Any time', 0],
  ['1d', 'Last 24 hours', 1],
  ['7d', 'Last 7 days', 7],
  ['30d', 'Last 30 days', 30],
  ['1y', 'Last year', 365],
];

export type Row = {
  lane: number;
  before: (string | null)[];
  after: (string | null)[];
  parentLanes: number[];
};

export function buildGraph(commits: GitCommit[]): Row[] {
  const lanes: (string | null)[] = [];
  const rows: Row[] = [];
  const free = () => { const i = lanes.indexOf(null); return i >= 0 ? i : lanes.length; };
  for (const c of commits) {
    const before = lanes.slice();
    let lane = lanes.indexOf(c.hash);
    if (lane < 0) { lane = free(); lanes[lane] = c.hash; }
    for (let i = 0; i < lanes.length; i++) if (i !== lane && lanes[i] === c.hash) lanes[i] = null;   // converging lanes end here
    const parents = c.parents || [];
    const parentLanes: number[] = [];
    if (!parents.length) lanes[lane] = null;
    else {
      lanes[lane] = parents[0];
      parentLanes.push(lane);
      for (const p of parents.slice(1)) {
        let t = lanes.indexOf(p);
        if (t < 0) { t = free(); lanes[t] = p; }
        parentLanes.push(t);
      }
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    rows.push({ lane, before, after: lanes.slice(), parentLanes });
  }
  return rows;
}

export function fmtDate(iso?: string, fallback = ''): string {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(+d)) return fallback;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(d)) / 86_400_000);
  const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return diff === 0 ? `Today ${t}` : diff === 1 ? `Yesterday ${t}` : `${d.toLocaleDateString()} ${t}`;
}
