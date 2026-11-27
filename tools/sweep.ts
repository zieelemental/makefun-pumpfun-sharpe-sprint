// Parameter sweep of the dip-bounce strategy through the local engine port.
// Usage: node tools/sweep.ts <kit dir> [grid-json]
// Default grid: maxEntries x takeProfit x stopLoss. Override with a JSON array of
// partial-param objects, e.g. '[{"stakeSol":0.2},{"stakeSol":0.1}]'.
import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/sweep.ts <kit dir> [grid json]');
  process.exit(2);
}
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));
const sol = (x: bigint) => Number(x) / 1e9;

function sharpe(r: ReturnType<typeof simulate>): number | null {
  const pts = r.equityPts;
  if (pts.length === 0) return null;
  const t0 = pts[0]!.t;
  const start = 10_000_000_000n;
  const marks: bigint[] = [start];
  let bucket = 0;
  let current = start;
  for (const p of pts) {
    const k = Math.max(bucket, Math.floor((p.t - t0) / 3600));
    while (bucket < k) { marks.push(current); bucket++; }
    current = p.e;
  }
  marks.push(current);
  const rets: number[] = [];
  for (let i = 1; i < marks.length; i++) {
    const prev = Number(marks[i - 1]!);
    rets.push(prev === 0 ? 0 : (Number(marks[i]!) - prev) / prev);
  }
  if (rets.length < 2) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1));
  return sd === 0 ? null : mean / sd;
}

let grid: Partial<Params>[] = [];
const arg = process.argv[3];
if (arg !== undefined) {
  grid = JSON.parse(arg) as Partial<Params>[];
} else {
  for (const maxEntries of [1, 2]) {
    for (const takeProfit of [0.1, 0.15, 0.2]) {
      for (const stopLoss of [0.08, 0.12, 0.16]) {
        grid.push({ maxEntries, takeProfit, stopLoss });
      }
    }
  }
}
interface Row { label: string; net: number; sh: number | null; trips: number; wins: number; dd: number; coins: number; dipN: number; dipNet: number; probeNet: number; }
const rows: Row[] = [];
for (const g of grid) {
  const params = { ...DEFAULT_PARAMS, ...g };
  const r = simulate(ds, hello, createStrategy(params));
  const wins = r.trips.filter((t) => t.pnl > 0n).length;
  const dip = r.trips.filter((t) => t.buyLamports > 50_000_000n);
  const probe = r.trips.filter((t) => t.buyLamports <= 50_000_000n);
  const row: Row = {
    label: JSON.stringify(g),
    net: sol(r.netPnl),
    sh: sharpe(r),
    trips: r.trips.length,
    wins,
    dd: r.maxDrawdown,
    coins: new Set(r.trips.filter((t) => t.buyLamports >= 10_000_000n).map((t) => t.mint)).size,
    dipN: dip.length,
    dipNet: sol(dip.reduce((s, t) => s + t.pnl, 0n)),
    probeNet: sol(probe.reduce((s, t) => s + t.pnl, 0n)),
  };
  rows.push(row);
  console.log(`${row.label} net ${row.net.toFixed(3)} sharpe ${row.sh === null ? 'null' : row.sh.toFixed(3)} trips ${row.trips} (dip ${row.dipN} net ${row.dipNet.toFixed(3)}, probe net ${row.probeNet.toFixed(3)}) wins ${wins} dd ${row.dd.toFixed(3)} coins ${row.coins}`);
}
console.log('--- ranked by net ---');
for (const r of [...rows].sort((a, b) => b.net - a.net).slice(0, 6)) {
  console.log(`${r.label}: net ${r.net.toFixed(3)} sharpe ${r.sh === null ? 'null' : r.sh.toFixed(3)} dipNet ${r.dipNet.toFixed(3)} probeNet ${r.probeNet.toFixed(3)} dd ${r.dd.toFixed(3)} coins ${r.coins}`);
}
console.log('--- ranked by sharpe ---');
for (const r of [...rows].sort((a, b) => (b.sh ?? -99) - (a.sh ?? -99)).slice(0, 6)) {
  console.log(`${r.label}: sharpe ${r.sh === null ? 'null' : r.sh.toFixed(3)} net ${r.net.toFixed(3)} dipNet ${r.dipNet.toFixed(3)} probeNet ${r.probeNet.toFixed(3)} dd ${r.dd.toFixed(3)} coins ${r.coins}`);
}
