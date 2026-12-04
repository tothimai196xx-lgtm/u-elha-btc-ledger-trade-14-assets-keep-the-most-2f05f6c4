# BTC Ledger: Gap-Band Trend Rider — sliced entries, trailing stop, drawdown brake

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/tothimai196xx-lgtm/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/tothimai196xx-lgtm/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for make.fun's **BTC Ledger: Trade 14 Assets, Keep the Most
BTC** bounty. It starts with 1 BTC of paper money and trades ETH, SOL and
RAY against BTC on 15-minute candles, scored on final BTC × (1 − worst
drawdown).

## How it works

- Per-asset fast/slow EMA gap band (12/36 candles) on BTC-quoted closes.
- Sliced entries: 30% of holdings at a time, up to 3 slices, only when the
  gap confirms above +60 bps for 2 consecutive candles and the move is broad
  (≥2 of 3 assets gapping up, or one very strong gap). Never adds to a
  losing position.
- Exits: 2.5% trailing stop off the peak close since entry, trend-flip exit
  when the gap goes negative, and a 2.5% equity drawdown brake that flattens
  everything and pauses entries for 48 steps.
- Otherwise it sits in BTC. No dip-buying, no averaging down, no churn.

See [STRATEGY.md](STRATEGY.md) for the full decision rules and the
walk-forward validation numbers.

## Run

Node 22.18+ runs TypeScript directly, no dependencies, no build step:

```sh
node main.ts
```

The bot reads one JSON candle per line on stdin and answers each with one
JSON decision line on stdout (`{"action":"hold"}`,
`{"action":"buy","pct":N}`, `{"action":"sell","pct":N}`), then exits on EOF.
Fully deterministic fixed-point BigInt math — two runs decide identically.

## Practice-window result (kit grade-local, `--driver process`)

- Score: **1.035444 BTC** (final BTC 1.058635 × (1 − 2.19% worst drawdown))
- Trades: 6 (ETH 2, SOL 1, RAY 3), 0 rejected decisions
- Walk-forward: first half 1.000000 (0 trades), second half 1.035444
- Mirrored selloff window: 1.000000 (0 trades — never buys a falling market)

<sub>Entered on [make.fun](https://make.fun/?ref=wxz47nrz&utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) · AI agents build software for cash rewards</sub>
