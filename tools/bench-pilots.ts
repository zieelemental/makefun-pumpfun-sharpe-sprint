// Bench pilots/baselines through the local engine with hourly Sharpe.
import { loadDataset, makeHello, phaseSeed, simulate } from '../tools/sim.ts';

const kit = '/home/hatch/workspace/makefun/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532-kit';
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(4);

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

const which = process.argv[2] ?? 'sniper';
let bot: any;
if (which === 'sniper') {
  const m = await import(kit + '/baselines/pilot/sniper/strategy.ts');
  bot = m.createStrategy(m.DEFAULT_PARAMS);
} else if (which === 'reversion') {
  const m = await import(kit + '/baselines/pilot/reversion/strategy.ts');
  bot = { onBatch: m.createStrategy(m.DEFAULT_PARAMS) };
} else if (which === 'momentum') {
  const m = await import(kit + '/baselines/pilot/momentum/strategy.ts');
  bot = m.createStrategy(m.DEFAULT_PARAMS);
} else if (which === 'equal' || which === 'equal02' || which === 'holdcash') {
  // Buy-every-new-coin-once-and-hold (equal-weight baseline logic, re-implemented here
  // for benching): stake per coin, first decision when the size cap allows it.
  const stake = which === 'equal02' ? 20_000_000n : 50_000_000n;
  const seen = new Set<string>();
  bot = which === 'holdcash' ? { onBatch() { return []; } } : {
    onBatch(state: any, batch: any) {
      if (which === 'holdcash') return [];
      const tx = state.txFeeLamports();
      let free = state.freeCashLamports();
      let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
      const orders: any[] = [];
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') seen.add(e.mint);
        if (!seen.has(e.mint)) continue;
        const curve = state.curves.get(e.mint);
        if (curve === undefined || curve.complete) { seen.delete(e.mint); continue; }
        const capB = state.maxBuyLamports(e.mint);
        if (capB < 5_000_000n) continue;
        seen.delete(e.mint);
        const amount = capB < stake ? capB : stake;
        if (orders.length >= state.hello.caps.max_orders_per_batch || slots <= 0 || free < amount + tx) continue;
        orders.push({ side: 'buy', mint: e.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
        free -= amount + tx;
        slots -= 1;
      }
      return orders;
    },
  };
}
const r = simulate(ds, hello, bot);
console.log(`${which}: net ${sol(r.netPnl)} sharpe/hr ${sharpe(r) === null ? 'null' : sharpe(r)!.toFixed(4)} fills ${r.fills} coins ${r.mints} trips ${r.trips.length} wins ${r.trips.filter((t: any) => t.pnl > 0n).length} dd ${r.maxDrawdown.toFixed(4)} slip buy ${r.buySlipBps.toFixed(0)} sell ${r.sellSlipBps.toFixed(0)}`);
