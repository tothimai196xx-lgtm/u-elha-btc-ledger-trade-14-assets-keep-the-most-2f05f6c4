// BTC Ledger: Gap-Band Trend Rider.
// Reads one BTC-quoted 15-minute candle per line on stdin (ETH, SOL, RAY in order),
// answers each with exactly one JSON decision line on stdout, then exits on EOF.
//
// Idea: ride the window's trend and otherwise sit in BTC. Per asset, a slow/fast
// EMA gap band says which way the trend points; entries are sliced in (30% of
// holdings at a time, up to three slices) only when the gap has confirmed over two
// consecutive candles and the move is broad (at least two assets gapping up, or one
// very strong gap). Exits are a trailing stop off the peak close since entry plus
// a trend-flip exit, and a global equity drawdown brake that flattens everything
// and pauses new entries. No dip-buying, no averaging down, no churn.
//
// Everything is deterministic: fixed-point BigInt math only (no floats, no random,
// no clock, no I/O besides stdin/stdout), so two runs decide identically.

import * as fs from "node:fs";
import * as readline from "node:readline";

// ---------------------------------------------------------------- parameters
const FAST_N = 12; // fast EMA length, in candles
const SLOW_N = 36; // slow EMA length, in candles
const ENTRY_GAP_BPS = 60; // enter when fast sits this far above slow (basis points)
const STRONG_GAP_MULT = 3; // solo entry allowed when gap exceeds this x ENTRY_GAP_BPS
const EXIT_GAP_BPS = 0; // exit when the gap falls below this (basis points)
const CONFIRM = 2; // consecutive candles above ENTRY_GAP_BPS before first entry
const TRAIL_BPS = 250; // trailing stop: exit when close falls this far below peak
const BRAKE_BPS = 250; // equity drawdown brake (basis points from peak equity)
const COOLDOWN_STEPS = 48; // steps with no new entries after the brake fires
const SLICE_PCT = 30; // each slice buys this % of total holdings
const MAX_SLICES = 3; // slices per asset
const MAX_EXPOSURE_BPS = 9000; // do not buy while positions are >= 90% of holdings
const MIN_CLOSES = 36; // closes of history before the first entry
const STOP_BUY_STEP = 286; // no new buys at or after this step index
const STOP_ALL_STEP = 287; // no orders at or after this step index (they never fill)

// ------------------------------------------------------------------ constants
const PBTC = 10n ** 12n; // pBTC per BTC, and 10^-12 units per whole unit
const START_PBTC = PBTC; // 1.0 BTC of paper money
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000
const FEE_DEN = 10000n;
const SCALE = 1_000_000n; // fixed-point scale for EMA values
const BPS = 10000n;

const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;
const valueOf = (qty: bigint, price: bigint): bigint => (qty * price) / PBTC;

// ---------------------------------------------------------------------- state
interface AssetState {
  count: number; // closes seen
  fast: bigint; // fast EMA, scaled by SCALE
  slow: bigint; // slow EMA, scaled by SCALE
  gapBps: bigint; // (fast - slow) / slow, in basis points
  confirm: number; // consecutive closes with gap above ENTRY_GAP_BPS
  slices: number; // slices currently held
  qty: bigint; // filled position, 10^-12 units (includes qty with a sell pending)
  pendingSellQty: bigint; // qty of a sell waiting to fill
  pendingBuySpend: bigint; // spend of a buy waiting to fill (0n when none)
  peakClose: bigint; // highest close since the first slice
  entryClose: bigint; // close of the first slice (never add to a losing position)
  latestClose: bigint;
}

const ASSETS = ["ETH", "SOL", "RAY"] as const;
type Asset = (typeof ASSETS)[number];

const state = new Map<Asset, AssetState>();
for (const a of ASSETS) {
  state.set(a, {
    count: 0,
    fast: 0n,
    slow: 0n,
    gapBps: 0n,
    confirm: 0,
    slices: 0,
    qty: 0n,
    pendingSellQty: 0n,
    pendingBuySpend: 0n,
    peakClose: 0n,
    entryClose: 0n,
    latestClose: 0n,
  });
}

let btcBal = START_PBTC; // BTC balance; buy spends are deducted at decision time
let stepIndex = -1; // increments when the candle timestamp changes
let lastT = -1;
let peakE = START_PBTC; // highest total holdings seen
let brakeActive = false;
let cooldownUntil = -1;

// Total holdings estimate: BTC + positions at latest close + pending buys at
// cost after fee (pending sells stay valued at latest close, as the ledger
// values them until they fill). Matches the harness closely enough for sizing.
function equity(): bigint {
  let e = btcBal;
  for (const a of ASSETS) {
    const s = state.get(a)!;
    if (s.qty > 0n) e += valueOf(s.qty, s.latestClose);
    if (s.pendingBuySpend > 0n) e += afterFee(s.pendingBuySpend);
  }
  return e;
}

function positionsValue(): bigint {
  let v = 0n;
  for (const a of ASSETS) {
    const s = state.get(a)!;
    if (s.qty > 0n) v += valueOf(s.qty, s.latestClose);
    if (s.pendingBuySpend > 0n) v += afterFee(s.pendingBuySpend);
  }
  return v;
}

function anyPositionHeld(): boolean {
  for (const a of ASSETS) {
    const s = state.get(a)!;
    if (s.qty > 0n || s.pendingBuySpend > 0n) return true;
  }
  return false;
}

// ------------------------------------------------------------------ decisions
function sellAll(a: Asset): string {
  const s = state.get(a)!;
  const avail = s.qty - s.pendingSellQty;
  if (avail <= 0n) return '{"action":"hold"}';
  s.pendingSellQty = s.qty; // whole position; the ledger caps a 100% sell the same way
  s.slices = 0;
  s.peakClose = 0n;
  s.entryClose = 0n;
  s.confirm = 0;
  return '{"action":"sell","pct":100}';
}

function buySlice(a: Asset, e: bigint): string {
  const s = state.get(a)!;
  const spend = (e * BigInt(SLICE_PCT)) / 100n;
  if (spend <= 0n) return '{"action":"hold"}';
  // The ledger rejects a buy when spend exceeds balance less pending buy spends.
  // Our btcBal already has every decided buy spend deducted, so it is exactly
  // the balance the ledger will compare against.
  if (spend > btcBal) return '{"action":"hold"}';
  btcBal -= spend;
  s.pendingBuySpend = spend;
  s.slices += 1;
  if (s.peakClose === 0n) s.peakClose = s.latestClose;
  if (s.entryClose === 0n) s.entryClose = s.latestClose;
  return `{"action":"buy","pct":${SLICE_PCT}}`;
}

// The open price is needed to apply fills, so the per-line handler below does
// the fill step with the line's open before running the signal logic.
function onLine(asset: Asset, open: bigint, close: bigint): string {
  const s = state.get(asset)!;

  // 1. Apply pending fills for this asset at this candle's open.
  if (s.pendingBuySpend > 0n) {
    const q = (afterFee(s.pendingBuySpend) * PBTC) / open;
    if (q > 0n) s.qty += q;
    s.pendingBuySpend = 0n;
  }
  if (s.pendingSellQty > 0n) {
    const gross = valueOf(s.pendingSellQty, open);
    btcBal += afterFee(gross);
    s.qty -= s.pendingSellQty;
    s.pendingSellQty = 0n;
  }

  // 2. Update latest close and the EMA gap band (fixed-point BigInt).
  s.latestClose = close;
  const scaled = close * SCALE;
  if (s.count === 0) {
    s.fast = scaled;
    s.slow = scaled;
  } else {
    s.fast += ((scaled - s.fast) * 2n) / BigInt(FAST_N + 1);
    s.slow += ((scaled - s.slow) * 2n) / BigInt(SLOW_N + 1);
  }
  s.count += 1;
  s.gapBps = s.slow === 0n ? 0n : ((s.fast - s.slow) * BPS) / s.slow;
  if (s.gapBps > BigInt(ENTRY_GAP_BPS)) s.confirm += 1;
  else s.confirm = 0;

  // 3. Equity, peak, drawdown brake.
  const e = equity();
  if (e > peakE) peakE = e;
  const ddBps = peakE === 0n ? 0n : ((peakE - e) * BPS) / peakE;
  if (!brakeActive && ddBps > BigInt(BRAKE_BPS)) {
    brakeActive = true;
    cooldownUntil = stepIndex + COOLDOWN_STEPS;
  }

  // 4. No orders on the final steps (they can never fill).
  if (stepIndex >= STOP_ALL_STEP) return '{"action":"hold"}';

  // 5. Brake: flatten everything, no new entries until the cooldown passes.
  // Once flat, re-baseline the equity peak so the brake does not re-fire on
  // the same drawdown.
  if (brakeActive) {
    if (!anyPositionHeld()) peakE = e;
    if (stepIndex >= cooldownUntil) brakeActive = false;
    else {
      if (s.qty - s.pendingSellQty > 0n) return sellAll(asset);
      return '{"action":"hold"}';
    }
  }

  const holding = s.qty - s.pendingSellQty > 0n;

  // One pending order per asset at a time: wait for the fill before deciding
  // anything new on this asset.
  if (s.pendingBuySpend > 0n || s.pendingSellQty > 0n) return '{"action":"hold"}';

  // 6. Exits while holding: trailing stop, then trend flip.
  if (holding) {
    if (close > s.peakClose) s.peakClose = close;
    if (s.peakClose > 0n && close * BPS < s.peakClose * (BPS - BigInt(TRAIL_BPS))) {
      return sellAll(asset);
    }
    if (s.gapBps < BigInt(EXIT_GAP_BPS)) return sellAll(asset);
    // Add another slice while the trend is still confirming and the
    // position is not underwater (never average down).
    if (
      s.slices < MAX_SLICES &&
      s.gapBps > BigInt(ENTRY_GAP_BPS) &&
      close > s.entryClose &&
      stepIndex < STOP_BUY_STEP &&
      positionsValue() * BPS < e * BigInt(MAX_EXPOSURE_BPS)
    ) {
      return buySlice(asset, e);
    }
    return '{"action":"hold"}';
  }

  // 7. Entries: warmup, confirmation, breadth, balance, exposure cap.
  if (s.count < MIN_CLOSES) return '{"action":"hold"}';
  if (s.confirm < CONFIRM) return '{"action":"hold"}';
  if (stepIndex >= STOP_BUY_STEP) return '{"action":"hold"}';
  let breadth = 0;
  for (const other of ASSETS) {
    if (state.get(other)!.gapBps > BigInt(ENTRY_GAP_BPS)) breadth += 1;
  }
  const strongSolo = s.gapBps > BigInt(ENTRY_GAP_BPS * STRONG_GAP_MULT);
  if (breadth < 2 && !strongSolo) return '{"action":"hold"}';
  if (positionsValue() * BPS >= e * BigInt(MAX_EXPOSURE_BPS)) return '{"action":"hold"}';
  return buySlice(asset, e);
}

// ------------------------------------------------------------------------ io
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line: string) => {
  let answer = '{"action":"hold"}';
  try {
    const msg = JSON.parse(line) as {
      asset?: string;
      t?: number;
      open?: string;
      close?: string;
    };
    if (
      typeof msg.asset === "string" &&
      (ASSETS as readonly string[]).includes(msg.asset) &&
      typeof msg.t === "number" &&
      typeof msg.open === "string" &&
      typeof msg.close === "string"
    ) {
      if (msg.t !== lastT) {
        stepIndex += 1;
        lastT = msg.t;
      }
      answer = onLine(msg.asset as Asset, BigInt(msg.open), BigInt(msg.close));
    }
  } catch {
    answer = '{"action":"hold"}';
  }
  // Synchronous write: the answer is out before the next line is processed.
  fs.writeSync(1, answer + "\n");
});
