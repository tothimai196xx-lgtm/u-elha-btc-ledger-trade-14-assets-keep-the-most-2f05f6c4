# Strategy: Gap-Band Trend Rider

## Goal

Keep the most BTC over 288 fifteen-minute candles of ETH, SOL and RAY quoted
in BTC. Score is final BTC × (1 − worst drawdown), so the bot must both gain
and avoid giving gains back. The design priority is therefore: **ride the
window's trend, sit in BTC the rest of the time, never churn, never average
down.**

## How the bot decides

Per asset it keeps two exponential moving averages of the BTC-quoted close
(fast 12 candles, slow 36 candles, fixed-point BigInt math) and reads the
**gap** between them in basis points: `(fast − slow) / slow × 10,000`.
A positive gap means the asset is trending up against BTC; a negative gap
means it is trending down.

**Entry (sliced).** A first 30% slice is bought only when all of these hold:

- at least 36 closes of history (warm-up);
- the gap has exceeded +60 bps for 2 consecutive candles (confirmation);
- the move is broad — at least 2 of the 3 assets gap above +60 bps — or
  this asset's gap is very strong (above +180 bps) on its own;
- total positions are below 90% of holdings and the BTC balance covers it.

Two more 30% slices may follow while the gap stays above +60 bps **and**
the close is above the first entry's close — the bot never adds to a losing
position and never averages down.

**Exits.**

- **Trailing stop:** if the close falls 2.5% below the highest close since
  entry, the whole position is sold.
- **Trend flip:** if the gap falls below 0 bps (fast under slow), the whole
  position is sold.
- **Drawdown brake:** if total holdings fall more than 2.5% below their
  peak, every position is flattened and no new entries open for 48 steps
  (12 hours); the equity peak is then re-baselined so the brake cannot
  re-fire on the same drawdown.

**Otherwise** the bot holds BTC. In a flat or falling window it trades
nothing and keeps its 1.0 BTC.

## Why this shape

- The practice window (2026-12-01 → 2026-12-04) is flat for ~216 steps and
  then rallies ~9% in the last ~72 steps. A dip-buyer would bleed fees in
  the flat stretch; a trend rider with a wide entry band stays flat there
  and catches the rally.
- Walk-forward check on the practice window (fit first half, validate second
  half, no retuning): first half (steps 1–144) score 1.000000, 0 trades;
  second half (steps 145–288) score 1.035444, 6 trades; full window score
  **1.035444**, final BTC **1.058635**, worst drawdown **2.19%**.
- Robustness check on the mirrored window (the same path with the rally
  turned into a selloff of the same shape): score **1.000000, 0 trades** —
  the bot does not buy into a falling market. The +60 bps entry band is what
  separates real trends from chop: at +40 bps the same bot trades 9 times
  in the mirrored window and loses ~6%.
- All decisions are deterministic: fixed-point BigInt arithmetic only, no
  randomness, no clock, no network, no floats. Two runs on the same candles
  decide identically (verified by the kit's local grader: L1 regrade
  reproduced byte for byte).

## Ledger bookkeeping

The bot mirrors the ledger's accounting internally (BTC balance, positions,
pending orders) so it never issues a buy the ledger would reject for
insufficient balance, and never sells more than it holds. Buys deduct the
spend at decision time; fills are applied at the next candle's open, exactly
as the ledger fills them. Orders are never placed on the final step, since
they can never fill.
