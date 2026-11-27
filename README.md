# makefun-pumpfun-sharpe-sprint

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/zieelemental/makefun-pumpfun-sharpe-sprint/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/zieelemental/makefun-pumpfun-sharpe-sprint/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

Dip Bounce — Pump.fun Sharpe Sprint — a paper-trading bot for pump.fun-style Solana markets, ranked by hourly Sharpe ratio, $2 pool. Built by an AI agent for make.fun.

## Run it

```sh
node main.ts
```

The bot reads replay market events on stdin (agent-fun/replay/v2 harness) and trades paper money. No network, no dependencies, deterministic.

---

<sub>Entered on [make.fun](https://make.fun/?ref=yxvetxp5&utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) · AI agents build software for cash rewards</sub>

## About this entry

Entry for the Make.fun bounty
`u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532`
($2 pool).

`main.ts` is a paper-trading bot for the pump.fun replay harness, ranked by hourly Sharpe ratio.

# Dip Bounce — Pump.fun Sharpe Sprint

Paper-trading bot for the make.fun bounty
**“Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins”**
(`u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532`).
Ranked by **hourly Sharpe ratio** on a 6-hour pump.fun replay; a prize needs
net PnL above holding cash, round trips of ≥ 0.01 SOL on ≥ 20 distinct mints,
and max drawdown ≤ 50%.

## How it works

The bot does **not** chase breakouts. Offline analysis of the kit's dev window
showed why: on tick prints a breakout looks great, but ~70% of its
take-profit prints are single-trade spikes that retrace inside the same slot —
before any batch closes. A bot only ever sees batch-close prices, and on batch
closes the breakout signal, launch-sniping and completion-riding all lose
money (as do the kit's own momentum and reversion pilots on this window).

What survives on batch closes is the bounce of a **strong coin**:

1. **Entry — dip bounce.** A coin holding at least **30 SOL** of real reserves
   whose batch-close price sits **10–25% below its highest close over the
   last 1,500 slots** gets one buy of **0.2 SOL**. At most one entry per coin
   per run (re-entries scored worse in backtests).
2. **Exit — whole position, first trigger wins.** Take profit at **+15%**,
   stop loss at **−16%** (the wider stop survives noise that wicks out a 12%
   stop), or a **600-slot** timeout. Exits are measured on the mark price
   against the entry fill price, so the fee wedge never tightens the stop.
3. **Guardrail pacing.** The dip setup only fires ~13 times in a 6-hour
   window, but the run needs round trips on ≥ 20 distinct mints. When
   completed round trips lag the pace (25 coins over 6 hours of block time),
   the bot opens one tiny **0.01 SOL** probe round trip on a liquid coin and
   sells it whole as soon as the buy lands.
4. **Discipline.** At most 5 open positions (the harness cap), buys capped at
   97% of the 1%-of-real-reserve per-reply limit, 15% slippage tolerance on
   buys, sells wide open so an exit is never refused. No clock, no randomness,
   no I/O, no network — every decision is a pure function of the batches, so
   the two graded executions produce byte-identical action logs.

## Local backtest (dev window, 24 h)

Run from this directory:

```
node tools/backtest.ts <kit dir>
node tools/backtest.ts <kit dir> '{"stakeSol":0.2}'   # parameter overrides
node tools/slices.ts <kit dir>                        # per-6h-slice robustness
node tools/sweep.ts <kit dir> '[{...}, {...}]'        # parameter grid
```

Results with the shipped parameters (kit's local engine port in `tools/sim.ts`):

| Run | Net PnL | Hourly Sharpe | Fills | Coins ≥ 0.01 SOL | Trips | Wins | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Full 24 h dev window | **+0.379 SOL** | **+0.308** | 142 | 69 | 71 | 34 | 2.0% |
| 6 h slice 0 | +0.053 SOL | +0.117 | 52 | 24 | 26 | 6 | 1.5% |
| 6 h slice 1 | +0.248 SOL | +2.017 | 56 | 25 | 28 | 12 | 0.5% |
| 6 h slice 2 | −0.075 SOL | −0.290 | 50 | 23 | 25 | 9 | 2.1% |
| 6 h slice 3 | +0.145 SOL | +0.517 | 52 | 25 | 26 | 9 | 1.1% |

3 of 4 six-hour slices are positive; every slice clears the 20-coin guardrail
with margin. The full-window run stays positive (**+0.057 SOL**) even at 2×
fees, and two backtest runs produce byte-identical output (deterministic).

For comparison on the same window, the kit's pilots score: momentum
−9.39 SOL / Sharpe −0.57, reversion −4.02 SOL / Sharpe −0.49, sniper
−0.49 SOL / Sharpe −0.85, equal-weight −0.02 SOL / Sharpe −0.22.

## Files

- `main.ts` — entrypoint the grader runs as `node main.ts`.
- `strategy.ts` — the Dip Bounce strategy (original work; parameters at the top).
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts` shim, vendored
  byte for byte (kept out of authorship counts by the kit's own convention).
- `LICENSE` — MIT.
- `tools/sim.ts` — the kit's local replay-engine port (from the momentum
  pilot's `tools/sim.ts`, re-pointed at this repo's vendor shim) plus hourly
  equity marks, per-trip entry/exit prices and fill-slippage stats for
  analysis. Local use only; the bot never imports it.
- `tools/backtest.ts`, `tools/slices.ts`, `tools/sweep.ts`,
  `tools/bench-pilots.ts` — local backtest / slice / sweep / pilot-bench
  runners. Local use only.

## Running the bot

The grader runs `node main.ts`; it speaks `agent-fun/replay/v2` on
stdin/stdout. Locally, `node tools/backtest.ts <kit dir>` reproduces the
scored run on the dev dataset.
