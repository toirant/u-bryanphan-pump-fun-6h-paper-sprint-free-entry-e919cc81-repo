// Pump.fun 6h Paper Sprint — pullback paper-trading bot.
//
// Strategy: buy the pullback, not the pop.
//   A fresh memecoin's first trades shove its bonding-curve price up fast,
//   and most coins then bleed straight back down — chasing that first pop
//   loses on the median coin. The coins worth owning are the ones that
//   pumped, pulled back, and are bouncing again:
//   * Entry: a coin whose price ran at least 25% over its creation price,
//     then pulled back at least 12% from its running peak, and is rising
//     again (price above where it stood 3 trades ago), with buys still at
//     least 60% of its SOL flow.
//   * Exit: take profit at +20% over the fill price, cut the loss at -10%,
//     or sell whatever is left after 1,800 slots.
//   * Sizing: one 0.50 SOL stake per coin (capped by the 1%-of-real-reserve
//     order cap), at most 5 open positions, so the bot keeps cycling and
//     clears the 20-coin round-trip guardrail with room to spare.
//
// Everything is deterministic: no clock, no environment, no Math.random.
// All decisions come from the batch the harness hands us (hello, batch,
// orders, slot) and the bot's own per-mint bookkeeping, so the two grading
// executions produce identical action logs.

import { LAMPORTS_PER_SOL, runBot, type BuyInput, type SellInput } from './vendor/makefun-bot.ts';

// ---- tunables (lamports / bps / slots) ------------------------------------
const STAKE_LAMPORTS = LAMPORTS_PER_SOL / 2n; // 0.50 SOL per coin
const MIN_BUY_LAMPORTS = LAMPORTS_PER_SOL / 100n; // 0.01 SOL: the guardrail floor
const MIN_PEAK_GAIN_BPS = 2_500; // the coin must first run +25% over creation
const PULLBACK_BPS = 1_200; // ...then pull back at least 12% from its peak
const MOMENTUM_TRADES = 3; // ...and be rising again over its last 3 trades
const MIN_BUY_SHARE_BPS = 6_000; // buys are >= 60% of the coin's SOL flow
const TAKE_PROFIT_BPS = 2_000; // sell at +20% over the fill price
const STOP_LOSS_BPS = 1_000; // sell at -10% under the fill price
const MAX_HOLD_SLOTS = 1_800; // sell whatever is left after this long
const BUY_SLIPPAGE_BPS = 800; // tight enough to skip a fill that ran away
const SELL_SLIPPAGE_BPS = 10_000; // wide open: an exit must execute
const BPS = 10_000n;

interface Price {
  num: bigint;
  den: bigint;
}

interface CoinBook {
  createdSlot: number;
  createPrice: Price;
  peak: Price; // highest virtual price seen since creation
  buyFlow: bigint; // SOL spent by buys seen so far
  sellFlow: bigint; // SOL spent by sells seen so far
  trades: number; // TradeEvents seen
  recent: Price[]; // virtual price of each recent trade, oldest first
  decided: boolean; // entry already attempted (bought or passed on)
  boughtSlot: number; // slot the buy was decided on (-1 when not bought)
}

const books = new Map<string, CoinBook>();

/** Virtual price of a curve from its reserves, or null when unknown. */
function priceOf(curve: { virtual_quote_reserves: bigint; virtual_token_reserves: bigint }): Price | null {
  if (curve.virtual_token_reserves <= 0n) return null;
  return { num: curve.virtual_quote_reserves, den: curve.virtual_token_reserves };
}

/** Is a/b >= base * (1 + bps/10000)? Bigint cross-multiplication, no floats. */
function atLeastBps(a: Price, base: Price, bps: bigint): boolean {
  return a.num * base.den * BPS >= base.num * a.den * (BPS + bps);
}

/** Is a/b <= base * (1 - bps/10000)? */
function atMostBps(a: Price, base: Price, bps: bigint): boolean {
  return a.num * base.den * BPS <= base.num * a.den * (BPS - bps);
}

/** Is a/b strictly greater than c/d? */
function greaterThan(a: Price, c: Price): boolean {
  return a.num * c.den > c.num * a.den;
}

await runBot({
  onBatch(state, batch) {
    const { caps } = state.hello;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = caps.max_open_positions - state.committedPositionCount();
    const orders: Array<BuyInput | SellInput> = [];

    // Fold this batch's events into the per-mint books first.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!books.has(e.mint)) {
          const curve = state.curves.get(e.mint);
          // state.curves already reflects this batch's trades, so the
          // recorded creation price is the batch's closing price.
          const atCreate = curve ? priceOf(curve) : null;
          const p = atCreate ?? { num: 0n, den: 1n };
          books.set(e.mint, {
            createdSlot: batch.slot,
            createPrice: p,
            peak: p,
            buyFlow: 0n,
            sellFlow: 0n,
            trades: 0,
            recent: [],
            decided: false,
            boughtSlot: -1,
          });
        }
      } else if (e.event === 'TradeEvent') {
        const book = books.get(e.mint);
        if (book) {
          if (e.is_buy) book.buyFlow += BigInt(e.sol_amount);
          else book.sellFlow += BigInt(e.sol_amount);
          book.trades += 1;
          const p: Price = {
            num: BigInt(e.virtual_sol_reserves),
            den: BigInt(e.virtual_token_reserves),
          };
          if (p.den > 0n) {
            if (greaterThan(p, book.peak)) book.peak = p;
            book.recent.push(p);
            if (book.recent.length > MOMENTUM_TRADES + 1) book.recent.shift();
          }
        }
      } else if (e.event === 'CompleteEvent') {
        books.delete(e.mint);
      }
    }

    // --- exits first: free slots and cash for the next entries. ---
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      const book = books.get(mint);
      if (!curve || curve.complete || holding.token_amount <= 0n) continue;
      const price = priceOf(curve);
      if (!price) continue;
      // Fill price per token, fees included: cost / tokens held.
      const entry: Price = { num: holding.cost_lamports, den: holding.token_amount };
      const age = book ? batch.slot - book.boughtSlot : MAX_HOLD_SLOTS;
      const takeProfit = atLeastBps(price, entry, BigInt(TAKE_PROFIT_BPS));
      const stopLoss = atMostBps(price, entry, BigInt(STOP_LOSS_BPS));
      const tooOld = age >= MAX_HOLD_SLOTS;
      if (takeProfit || stopLoss || tooOld) {
        if (orders.length >= caps.max_orders_per_batch) break;
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
      }
    }

    // --- entries: pumped, pulled back, and bouncing again. ---
    for (const e of batch.events) {
      if (orders.length >= caps.max_orders_per_batch || slots <= 0) break;
      if (e.event !== 'CreateEvent' && e.event !== 'TradeEvent') continue;
      const book = books.get(e.mint);
      if (!book || book.decided) continue;
      const curve = state.curves.get(e.mint);
      if (!curve || curve.complete) {
        book.decided = true;
        continue;
      }
      const price = priceOf(curve);
      if (!price || book.createPrice.num <= 0n) continue;
      // The coin must have run up first: peak >= +25% over creation.
      if (!atLeastBps(book.peak, book.createPrice, BigInt(MIN_PEAK_GAIN_BPS))) continue;
      // ...then pulled back at least 12% from that peak.
      if (!atMostBps(price, book.peak, BigInt(PULLBACK_BPS))) continue;
      // ...and be rising again over its last few trades.
      if (book.recent.length <= MOMENTUM_TRADES) continue;
      const older = book.recent[book.recent.length - 1 - MOMENTUM_TRADES];
      if (!greaterThan(price, older)) continue;
      // Buys must still dominate the coin's SOL flow.
      const flow = book.buyFlow + book.sellFlow;
      if (flow > 0n && (book.buyFlow * BPS) / flow < BigInt(MIN_BUY_SHARE_BPS)) continue;
      // Size: the stake, capped by the 1%-of-real-reserve order cap.
      const cap = state.maxBuyLamports(e.mint);
      if (cap < MIN_BUY_LAMPORTS) continue;
      book.decided = true;
      const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint: e.mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      book.boughtSlot = batch.slot;
      free -= amount + tx;
      slots -= 1;
    }

    return orders;
  },
});
