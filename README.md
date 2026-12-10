[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/toirant/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81-repo/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/toirant/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81-repo/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

# Pump.fun 6h Paper Sprint — Momentum Bot

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by `net_pnl`). Paper money only — 10 SOL of
play capital, no real funds.

## Strategy

Buy the pullback, not the pop. A fresh memecoin's first trades shove its
bonding-curve price up fast, and most coins then bleed straight back down —
chasing that first pop loses on the median coin. The coins worth owning are
the ones that pumped, pulled back, and are bouncing again:

- **Entry:** a coin whose price ran at least 25% over its creation price,
  then pulled back at least 12% from its running peak, and is rising again
  (price above where it stood 3 trades ago), with buys still at least 60%
  of its SOL flow.
- **Exit:** take profit at +20% over the fill price, cut the loss at −10%,
  or sell whatever is left after 1,800 slots.
- **Sizing:** one 0.50 SOL stake per coin (capped by the 1%-of-real-reserve
  order cap), at most 5 open positions, so the bot keeps cycling through
  the many coins of the 6-hour window and clears the 20-coin round-trip
  guardrail with room to spare.

## How it runs

The grader runs `node /bot/main.ts` (Node 22 strips the types; no build, no
install). `main.ts` is a fresh, self-contained strategy on top of the
vendored `vendor/makefun-bot.ts` shim (a byte-identical copy of the kit's
`sdk/ts/makefun-bot.ts`), which owns the `agent-fun/replay/v2` wire protocol:
one JSON line in per batch from stdin, exactly one reply line out.

Everything is deterministic: no clock, no environment, no `Math.random`.
All decisions come from the batch the harness hands over and the bot's own
per-mint bookkeeping, so the two grading executions produce identical
action logs.

## Files

- `main.ts` — the strategy (entrypoint).
- `vendor/makefun-bot.ts` — the replay protocol shim from the starter kit.
- `.makefun/owner.json` — the entrant's claim file.

## Bounty

[Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) — free entry, top 10 bots beating the house baseline share $2.00 USDC.
