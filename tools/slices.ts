// Robustness test: run the strategy on each 6-hour slice of the 24h dev window
// (the final window is 6 hours), reporting net PnL, hourly Sharpe, qualifying coins,
// trips and drawdown per slice. Usage: node tools/slices.ts <kit dir> [params json]
import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/slices.ts <kit dir> [params json]');
  process.exit(2);
}
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
const params = { ...DEFAULT_PARAMS, ...overrides };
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

// Slice batches by block time into 6h quarters.
let t0 = Infinity;
for (const b of ds.batches) for (const e of b.events) if (e.block_time !== null && e.block_time < t0) t0 = e.block_time;
const slices: Dataset[] = [];
for (let q = 0; q < 4; q++) {
  const lo = t0 + q * 21600;
  const hi = lo + 21600;
  const batches = ds.batches
    .filter((b) => {
      const t = b.events.find((e: any) => e.block_time !== null)?.block_time;
      return t !== undefined && t >= lo && t < hi;
    })
    .map((b) => ({ ...b, events: [...b.events] }));
  // The real window only trades mints created inside it (the universe filter keeps a
  // mint iff its CreateEvent is in the dataset): drop events of mints created outside.
  const createdIn = new Set<string>();
  for (const b of batches) for (const e of b.events) if (e.event === 'CreateEvent') createdIn.add(e.mint);
  for (const b of batches) b.events = b.events.filter((e: any) => e.event === 'CreateEvent' || createdIn.has(e.mint));
  const nonEmpty = batches.filter((b) => b.events.length > 0);
  const endSlot = nonEmpty.length ? nonEmpty[nonEmpty.length - 1]!.slot : ds.endSlot;
  slices.push({ ...ds, batches: nonEmpty, endSlot });
}
for (let q = 0; q < 4; q++) {
  const s = slices[q]!;
  const r = simulate(s, hello, createStrategy(params));
  const wins = r.trips.filter((t) => t.pnl > 0n).length;
  const coins = new Set(r.trips.filter((t) => t.buyLamports >= 10_000_000n).map((t) => t.mint)).size;
  console.log(`slice ${q}: net ${sol(r.netPnl).toFixed(4)} sharpe ${sharpe(r) === null ? 'null' : sharpe(r)!.toFixed(3)} fills ${r.fills} coins ${coins} trips ${r.trips.length} wins ${wins} dd ${r.maxDrawdown.toFixed(4)} rejected ${r.rejected}`);
}
