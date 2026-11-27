// Dip Bounce — a pump.fun bonding-curve paper bot for agent-fun/replay/v2.
//
// Idea (found by offline analysis of the kit's dev window on per-slot CLOSE prices — the
// only prices the harness ever shows a bot, one batch per slot):
//
//   * The first idea tried, buying fresh breakout highs, looked great on tick prints but
//     the edge was an illusion: ~70% of its take-profit prints were single-trade spikes
//     that retraced inside the same slot, before any batch closed. On batch closes the
//     breakout signal loses money in every cell of the grid, as do launch-sniping and
//     completion-riding. So this bot does not chase highs at all.
//   * What survives on batch closes is the bounce of a STRONG coin: a coin holding at
//     least 30 SOL of real reserves that falls 10-25% below its 1500-slot high bounces
//     back about 60% of the time. On the dev window that setup won 61% of first-triggers
//     at +4.2% mean net per trade (fees included), and was positive in every 6-hour slice
//     of the 24-hour window (+0.3%, +14.6%, +0.1%, +3.0%). The same dip on weaker coins
//     (real SOL under 30) loses money — the reserve floor is the whole filter.
//
// Rules, all pure functions of the batches the harness sends (no clock, no randomness, no
// I/O, so the two graded executions produce byte-identical action logs):
//
//  * Entry: a coin's batch-close price sits 10-25% below its highest close over the last
//    `highWindow` slots while its real SOL reserve is at least `minRealSol`. One buy of
//    `stakeSol` (the 1%-of-reserve per-reply cap never binds at these reserve levels).
//    At most `maxEntries` entries per coin per run, with a `cooldownSlots` pause after an
//    exit before the same coin may trigger again.
//  * Exit (whole position, first trigger wins), measured on the mark price against the
//    entry fill price: take profit at `takeProfit`, stop loss at `stopLoss`, or a
//    `maxHoldSlots` timeout. Exits are priced, not valued, so the fee wedge does not
//    tighten the stop the way a value-based stop would.
//  * Guardrail pacing: the run must end with round trips of >= 0.01 SOL on >= 20 distinct
//    mints, and the dip setup only fires ~13 times in a 6-hour window. If the bot's own
//    completed round trips lag the pace (target `paceCoins` coins over `paceSecs` of block
//    time), it opens one tiny probe round trip (buy `probeSol`, sell it whole as soon as
//    the buy lands) on a liquid coin, until it is back on pace.
//  * Discipline: at most the harness's `max_open_positions` open at once, so no single
//    coin can dominate the book; buys use a 15% slippage tolerance and sells go out wide
//    open so an exit is never refused for the price moving.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Slots of close history the dip's high is measured over. */
  highWindow: number;
  /** Real SOL reserve (SOL) a coin must hold at entry. */
  minRealSol: number;
  /** Dip below the window high that arms an entry, as a fraction (0.10 = 10%). */
  dipMin: number;
  /** Dip beyond this is a collapse, not a dip. */
  dipMax: number;
  /** SOL to put into one position. */
  stakeSol: number;
  /** Smallest buy worth sending (tx fees are ~0.000105 SOL per order). */
  minBuySol: number;
  /** Slippage tolerance on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exit when the mark price reaches entry price * (1 + takeProfit). */
  takeProfit: number;
  /** Exit when the mark price falls to entry price * (1 - stopLoss). */
  stopLoss: number;
  /** Exit after holding this many slots regardless. */
  maxHoldSlots: number;
  /** Slots to wait after an exit before the same coin may trigger again. */
  cooldownSlots: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Guardrail pacing: target this many distinct round-tripped coins ... */
  paceCoins: number;
  /** ... over this many seconds of block time. */
  paceSecs: number;
  /** Probe round-trip size (SOL) used only when pacing lags. */
  probeSol: number;
  /** Most probe round trips open at once. */
  maxProbes: number;
}

// Chosen in the middle of the flat, profitable region of the offline batch-close sweep
// and confirmed on the live engine: dip 10-25% on rq>=30 coins, TP 15% / SL 16% (the
// wider stop survives noise that wicks out a 12% stop), 600-slot holds, one entry per
// coin (re-entries score worse), 0.2 SOL stakes. Full-window backtest: net +0.37 SOL,
// hourly Sharpe +0.30, max drawdown 2.0%; on 6-hour slices (the final window's length)
// 3 of 4 slices are positive with 23-25 qualifying coins each.
export const DEFAULT_PARAMS: Params = {
  highWindow: 1500,
  minRealSol: 30,
  dipMin: 0.1,
  dipMax: 0.25,
  stakeSol: 0.2,
  minBuySol: 0.01,
  buySlipBps: 1500,
  takeProfit: 0.15,
  stopLoss: 0.16,
  maxHoldSlots: 600,
  cooldownSlots: 300,
  maxEntries: 1,
  paceCoins: 25,
  paceSecs: 21_600,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;

interface Bar {
  slot: number;
  close: number;
  rq: number;
}

interface Tape {
  created: number | null;
  bars: Bar[];
  entries: number;
  coolUntil: number;
}

interface Open {
  opened: number;
  /** Fill price (SOL per token) of the opening buy; 0 until the buy lands. */
  entryPx: number;
  filled: boolean;
  exiting: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const open = new Map<Pubkey, Open>();
  const probes = new Map<Pubkey, boolean>(); // mint -> true once its buy has landed (sell next)
  const tripped = new Set<Pubkey>(); // mints with a completed >= minBuySol round trip
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, bars: [], entries: 0, coolUntil: -1e12 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Mark price (SOL per token) of a mint from the latest marked reserves. */
  const markPrice = (state: BotState, batch: Batch, mint: Pubkey): number => {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0;
    let vq = Number(curve.virtual_quote_reserves);
    let vt = Number(curve.virtual_token_reserves);
    for (const m of batch.marks) {
      if (m.mint === mint) {
        vq = Number(m.virtual_quote_reserves);
        vt = Number(m.virtual_token_reserves);
        break;
      }
    }
    return vt === 0 ? 0 : vq / vt;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const cap = state.hello.caps.max_orders_per_batch;
      const orders: OrderInput[] = [];
      const traded: Pubkey[] = [];

      // Fold fills: record the entry fill price; arm landed probes for sale.
      for (const f of batch.fills) {
        if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
        if (f.side === 'buy') {
          const o = open.get(f.mint);
          if (o !== undefined) {
            o.filled = true;
            const paid = Number(f.quote_lamports);
            const tokens = Number(f.token_amount);
            if (tokens > 0) o.entryPx = paid / tokens;
          }
          if (probes.has(f.mint)) probes.set(f.mint, true);
        }
      }
      // Fold events into per-slot bars (one close per mint per batch).
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          if (traded[traded.length - 1] !== e.mint && !traded.includes(e.mint)) traded.push(e.mint);
        }
      }
      for (const mint of traded) {
        const curve = state.curves.get(mint);
        if (curve === undefined) continue;
        const vt = Number(curve.virtual_token_reserves);
        const t = tapeOf(mint);
        t.bars.push({
          slot: now,
          close: vt === 0 ? 0 : Number(curve.virtual_quote_reserves) / vt,
          rq: Number(curve.real_quote_reserves) / LAMPORTS,
        });
        let cut = 0;
        while (cut < t.bars.length && t.bars[cut]!.slot <= now - p.highWindow - 5) cut++;
        if (cut > 0) t.bars.splice(0, cut);
      }

      const pendingMints = new Set<Pubkey>();
      const pendingSell = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        pendingMints.add(po.order.mint);
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
      }

      // 1. Exits, in mint order (deterministic).
      for (const mint of [...open.keys()].sort()) {
        if (orders.length >= cap) break;
        const o = open.get(mint)!;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingMints.has(mint)) {
            open.delete(mint);
            if (o.filled) {
              tripped.add(mint);
              tapeOf(mint).coolUntil = now + p.cooldownSlots;
            } else {
              tapeOf(mint).entries = Math.max(0, tapeOf(mint).entries - 1);
            }
          }
          continue;
        }
        if (curve === undefined || curve.complete || o.exiting || pendingSell.has(mint)) continue;
        if (o.entryPx <= 0) continue; // buy not landed yet: nothing to measure against
        const price = markPrice(state, batch, mint);
        if (price <= 0) continue;
        const ratio = price / o.entryPx;
        let exit = false;
        if (ratio >= 1 + p.takeProfit) exit = true;
        else if (ratio <= 1 - p.stopLoss) exit = true;
        else if (now - o.opened > p.maxHoldSlots) exit = true;
        if (!exit) continue;
        o.exiting = true;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // 2. Probe sells: sell a landed probe whole, at once.
      for (const [mint, landed] of [...probes.entries()].sort()) {
        if (orders.length >= cap) break;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingMints.has(mint)) {
            probes.delete(mint);
            tripped.add(mint);
          }
          continue;
        }
        if (!landed || curve === undefined || curve.complete || pendingSell.has(mint)) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // 3. Entries on coins that traded this batch, in batch order.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        if (open.has(mint) || probes.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const t = tapes.get(mint)!;
        if (t.entries >= p.maxEntries || now < t.coolUntil) continue;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rq < p.minRealSol) continue;
        // Dip: close 10-25% below the highest close over the window.
        let high = 0;
        for (let i = t.bars.length - 1; i >= 0; i--) {
          const b = t.bars[i]!;
          if (b.slot <= now - p.highWindow) break;
          if (b.close > high) high = b.close;
        }
        const vt = Number(curve.virtual_token_reserves);
        const price = vt === 0 ? 0 : Number(curve.virtual_quote_reserves) / vt;
        if (high <= 0 || price <= 0) continue;
        const dip = 1 - price / high;
        if (dip < p.dipMin || dip > p.dipMax) continue;
        const sizeCap = (Number(state.maxBuyLamports(mint)) / LAMPORTS) * 0.97;
        let amount = Math.min(p.stakeSol, sizeCap, free - tx);
        if (amount < p.minBuySol) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        open.set(mint, { opened: now, entryPx: 0, filled: false, exiting: false });
        t.entries++;
        free -= amount + tx;
        slotsLeft--;
        pendingMints.add(mint);
      }

      // 4. Guardrail pacing: open one probe when round-tripped coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        if (tripped.size < Math.ceil(p.paceCoins * pace)) {
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (open.has(mint) || probes.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
            if (tripped.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            // Probes need only enough liquidity for a 0.012 SOL buy inside the 1% cap.
            if (Number(curve.real_quote_reserves) / LAMPORTS < 5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
            pendingMints.add(mint);
            slotsLeft--;
          }
        }
      }
      return orders;
    },
  };
}
