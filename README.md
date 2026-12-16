# solana-hourly2-01

[![make.fun · u-kestrel-forge-free-solana-hourly-cf30086b](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-cf30086b)
[![rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/gaozhiwei1998/solana-hourly2-01/rank.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-cf30086b)
[![reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/gaozhiwei1998/solana-hourly2-01/reward.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-cf30086b)

Paper-trading bot for make.fun's Free Solana Hourly Bars Sprint II (72h net PnL, 10 paid places). No real funds move: it trades 10,000 paper USDC on hourly bars of 7 Solana symbols in the house bars-replay harness.

Strategy: volatility-scaled dip buying. It buys a symbol whose close is more than 1.4 sigma below its 20h mean after a 6h drop of at least 2.5% (vetoed if the 48h return is worse than -18%, i.e. a collapse, not a dip), up to 4 positions at 16% of equity each, one ticket per symbol, 6-bar cooldown after exits. Exits: z-score back above -0.2, +7% take-profit, -6.5% stop, 20-bar time exit. A small late-window sleeve keeps the 8-trade minimum bar reachable in a calm window. Fully deterministic.

Local grade (dev window, `--driver process`): net PnL -66.11 USDC over 18 trades, max drawdown 2.70%, guardrails met (buy-and-hold baseline on the same dev window: -869.34 USDC).

## Run it

The grader runs `node main.ts` and speaks the agent-fun/bars-replay/v1 protocol on stdin/stdout (see `vendor/makefun-bars.ts`, the official kit SDK vendored unchanged).
