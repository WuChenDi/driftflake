# driftflake

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![npm version](https://img.shields.io/npm/v/@cdlab/driftflake)](https://www.npmjs.com/package/@cdlab/driftflake)
[![license](https://img.shields.io/npm/l/@cdlab/driftflake)](./LICENSE)

64-bit Snowflake IDs that survive the real world. When a millisecond's sequence runs out, `driftflake` **borrows future timestamps instead of waiting** (the drift algorithm); when the system clock **jumps backwards, it keeps issuing unique IDs** from reserved sequence slots instead of blocking, spinning, or throwing.

```typescript
import { GenidOptimized } from '@cdlab/driftflake'

const genid = new GenidOptimized({ workerId: 1 })

genid.nextId()      // 88349810351237
genid.parse(genid.nextId())
// { timestamp: 2026-07-09T13:20:11.000Z, timestampMs: ..., workerId: 1, sequence: 6 }
```

## Why

- **Drift mode** — a plain Snowflake generator stalls until the next millisecond once the per-ms sequence is exhausted. Drift mode borrows the next millisecond's timestamp and keeps going, so short bursts run far above the nominal sequence capacity.
- **Non-blocking clock rollback** — NTP corrections and VM migrations move clocks backwards. While the clock is behind, IDs are issued from earlier time ticks combined with reserved sequence slots (`0-4`; normal IDs start at `5`), so they can never collide with regular IDs — and generation never blocks or spins.
- **Fail-fast configuration** — every provided-but-invalid option (out of range, non-integer, `maxSeqNumber` beyond what `seqBitLength` can hold) throws at construction. A config typo produces an error, not a silently different bit layout.
- **Predictable ID types** — `nextBigId()` always returns `bigint`, `nextNumber()` always returns a safe `number` (or throws), `nextId()` auto-selects. See [number or bigint?](#number-or-bigint).
- **Built-in observability** — per-instance statistics, ID parsing, validation, and annotated binary formatting.
- **Zero runtime dependencies** — ships ESM + CJS with full TypeScript types.

## Install

```bash
npm install @cdlab/driftflake
# or
pnpm add @cdlab/driftflake
```

> Requires Node.js >= 22.

## Quick start

```typescript
import { GenidOptimized } from '@cdlab/driftflake'

// One instance per worker/process, each with a distinct workerId.
const genid = new GenidOptimized({ workerId: 1 })

const id = genid.nextId()            // number | bigint (auto-selects)
const ids = genid.nextBatch(1000)    // batch generation

genid.parse(id)
// => { timestamp: Date, timestampMs: number, workerId: 1, sequence: number }

genid.isValid(id)                    // structural validation
genid.isValid(id, true)              // + workerId must match this instance
```

The only required option is `workerId`. Every ID embeds it, so two instances with different `workerId`s can never collide; two instances sharing a `workerId` can. Uniqueness is guaranteed **per `workerId`**, and instances are **not thread-safe** — give each worker/process its own instance and ID.

## Configuration

```typescript
const genid = new GenidOptimized({
  workerId: 1,               // required
  workerIdBitLength: 10,     // support 1024 nodes
  seqBitLength: 12,          // 4096 sequence slots per millisecond
  baseTime: new Date('2024-01-01').valueOf(),
})
```

| Option              | Type          | Default            | Constraints                                        |
| ------------------- | ------------- | ------------------ | -------------------------------------------------- |
| `workerId`          | `number`      | — (required)       | integer, `0` to `2^workerIdBitLength - 1`          |
| `method`            | `GenidMethod` | `DRIFT`            | `DRIFT` or `TRADITIONAL`                           |
| `baseTime`          | `number`      | `1577836800000`    | integer ms, `>= 1`, not in the future (2020-01-01) |
| `workerIdBitLength` | `number`      | `6`                | integer, `1-15`                                    |
| `seqBitLength`      | `number`      | `6`                | integer, `3-21`                                    |
| `maxSeqNumber`      | `number`      | `2^seqBitLength-1` | integer, `<= 2^seqBitLength - 1`                   |
| `minSeqNumber`      | `number`      | `5`                | integer, `>= 5` (`0-4` reserved for rollback)      |
| `topOverCostCount`  | `number`      | `2000`             | integer, `>= 1` (max drift distance in ms)         |

Additional cross-field rule: `workerIdBitLength + seqBitLength <= 22`.

Defaults apply only to **omitted** options. Any provided value that violates its constraint throws an `Error` at construction:

```typescript
new GenidOptimized({ workerId: 1, seqBitLength: 99 })
// Error: [GenidOptimized] seqBitLength must be an integer between 3 and 21
```

Pick `method: GenidMethod.TRADITIONAL` when strict timestamp ordering matters more than burst throughput: it waits for the next millisecond instead of drifting (see [Drift mode](#drift-mode-and-the-restart-window)).

## number or bigint?

JavaScript `number` is only safe up to `2^53 - 1`. driftflake gives you three ways to deal with that:

```typescript
genid.nextBigId()   // always bigint — safest, use for new systems
genid.nextNumber()  // always number — throws once IDs exceed 2^53 - 1
genid.nextId()      // number while it fits, bigint afterwards
```

An ID exceeds `2^53` once the milliseconds elapsed since `baseTime` reach `2^(53 - workerIdBitLength - seqBitLength)`. With the default layout (12 non-timestamp bits, baseTime 2020-01-01) that happens around the year **2089**. With large bit lengths (`workerIdBitLength + seqBitLength` near 22) it happens immediately — `nextId()` then always returns `bigint` and `nextNumber()` always throws. If you persist IDs as JSON numbers or hand them to systems that only speak doubles, plan around this boundary; otherwise use `nextBigId()` and store them as strings or 64-bit integers.

## How it works

### ID structure (64-bit)

```
|------------ Timestamp ------------|-- Worker ID --|-- Sequence --|
        42-60 bits                      1-15 bits       3-21 bits
```

Default layout: timestamp 52 bits (~142,000 years; `number`-safe for ~69 years from baseTime) | worker ID 6 bits (64 nodes) | sequence 6 bits (59 IDs/ms — slots `5-63`, since `0-4` are reserved for rollback).

### Drift mode and the restart window

In `DRIFT` mode (the default), exhausting a millisecond's sequence advances the timestamp by one — the generator "borrows" a future millisecond and keeps issuing IDs, up to `topOverCostCount` ms ahead of the wall clock. The clock catches up on its own; sustained overload self-limits at that cap.

The trade-off: borrowed timestamps live only in memory. If the process **restarts inside the borrow window**, the new instance starts from the wall clock and can re-issue timestamp+sequence pairs the previous instance already used. Mitigations:

- delay serving IDs for `topOverCostCount` ms after a restart, or
- persist the last used time tick (disk, Redis, …) and resume from it.

`TRADITIONAL` mode never borrows, so it has no restart window — at the cost of waiting out each exhausted millisecond.

### Clock rollback

When the wall clock moves backwards, the generator issues *turn-back IDs*: starting one tick before the last used timestamp and walking one tick further back per ID, each combined with a reserved sequence slot (`0-4`). Normal generation starts at `minSeqNumber = 5`, so turn-back IDs are collision-free by construction. Once the clock catches up, the normal path resumes. Each rollback event increments `turnBackCount` in `getStats()`.

Note that turn-back IDs are intentionally *smaller* than the IDs issued just before the rollback — global monotonicity is sacrificed to keep generation non-blocking. If you need strict monotonicity across rollbacks, gate on `getStats().turnBackCount`.

### Core flow

```mermaid
graph TB
    A[Generate ID] --> B{In drift mode?}

    B -->|No| C{Check clock}
    C -->|Rolled back| D[Turn-back ID from reserved sequence 0-4]
    C -->|Advanced| E[Reset sequence, current tick]
    C -->|Same ms| F{Sequence exhausted?}
    F -->|No| G[Next sequence slot]
    F -->|Yes, DRIFT| H[Borrow next tick, enter drift mode]
    F -->|Yes, TRADITIONAL| I[Wait for next ms]

    B -->|Yes| J{Clock caught up?}
    J -->|Yes| K[Exit drift, resume normal]
    J -->|"No, over topOverCostCount"| L[Wait for next ms, exit drift]
    J -->|No| M[Continue on borrowed ticks]
```

## API

### Generating

```typescript
genid.nextId()             // number | bigint (auto-selects)
genid.nextNumber()         // number; throws beyond the safe range
genid.nextBigId()          // bigint, always
genid.nextBatch(100)       // Array<number | bigint>
genid.nextBatch(100, true) // bigint[]
```

### Parsing and validating

```typescript
genid.parse(id)   // accepts number | bigint | string
// => { timestamp: Date, timestampMs: number, workerId: number, sequence: number }

genid.isValid(id)                              // structural check
genid.isValid(id, true)                        // workerId must match this instance
genid.isValid(id, { afterTime: startupTime })  // reject IDs generated before a time
genid.isValid(id, { strictWorkerId: true, afterTime: startupTime })
```

### Monitoring and debugging

```typescript
genid.getStats()
// => {
//   totalGenerated: 1000,
//   overCostCount: 10,        // drift events
//   turnBackCount: 2,         // clock-rollback events
//   spinFallbackCount: 0,     // spin-guard gave up waiting for the clock;
//                             // non-zero indicates an abnormal system clock
//   uptimeMs: 60000,          // clamped >= 0 even if the clock moves back
//   avgPerSecond: 16,
//   currentState: 'NORMAL' | 'OVER_COST'
// }

genid.resetStats()

genid.getConfig()
// => {
//   method: 'DRIFT', workerId: 1,
//   workerIdRange: '0-63', sequenceRange: '5-63',
//   maxSequence: 63, idsPerMillisecond: 59,
//   baseTime: Date, timestampBits: 52, workerIdBits: 6, sequenceBits: 6
// }

genid.formatBinary(id)
// ID: 123456789012345
// Binary (64-bit):
// 0000000000011010... - Timestamp (52 bits) = 2025-10-17T...
// 000001 - Worker ID (6 bits) = 1
// 101010 - Sequence (6 bits) = 42
```

## Performance

Throughput is bounded by sequence slots per millisecond; `seqBitLength` scales it linearly:

|  seqBitLength   | Slots/ms |          Throughput |
| :-------------: | -------: | ------------------: |
|        3        |        3 |      ~3,000 IDs/sec |
|        4        |       11 |     ~11,000 IDs/sec |
| **6** (default) |   **59** | **~58,000 IDs/sec** |
|        8        |      251 |    ~247,000 IDs/sec |
|       10        |    1,019 |  ~1,000,000 IDs/sec |
|       14        |   16,379 |  ~4,500,000 IDs/sec |

> Measured on Node.js v22 (x64); P99 single-call latency < 1µs. Actual results vary — run `pnpm run benchmark` to probe your own machine: it reports single-call and batch throughput, latency percentiles, DRIFT vs TRADITIONAL comparison, memory footprint, and suggested test thresholds (60% of measured peak).

## Notes

- Each worker/process must use a **unique `workerId`**; uniqueness is guaranteed per `workerId`.
- Instances are **not thread-safe** — do not share one across threads.
- `workerIdBitLength + seqBitLength` must not exceed `22`.
- Sequence values `0-4` are reserved for clock-rollback handling.
- In `DRIFT` mode, restarting inside the borrow window can re-issue borrowed timestamps — see [the restart window](#drift-mode-and-the-restart-window).

## Development

```bash
pnpm install
pnpm run build        # ESM + CJS via tsdown
pnpm run test         # vitest
pnpm run test:perf    # gated throughput assertions
pnpm run benchmark    # environment capability probe
pnpm run typecheck
pnpm run lint
```

## License

[MIT](./LICENSE) License © 2025-PRESENT [wudi](https://github.com/WuChenDi)
