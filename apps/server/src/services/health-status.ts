import type {
  ModelHealthStatus,
  ModelRecord,
  ModelTestResult,
  ModelWithHealth,
} from '@apitester/shared';

export interface ModelSummaryStats {
  total: number;
  enabled: number;
  favorites: number;
  available: number;
  slow: number;
  unavailable: number;
  authError: number;
  rateLimited: number;
  timeout: number;
  unknown: number;
  byStatus: Record<ModelHealthStatus, number>;
  avgLatencyMs: number | null;
}

/**
 * Classifies a model's operational health status from its latest real test result
 * and the configured `slowThresholdMs` latency threshold.
 */
export function classifyModelHealth(
  latestTest: ModelTestResult | null | undefined,
  slowThresholdMs = 2500,
): ModelHealthStatus {
  if (!latestTest) {
    return 'unknown';
  }

  if (latestTest.success) {
    const measuredLatency = latestTest.totalLatencyMs ?? latestTest.ttftMs ?? null;
    if (measuredLatency !== null && Number.isFinite(measuredLatency) && measuredLatency > slowThresholdMs) {
      return 'slow';
    }
    return 'available';
  }

  const category = latestTest.error?.category;
  const statusCode = latestTest.statusCode ?? latestTest.error?.statusCode ?? null;

  if (category === 'auth' || statusCode === 401 || statusCode === 403) {
    return 'auth_error';
  }
  if (category === 'rate_limit' || category === 'quota' || statusCode === 429) {
    return 'rate_limited';
  }
  if (category === 'timeout' || statusCode === 408 || statusCode === 504) {
    return 'timeout';
  }
  return 'unavailable';
}

export interface LatestTestIndex {
  byModelId: Map<string, ModelTestResult>;
  byProviderAndKey: Map<string, ModelTestResult>;
}

/**
 * Indexes the most recent test result per model ID and per (providerId, modelKey).
 */
export function buildLatestTestIndex(tests: readonly ModelTestResult[]): LatestTestIndex {
  const byModelId = new Map<string, ModelTestResult>();
  const byProviderAndKey = new Map<string, ModelTestResult>();

  for (const test of tests) {
    if (test.modelId) {
      const existing = byModelId.get(test.modelId);
      if (!existing || test.createdAt > existing.createdAt) {
        byModelId.set(test.modelId, test);
      }
    }
    if (test.providerId && test.modelKey) {
      const composite = `${test.providerId}:${test.modelKey}`;
      const existing = byProviderAndKey.get(composite);
      if (!existing || test.createdAt > existing.createdAt) {
        byProviderAndKey.set(composite, test);
      }
    }
  }

  return { byModelId, byProviderAndKey };
}

/**
 * Attaches `latestTest` and computed `healthStatus` to each `ModelRecord`.
 */
export function enrichModelsWithHealth(
  models: readonly ModelRecord[],
  tests: readonly ModelTestResult[],
  slowThresholdMs = 2500,
): ModelWithHealth[] {
  const index = buildLatestTestIndex(tests);
  return models.map((model) => {
    const latestTest =
      index.byModelId.get(model.id) ??
      index.byProviderAndKey.get(`${model.providerId}:${model.modelKey}`) ??
      null;
    const healthStatus = classifyModelHealth(latestTest, slowThresholdMs);
    return {
      ...model,
      latestTest,
      healthStatus,
    };
  });
}

/**
 * Computes accurate aggregate counts and average latency across models.
 */
export function computeModelSummary(models: readonly ModelWithHealth[]): ModelSummaryStats {
  const byStatus: Record<ModelHealthStatus, number> = {
    available: 0,
    slow: 0,
    unavailable: 0,
    auth_error: 0,
    rate_limited: 0,
    timeout: 0,
    unknown: 0,
  };

  let enabled = 0;
  let favorites = 0;
  let latencySum = 0;
  let latencyCount = 0;

  for (const model of models) {
    if (model.enabled) enabled += 1;
    if (model.isFavorite) favorites += 1;
    byStatus[model.healthStatus] += 1;

    const latency = model.latestTest?.totalLatencyMs ?? null;
    if (latency !== null && Number.isFinite(latency) && latency >= 0) {
      latencySum += latency;
      latencyCount += 1;
    }
  }

  return {
    total: models.length,
    enabled,
    favorites,
    available: byStatus.available,
    slow: byStatus.slow,
    unavailable: byStatus.unavailable,
    authError: byStatus.auth_error,
    rateLimited: byStatus.rate_limited,
    timeout: byStatus.timeout,
    unknown: byStatus.unknown,
    byStatus,
    avgLatencyMs: latencyCount > 0 ? Math.round((latencySum / latencyCount) * 100) / 100 : null,
  };
}
