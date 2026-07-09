import type { GenidConfig, GenidOptions } from './types'
import { GenidMethod } from './types'

/**
 * Resolves an integer option: returns the default when the value is
 * null/undefined, throws when the value is provided but is not an
 * integer within [min, max].
 */
function resolveIntOption(
  name: string,
  value: number | undefined,
  defaultValue: number,
  min: number,
  max?: number,
): number {
  if (value == null) {
    return defaultValue
  }
  if (!Number.isInteger(value) || value < min || (max != null && value > max)) {
    throw new Error(
      max != null
        ? `[GenidOptimized] ${name} must be an integer between ${min} and ${max}`
        : `[GenidOptimized] ${name} must be an integer greater than or equal to ${min}`,
    )
  }
  return value
}

/**
 * Merges user options with defaults and returns a complete internal config.
 * Defaults apply only to omitted (null/undefined) fields; a provided but
 * invalid value throws an Error.
 */
export function initConfig(options: GenidOptions): GenidConfig {
  if (!Number.isInteger(options.workerId)) {
    throw new Error('[GenidOptimized] workerId must be an integer')
  }

  const seqBitLength = resolveIntOption(
    'seqBitLength',
    options.seqBitLength,
    6,
    3,
    21,
  )

  return {
    workerId: options.workerId,
    method:
      options.method === GenidMethod.TRADITIONAL
        ? GenidMethod.TRADITIONAL
        : GenidMethod.DRIFT,
    baseTime: resolveIntOption(
      'baseTime',
      options.baseTime,
      new Date('2020-01-01').valueOf(),
      1,
    ),
    workerIdBitLength: resolveIntOption(
      'workerIdBitLength',
      options.workerIdBitLength,
      6,
      1,
      15,
    ),
    seqBitLength,
    maxSeqNumber: resolveIntOption(
      'maxSeqNumber',
      options.maxSeqNumber,
      (1 << seqBitLength) - 1,
      1,
    ),
    // Values 0-4 are reserved for clock rollback; default starts at 5.
    minSeqNumber: resolveIntOption('minSeqNumber', options.minSeqNumber, 5, 5),
    topOverCostCount: resolveIntOption(
      'topOverCostCount',
      options.topOverCostCount,
      2000,
      1,
    ),
  }
}

/** Validates cross-field constraints and throws an Error if any is violated. */
export function validateConfig(config: GenidConfig): void {
  const {
    workerId,
    baseTime,
    workerIdBitLength,
    seqBitLength,
    minSeqNumber,
    maxSeqNumber,
  } = config

  if (baseTime > Date.now()) {
    throw new Error('[GenidOptimized] baseTime must not be in the future')
  }

  if (workerIdBitLength + seqBitLength > 22) {
    throw new Error(
      '[GenidOptimized] workerIdBitLength + seqBitLength must not exceed 22',
    )
  }

  const maxWorkerId = (1 << workerIdBitLength) - 1
  if (workerId < 0 || workerId > maxWorkerId) {
    throw new Error(
      `[GenidOptimized] workerId must be between 0 and ${maxWorkerId}`,
    )
  }

  const seqNumberUpperBound = (1 << seqBitLength) - 1
  if (maxSeqNumber > seqNumberUpperBound) {
    throw new Error(
      `[GenidOptimized] maxSeqNumber must not exceed ${seqNumberUpperBound} (2^seqBitLength - 1)`,
    )
  }

  if (maxSeqNumber < minSeqNumber) {
    throw new Error(
      '[GenidOptimized] maxSeqNumber must be greater than or equal to minSeqNumber',
    )
  }
}
