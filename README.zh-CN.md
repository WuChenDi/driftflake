# driftflake

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![npm version](https://img.shields.io/npm/v/@cdlab/driftflake)](https://www.npmjs.com/package/@cdlab/driftflake)
[![license](https://img.shields.io/npm/l/@cdlab/driftflake)](./LICENSE)

经得起真实环境考验的 64 位 Snowflake ID。当某一毫秒的序列号耗尽时，`driftflake` **借用未来时间戳继续生成而不是原地等待**（漂移算法）；当系统时钟**回拨时，通过保留序列号持续签发唯一 ID**，不阻塞、不自旋、不抛错。

```typescript
import { GenidOptimized } from '@cdlab/driftflake'

const genid = new GenidOptimized({ workerId: 1 })

genid.nextId()      // 88349810351237
genid.parse(genid.nextId())
// { timestamp: 2026-07-09T13:20:11.000Z, timestampMs: ..., workerId: 1, sequence: 6 }
```

## 为什么选它

- **漂移模式** —— 普通 Snowflake 生成器在每毫秒序列号耗尽后只能干等下一毫秒；漂移模式借用下一毫秒的时间戳继续生成，短时突发吞吐远超名义序列容量。
- **时钟回拨不阻塞** —— NTP 校时、虚拟机迁移都会让时钟倒退。时钟落后期间，ID 由更早的时间刻度搭配保留序列号（`0-4`；常规 ID 从 `5` 开始）签发，结构上不可能与常规 ID 冲突——生成过程既不阻塞也不自旋。
- **配置快速失败** —— 任何显式传入但非法的配置项（超出范围、非整数、`maxSeqNumber` 超过 `seqBitLength` 的容量）都会在构造时抛错。配置手误得到的是一个错误，而不是一个悄然不同的位布局。
- **可预期的 ID 类型** —— `nextBigId()` 恒返回 `bigint`，`nextNumber()` 恒返回安全 `number`（越界抛错），`nextId()` 自动选择。见[用 number 还是 bigint？](#用-number-还是-bigint)。
- **内置可观测性** —— 实例级统计、ID 解析、校验、带标注的二进制格式化。
- **零运行时依赖** —— 同时提供 ESM + CJS 与完整 TypeScript 类型。

## 安装

```bash
npm install @cdlab/driftflake
# 或
pnpm add @cdlab/driftflake
```

> 需要 Node.js >= 22。

## 快速开始

```typescript
import { GenidOptimized } from '@cdlab/driftflake'

// 每个 Worker/进程一个实例，各用不同的 workerId。
const genid = new GenidOptimized({ workerId: 1 })

const id = genid.nextId()            // number | bigint（自动选择）
const ids = genid.nextBatch(1000)    // 批量生成

genid.parse(id)
// => { timestamp: Date, timestampMs: number, workerId: 1, sequence: number }

genid.isValid(id)                    // 结构校验
genid.isValid(id, true)              // 且 workerId 必须匹配当前实例
```

唯一必填项是 `workerId`。每个 ID 都内嵌它，因此 `workerId` 不同的实例永不冲突；共用同一 `workerId` 的实例则可能冲突。唯一性保证以 **workerId 为单位**，且实例**非线程安全**——请为每个 Worker/进程分配独立的实例和 ID。

## 配置

```typescript
const genid = new GenidOptimized({
  workerId: 1,               // 必填
  workerIdBitLength: 10,     // 支持 1024 个节点
  seqBitLength: 12,          // 每毫秒 4096 个序列槽位
  baseTime: new Date('2024-01-01').valueOf(),
})
```

| 配置项              | 类型          | 默认值             | 约束                                              |
| ------------------- | ------------- | ------------------ | ------------------------------------------------- |
| `workerId`          | `number`      | —（必填）          | 整数，`0` ~ `2^workerIdBitLength - 1`             |
| `method`            | `GenidMethod` | `DRIFT`            | `DRIFT` 或 `TRADITIONAL`                          |
| `baseTime`          | `number`      | `1577836800000`    | 整数毫秒，`>= 1` 且不能是未来时间（2020-01-01）   |
| `workerIdBitLength` | `number`      | `6`                | 整数，`1-15`                                      |
| `seqBitLength`      | `number`      | `6`                | 整数，`3-21`                                      |
| `maxSeqNumber`      | `number`      | `2^seqBitLength-1` | 整数，`<= 2^seqBitLength - 1`                     |
| `minSeqNumber`      | `number`      | `5`                | 整数，`>= 5`（`0-4` 保留用于时钟回拨）            |
| `topOverCostCount`  | `number`      | `2000`             | 整数，`>= 1`（最大漂移距离，毫秒）                |

跨字段约束：`workerIdBitLength + seqBitLength <= 22`。

默认值只对**未传入**的配置项生效。任何传入但违反约束的值都会在构造时抛出 `Error`：

```typescript
new GenidOptimized({ workerId: 1, seqBitLength: 99 })
// Error: [GenidOptimized] seqBitLength must be an integer between 3 and 21
```

当严格的时间戳顺序比突发吞吐更重要时，选择 `method: GenidMethod.TRADITIONAL`：序列耗尽后等待下一毫秒而不漂移（见[漂移模式](#漂移模式与重启窗口)）。

## 用 number 还是 bigint？

JavaScript 的 `number` 只在 `2^53 - 1` 内安全。driftflake 提供三种选择：

```typescript
genid.nextBigId()   // 恒为 bigint —— 最安全，新系统建议用它
genid.nextNumber()  // 恒为 number —— ID 超过 2^53 - 1 后抛错
genid.nextId()      // 放得下时返回 number，之后切换为 bigint
```

ID 超过 `2^53` 的条件是：自 `baseTime` 起经过的毫秒数达到 `2^(53 - workerIdBitLength - seqBitLength)`。默认布局（非时间戳位共 12 位，baseTime 为 2020-01-01）下约在 **2089 年**前后到达；位长较大时（`workerIdBitLength + seqBitLength` 接近 22）则立即越界——此时 `nextId()` 恒返回 `bigint`，`nextNumber()` 恒抛错。如果你把 ID 存成 JSON number 或交给只认 double 的系统，请规划好这个边界；否则直接用 `nextBigId()`，以字符串或 64 位整数存储。

## 工作原理

### ID 结构（64-bit）

```
|------------ 时间戳 ------------|-- 工作节点 ID --|-- 序列号 --|
        42-60 bits                    1-15 bits        3-21 bits
```

默认布局：时间戳 52 位（约 142,000 年；`number` 安全范围自 baseTime 起约 69 年）| 节点 ID 6 位（64 个节点）| 序列号 6 位（每毫秒 59 个 ID——槽位 `5-63`，`0-4` 保留用于回拨）。

### 漂移模式与重启窗口

`DRIFT` 模式（默认）下，某毫秒的序列号耗尽会使时间戳前进一格——生成器"借用"未来的毫秒继续签发，最多超前墙上时钟 `topOverCostCount` 毫秒。时钟会自行追上；持续过载会在该上限处自我限流。

代价是：借用的时间戳只存在于内存中。如果进程**在借用窗口内重启**，新实例从墙上时钟起步，可能重新签发上个实例已用过的时间戳+序列组合。缓解措施：

- 重启后延迟 `topOverCostCount` 毫秒再对外提供 ID；或
- 持久化最后使用的时间刻度（磁盘、Redis 等），重启后从该刻度继续。

`TRADITIONAL` 模式从不借用，因此没有重启窗口——代价是每次序列耗尽都要等待。

### 时钟回拨

墙上时钟倒退时，生成器签发*回拨 ID*：从最后使用的时间戳的前一个刻度开始，每个 ID 向更早回退一格，并搭配保留序列号（`0-4`）。常规生成从 `minSeqNumber = 5` 开始，因此回拨 ID 在结构上就不会冲突。时钟追上后恢复正常路径。每次回拨事件会使 `getStats()` 的 `turnBackCount` 加一。

注意：回拨 ID 刻意*小于*回拨前刚签发的 ID——为了保持生成不阻塞，放弃了全局单调性。若需要跨回拨的严格单调，可基于 `getStats().turnBackCount` 做门控。

### 核心流程

```mermaid
graph TB
    A[生成 ID] --> B{处于漂移模式?}

    B -->|否| C{检测时钟}
    C -->|回拨| D[使用保留序列号 0-4 签发回拨 ID]
    C -->|前进| E[重置序列号, 使用当前刻度]
    C -->|同一毫秒| F{序列号耗尽?}
    F -->|否| G[使用下一个序列槽位]
    F -->|"是, DRIFT"| H[借用下一刻度, 进入漂移模式]
    F -->|"是, TRADITIONAL"| I[等待下一毫秒]

    B -->|是| J{时钟已追上?}
    J -->|是| K[退出漂移, 恢复正常]
    J -->|"否, 超过 topOverCostCount"| L[等待下一毫秒, 退出漂移]
    J -->|否| M[继续使用借用刻度]
```

## API

### 生成

```typescript
genid.nextId()             // number | bigint（自动选择）
genid.nextNumber()         // number；超出安全范围抛错
genid.nextBigId()          // 恒为 bigint
genid.nextBatch(100)       // Array<number | bigint>
genid.nextBatch(100, true) // bigint[]
```

### 解析与校验

```typescript
genid.parse(id)   // 接受 number | bigint | string
// => { timestamp: Date, timestampMs: number, workerId: number, sequence: number }

genid.isValid(id)                              // 结构校验
genid.isValid(id, true)                        // workerId 必须匹配当前实例
genid.isValid(id, { afterTime: startupTime })  // 拒绝早于指定时间生成的 ID
genid.isValid(id, { strictWorkerId: true, afterTime: startupTime })
```

### 监控与调试

```typescript
genid.getStats()
// => {
//   totalGenerated: 1000,
//   overCostCount: 10,        // 漂移事件次数
//   turnBackCount: 2,         // 时钟回拨事件次数
//   spinFallbackCount: 0,     // 自旋保护放弃等待时钟的次数；
//                             // 非零说明系统时钟异常
//   uptimeMs: 60000,          // 即使时钟回拨也钳制为 >= 0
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

## 性能

吞吐量由每毫秒序列槽位数决定，`seqBitLength` 线性放大：

| seqBitLength  | 每毫秒槽位 |              吞吐量 |
| :-----------: | ---------: | ------------------: |
|       3       |          3 |      ~3,000 IDs/sec |
|       4       |         11 |     ~11,000 IDs/sec |
| **6**（默认） |     **59** | **~58,000 IDs/sec** |
|       8       |        251 |    ~247,000 IDs/sec |
|      10       |      1,019 |  ~1,000,000 IDs/sec |
|      14       |     16,379 |  ~4,500,000 IDs/sec |

> 基于 Node.js v22 (x64) 测量；单次调用 P99 延迟 < 1µs。实际结果因环境而异——运行 `pnpm run benchmark` 探测你的机器：报告涵盖单次/批量吞吐、延迟分位数、DRIFT 与 TRADITIONAL 对比、内存占用，以及建议的测试阈值（实测峰值的 60%）。

## 注意事项

- 每个 Worker/进程必须使用**不同的 `workerId`**；唯一性保证以 `workerId` 为单位。
- 实例**非线程安全**——不要跨线程共享同一实例。
- `workerIdBitLength + seqBitLength` 不能超过 `22`。
- 序列号 `0-4` 保留用于时钟回拨处理。
- `DRIFT` 模式下，在借用窗口内重启可能重复签发已借用的时间戳——见[重启窗口](#漂移模式与重启窗口)。

## 开发

```bash
pnpm install
pnpm run build        # ESM + CJS（tsdown）
pnpm run test         # vitest
pnpm run test:perf    # 门控的吞吐量断言
pnpm run benchmark    # 环境性能探测
pnpm run typecheck
pnpm run lint
```

## License

[MIT](./LICENSE) License © 2025-PRESENT [wudi](https://github.com/WuChenDi)
