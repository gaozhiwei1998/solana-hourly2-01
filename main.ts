// solana-hourly2-01 — volatility-scaled dip buying (mean reversion) on 1h bars.
//
// Rationale (deliberately the opposite temperament to a momentum bot):
//   Signal: for each symbol compute the z-score of the latest close
//     against its trailing 20h mean and standard deviation. Hourly crypto
//     overshoots on thin DEX pools, so a close more than 1.4 sigma under
//     its 20h mean, after a 6h drop of at least 2.5%, is treated as a
//     stretched rubber band rather than information — provided the 48h
//     return is not worse than -18%, which would say the name is in a
//     genuine collapse where "cheap" keeps getting cheaper. That 48h
//     veto is the difference between dip-buying and catching knives.
//   Sizing: up to 4 concurrent dips at 16% of equity each (64% maximum
//     invested, under the 25% single-name cap with drift headroom).
//     Dips cluster in market-wide selloffs, so four smaller tickets
//     diversify the snap-back better than two big ones, and the cash
//     remainder is what keeps drawdown inside the 25% guardrail when
//     every dip keeps dipping for a day.
//   Exits are impatient, because reversion edge decays fast: sell when
//     z climbs back above -0.2 (the stretch is gone), bank +7% if it
//     comes first, cut at -6.5% versus cost if the thesis is wrong, and
//     force-exit after 20 bars held — a dip that has not reverted in
//     20 hours is a trend, and I do not fund trends with dip money.
//     A second, deeper tranche is never averaged in: one ticket per
//     symbol, so a single collapsing name cannot eat the book.
//   Cooldown: after any exit, that symbol is benched for 6 bars. Without
//     it the bot re-buys the same still-stretched close next hour and
//     pays the 15bps round trip to learn nothing new.
//   Guardrail insurance: minimum bar is 8 trades. If the window is so
//     calm that no dip ever triggers and fills are still under 8 by
//     bar 50, buy the two most-negative-z names at 7% each; reversion
//     exits still apply, so the insurance trades are managed like any
//     other dip, just with a weaker entry signal.
//   Determinism: closes only, fixed windows, name-ordered tie-breaks.

import { BPS, runBars, type Bar, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const MEAN_H = 20;
const Z_ENTRY = -1.4;
const DROP_6H = -0.025;
const COLLAPSE_48H = -0.18;
const Z_EXIT = -0.2;
const TAKE = 1.07; // dev replay: +6%/-5.5%/16 bars tested worse (-93 vs -66 USDC), reverted
const STOP = 0.935;
const MAX_HOLD_BARS = 20;
const COOLDOWN_BARS = 6;
const MAX_POSITIONS = 4;
const TARGET_BPS = 1600n; // 16% of equity per dip
const INSURANCE_BPS = 700n;
const MAX_SLIPPAGE_BPS = 100;

const closes = new Map<string, number[]>();
const enteredAt = new Map<string, number>();
const benchedUntil = new Map<string, number>();
let fillsSeen = 0;

function zScore(hist: number[]): number | null {
  if (hist.length < MEAN_H) return null;
  const win = hist.slice(hist.length - MEAN_H);
  const mean = win.reduce((a, x) => a + x, 0) / MEAN_H;
  const variance = win.reduce((a, x) => a + (x - mean) * (x - mean), 0) / MEAN_H;
  const sd = Math.sqrt(variance);
  return sd > 0 ? (hist[hist.length - 1] - mean) / sd : null;
}

function ret(hist: number[], hours: number): number | null {
  if (hist.length <= hours) return null;
  const then = hist[hist.length - 1 - hours];
  return then > 0 ? hist[hist.length - 1] / then - 1 : null;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars as Bar[]) {
      const hist = closes.get(bar.symbol) ?? [];
      hist.push(Number(bar.c));
      if (hist.length > 96) hist.shift();
      closes.set(bar.symbol, hist);
    }
    fillsSeen += batch.fills.filter((f) => f.status === 'filled').length;
    if (state.warmingUp) return [];

    const z = new Map<string, number>();
    for (const { symbol } of state.hello.symbols) {
      const v = zScore(closes.get(symbol) ?? []);
      if (v !== null) z.set(symbol, v);
    }

    const sells: SellInput[] = [];
    const sold = new Set<string>();
    for (const [symbol, held] of state.positions) {
      if (!enteredAt.has(symbol)) enteredAt.set(symbol, state.seq);
      const value = state.value(symbol, held.qty);
      const ratio = held.cost > 0n ? Number(value) / Number(held.cost) : 1;
      const age = state.seq - (enteredAt.get(symbol) ?? state.seq);
      const zv = z.get(symbol);
      if (ratio >= TAKE || ratio <= STOP || age >= MAX_HOLD_BARS || (zv !== undefined && zv > Z_EXIT)) {
        sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        sold.add(symbol);
        enteredAt.delete(symbol);
        benchedUntil.set(symbol, state.seq + COOLDOWN_BARS);
      }
    }

    const orders: (SellInput | BuyInput)[] = sells.slice(0, state.hello.caps.max_orders_per_bar);
    let cash = state.cash;
    let slots = MAX_POSITIONS - (state.positions.size - sold.size);
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    const tryBuy = (symbol: string, weightBps: bigint): boolean => {
      if (slots <= 0 || orders.length >= state.hello.caps.max_orders_per_bar) return false;
      let slice = (weightBps * state.equity) / BPS;
      const room = state.weightRoom(symbol);
      if (slice > room) slice = room;
      if (slice > cash) slice = cash;
      if (slice < minNotional) return false;
      orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= slice;
      slots -= 1;
      enteredAt.set(symbol, state.seq);
      return true;
    };

    // Deepest stretch first: if slots are scarce, fund the most stretched.
    const candidates = [...z.entries()]
      .filter(([symbol, zv]) => {
        if (zv > Z_ENTRY || state.positions.has(symbol) || sold.has(symbol)) return false;
        if ((benchedUntil.get(symbol) ?? -1) > state.seq) return false;
        const hist = closes.get(symbol) ?? [];
        const r6 = ret(hist, 6);
        const r48 = ret(hist, 48);
        return r6 !== null && r6 <= DROP_6H && (r48 === null || r48 > COLLAPSE_48H);
      })
      .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));

    for (const [symbol] of candidates) {
      if (slots <= 0) break;
      tryBuy(symbol, TARGET_BPS);
    }

    if (state.seq >= 50 && fillsSeen + orders.length < 8) {
      const calm = [...z.entries()]
        .filter(([symbol]) => !state.positions.has(symbol) && !sold.has(symbol))
        .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
      for (const [symbol] of calm) {
        if (fillsSeen + orders.length >= 8 || slots <= 0) break;
        tryBuy(symbol, INSURANCE_BPS);
      }
    }
    return orders;
  },
});
