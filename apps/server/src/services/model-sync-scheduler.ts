import type { RepositoriesBundle } from '../db/index.js';
import type { LocalKeyVault } from '../security/index.js';
import {
  syncAllProvidersFunctionalModels,
  type SyncAllFunctionalResult,
} from './model-sync.js';

export interface ModelSyncSchedulerOptions {
  checkIntervalMs?: number;
  initialLastRunAtMs?: number;
  logger?: {
    info?: (msg: unknown, ...args: unknown[]) => void;
    warn?: (msg: unknown, ...args: unknown[]) => void;
    error?: (msg: unknown, ...args: unknown[]) => void;
  };
}

export interface ModelSyncSchedulerHandle {
  stop: () => void;
  triggerIfDue: (nowMs?: number) => Promise<SyncAllFunctionalResult | null>;
}

/**
 * Starts a lightweight periodic background health-check scheduler controlled by
 * `appSettings.healthCheckIntervalMinutes` (`0` = disabled) and
 * `appSettings.pruneDeadModelsOnTest`.
 */
export function startModelSyncScheduler(
  deps: { repos: RepositoriesBundle; vault: LocalKeyVault },
  options: ModelSyncSchedulerOptions = {},
): ModelSyncSchedulerHandle {
  const checkIntervalMs = options.checkIntervalMs ?? 30_000;
  let lastRunAtMs = options.initialLastRunAtMs ?? Date.now();
  let stopped = false;
  let running = false;
  let activeController: AbortController | null = null;

  const triggerIfDue = async (nowMs = Date.now()): Promise<SyncAllFunctionalResult | null> => {
    if (stopped || running) {
      return null;
    }

    let intervalMinutes = 0;
    try {
      intervalMinutes = deps.repos.appSettings.get().healthCheckIntervalMinutes;
    } catch {
      return null;
    }

    if (intervalMinutes <= 0) {
      return null;
    }

    const intervalMs = intervalMinutes * 60_000;
    if (nowMs - lastRunAtMs < intervalMs) {
      return null;
    }

    running = true;
    activeController = new AbortController();
    try {
      const result = await syncAllProvidersFunctionalModels(deps, {
        signal: activeController.signal,
      });
      lastRunAtMs = nowMs;
      options.logger?.info?.(
        { ...result },
        'Periodic functional model health sync completed',
      );
      return result;
    } catch (err) {
      if (!stopped) {
        options.logger?.warn?.(
          { err },
          'Periodic functional model health sync encountered an error',
        );
      }
      return null;
    } finally {
      activeController = null;
      running = false;
    }
  };

  const timer = setInterval(() => {
    void triggerIfDue();
  }, checkIntervalMs);
  timer.unref();

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      if (activeController && !activeController.signal.aborted) {
        activeController.abort(new Error('Model sync scheduler stopped'));
      }
    },
    triggerIfDue,
  };
}
