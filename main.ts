// Dip-buy mean reversion on liquid curves. Paper only, deterministic.
// Thesis: a coin that ran hard, kept several SOL of real reserve, then dumped
// 35-60% often bounces once sell pressure exhausts. We buy the stabilisation,
// not the falling knife: price must lift off its post-peak low while recent
// flow turns buy-heavy again. Small stakes and a buy cap keep fees contained.
import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;
const BUY_BUDGET = 36;
const OPEN_LIMIT = 4;
const TICKET = 90_000_000n; // 0.09 SOL
const FLOOR_TICKET = 18_000_000n;

type Track = {
  open: number;
  high: number;
  lowAfterHigh: number;
  ema: number;
  spot: number;
  prints: number;
  born: number;
  seen: number;
  recent: Array<{ buy: boolean; sol: number }>;
};
type PositionMeta = { at: number; paid: number; best: number };

const book = new Map<string, Track>();
const meta = new Map<string, PositionMeta>();
const tried = new Set<string>();
let sent = 0;
let lastSentSlot = -999_999;
let startSlot = -1;

const px = (q: string, t: string): number => (Number(t) > 0 ? Number(q) / Number(t) : 0);

function ingest(batch: Batch): void {
  if (startSlot < 0) startSlot = batch.slot;
  for (const ev of batch.events) {
    if (ev.event === 'CompleteEvent') continue;
    const p = px(ev.virtual_quote_reserves, ev.virtual_token_reserves);
    if (p <= 0) continue;
    let tr = book.get(ev.mint);
    if (!tr) {
      tr = {
        open: p, high: p, lowAfterHigh: p, ema: p, spot: p,
        prints: 0, born: ev.slot, seen: ev.slot, recent: [],
      };
      book.set(ev.mint, tr);
    }
    tr.spot = p;
    tr.seen = ev.slot;
    tr.ema = tr.ema * 0.92 + p * 0.08;
    if (p >= tr.high) { tr.high = p; tr.lowAfterHigh = p; }
    else if (p < tr.lowAfterHigh) tr.lowAfterHigh = p;
    if (ev.event === 'TradeEvent') {
      tr.prints += 1;
      tr.recent.push({ buy: ev.is_buy, sol: Number(BigInt(ev.quote_amount)) / LAMPORTS });
      if (tr.recent.length > 40) tr.recent.shift();
    }
  }
}

function sellSignals(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  state.positions.forEach((pos, mint) => {
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) return;
    const p = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
    let m = meta.get(mint);
    if (!m) { m = { at: batch.slot, paid: p, best: p }; meta.set(mint, m); }
    if (p > m.best) m.best = p;
    const heldSlots = batch.slot - m.at;
    const gain = p / m.paid - 1;
    const fadeFromBest = m.best > 0 ? p / m.best - 1 : 0;
    const exit =
      gain >= 0.24 ||                       // bounce target reached
      gain <= -0.15 ||                      // thesis wrong, cut
      (gain >= 0.12 && fadeFromBest <= -0.09) || // protect a working bounce
      heldSlots > 1000 ||                   // bounces are quick or absent
      (heldSlots > 350 && gain < -0.04);
    if (exit) {
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 1000 });
      meta.delete(mint);
    }
  });
  for (const mint of Array.from(meta.keys())) {
    if (!state.positions.has(mint)) meta.delete(mint);
  }
  return orders;
}

function buySignal(state: BotState, batch: Batch): OrderInput[] {
  if (sent >= BUY_BUDGET || batch.slot - lastSentSlot < 45) return [];
  if (state.positions.size + state.pending.size >= OPEN_LIMIT) return [];
  const elapsed = batch.slot - startSlot;
  const desperate = tried.size < 22 && elapsed > 30_000;

  let bestMint = '';
  let bestScore = -1;
  let bestStake = 0n;
  let bestPx = 0;
  book.forEach((tr, mint) => {
    if (tried.has(mint) || state.positions.has(mint)) return;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) return;
    const age = batch.slot - tr.born;
    if (age < 120 || age > 9000 || batch.slot - tr.seen > 90) return;
    if (tr.prints < (desperate ? 25 : 40)) return;
    if (tr.high < tr.open * (desperate ? 1.5 : 1.9)) return; // must have run first
    const drawdown = 1 - tr.spot / tr.high;
    if (drawdown < (desperate ? 0.26 : 0.35) || drawdown > 0.68) return;
    if (tr.spot < tr.lowAfterHigh * 1.035) return; // lifting off the low
    if (tr.spot < tr.ema * 0.99) return; // short trend no longer collapsing
    const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
    if (realSol < (desperate ? 2.5 : 4)) return;
    let buySol = 0;
    let sellSol = 0;
    for (const r of tr.recent) { if (r.buy) buySol += r.sol; else sellSol += r.sol; }
    if (buySol + sellSol <= 0 || buySol / (buySol + sellSol) < 0.52) return;
    const cap = (state.maxBuyLamports(mint) * 95n) / 100n;
    const stake = cap < TICKET ? cap : TICKET;
    if (stake < FLOOR_TICKET || stake > state.freeCashLamports() / 5n) return;
    const score = drawdown * 2 + Math.min(realSol, 40) / 40 + buySol / (buySol + sellSol);
    if (score > bestScore || (score === bestScore && mint < bestMint)) {
      bestScore = score; bestMint = mint; bestStake = stake; bestPx = tr.spot;
    }
  });
  if (!bestMint) return [];
  tried.add(bestMint);
  sent += 1;
  lastSentSlot = batch.slot;
  meta.set(bestMint, { at: batch.slot, paid: bestPx, best: bestPx });
  return [{ side: 'buy', mint: bestMint, quote_lamports: bestStake, max_slippage_bps: 800 }];
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    ingest(batch);
    const sells = sellSignals(state, batch);
    return (sells.length > 0 ? sells : buySignal(state, batch)).slice(0, 8);
  },
});
