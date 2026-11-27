// Offline backtest of strategy.ts on the kit's dev window with the local engine port
// (tools/sim.ts, the kit's own replay model plus hourly equity marks).
//
//   node tools/backtest.ts <kit dir> ['{"takeProfit":0.2}'] [--trips]
//
// Prints net PnL, hourly Sharpe (the ranking metric), fills, coins, round trips >= 0.01 SOL,
// wins, drawdown and reject reasons; --trips lists every round trip.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/backtest.ts <kit dir> [params json] [--trips]');
  process.exit(2);
}
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));
const params = { ...DEFAULT_PARAMS, ...overrides };
const r = simulate(ds, hello, createStrategy(params));
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(6);

/** Hourly Sharpe, mirroring the harness metrics: hourly equity marks from the first block
 * time, returns between consecutive marks, mean / sample stdev. */
function hourlySharpe(): { sharpe: number | null; hours: number; marks: bigint[] } {
  const pts = r.equityPts;
  if (pts.length === 0) return { sharpe: null, hours: 0, marks: [] };
  const t0 = pts[0]!.t;
  const start = 10_000_000_000n;
  const marks: bigint[] = [start];
  let bucket = 0;
  let current = start;
  for (const p of pts) {
    const k = Math.max(bucket, Math.floor((p.t - t0) / 3600));
    while (bucket < k) {
      marks.push(current);
      bucket++;
    }
    current = p.e;
  }
  marks.push(current);
  const rets: number[] = [];
  for (let i = 1; i < marks.length; i++) {
    const prev = Number(marks[i - 1]!);
    rets.push(prev === 0 ? 0 : (Number(marks[i]!) - prev) / prev);
  }
  if (rets.length < 2) return { sharpe: null, hours: rets.length, marks };
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1));
  return { sharpe: sd === 0 ? null : mean / sd, hours: rets.length, marks };
}

const sh = hourlySharpe();
const qualifying = new Set(r.trips.filter((t) => t.buyLamports >= 10_000_000n).map((t) => t.mint));
console.log(
  `net ${sol(r.netPnl)} SOL  sharpe/hr ${sh.sharpe === null ? 'null' : sh.sharpe.toFixed(4)} (${sh.hours} hrs)` +
    `  fills ${r.fills}  coins ${r.mints}  qualifyingCoins ${qualifying.size}  trips ${r.trips.length}` +
    `  wins ${r.trips.filter((t) => t.pnl > 0n).length}  dd ${r.maxDrawdown.toFixed(4)}` +
    `  rejected ${r.rejected} ${JSON.stringify(r.rejectReasons)}  failed ${r.failed}` +
    `  slip buy ${r.buySlipBps.toFixed(0)}bps sell ${r.sellSlipBps.toFixed(0)}bps`,
);
const noFail = simulate(ds, hello, createStrategy(params), { failKey: null });
const twoX = simulate(ds, hello, createStrategy(params), { feeMultiplier: 2n });
console.log(`without failed txs ${sol(noFail.netPnl)}  at 2x fees ${sol(twoX.netPnl)}`);
if (process.argv.includes('--trips')) {
  for (const t of r.trips) console.log(t.mint, t.open, t.close - t.open, sol(t.pnl), `buy ${sol(t.buyLamports)}`, `pxRatio ${(t.pxIn > 0 && t.pxOut > 0 ? (t.pxOut / t.pxIn).toFixed(3) : 'na')}`);
}
