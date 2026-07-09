import { describe, expect, it } from 'vitest'
import { GenidOptimized } from '../src'

// Throughput benchmarks flake on slow CI machines, so they are gated behind
// RUN_PERF_TESTS and skipped in the default `pnpm test` run.
// Run them on demand with `pnpm test:perf`.
describe.runIf(process.env.RUN_PERF_TESTS === '1')(
  'performance benchmarks',
  () => {
    it('generates IDs at more than 50,000 per second', () => {
      const genid = new GenidOptimized({ workerId: 1 })

      const startTime = Date.now()
      const count = 100000
      genid.nextBatch(count)
      const endTime = Date.now()

      const duration = endTime - startTime
      const idsPerSecond = (count / duration) * 1000

      expect(idsPerSecond).toBeGreaterThan(50000)
    })
  },
)
