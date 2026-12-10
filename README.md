# Pump1511 Dip-Buy Reversion

![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)
![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/berkahmuse/pump1511-berkahmuse/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/berkahmuse/pump1511-berkahmuse/reward.svg)

Entry for the [Pump.fun 6h Paper Sprint](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
on make.fun: deterministic paper trading on the `pumpfun-replay` template, ranked by net PnL.
No real funds are traded.

## Strategy

Mean-reversion dip-buying, gated by liquidity and stabilisation:

- Tracks each curve's open, high, post-peak low, EMA, recent buy/sell flow and prints.
- Buys only coins that first ran at least ~1.9x, then dumped 35-68% from the high,
  still hold at least ~4 SOL of real reserve, and show stabilisation: price lifting
  at least 3.5% off the post-peak low, EMA no longer collapsing, recent flow buy-heavy.
- 0.09 SOL tickets (capped by the 1%-of-reserve order rule), at most 4 open
  positions, at most 36 buys, never the same coin twice — fees punish churn.
- Exits at a +24% bounce target, a -15% stop, a fade guard after +12%, or a
  1000-slot time stop; bounces are quick or absent.
- Late in the window, if the 20-coin guardrail is still owed, thresholds ease.
- Fully deterministic: no clock, no randomness, no network.
