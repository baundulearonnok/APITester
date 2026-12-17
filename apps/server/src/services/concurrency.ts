export interface ConcurrencyOptions {
  /** Maximum number of concurrent tasks (clamped to >= 1). */
  limit: number;
  /** Optional abort signal to cancel pending and in-flight work. */
  signal?: AbortSignal;
  /** Optional progress callback invoked after each task finishes. */
  onProgress?: (completed: number, total: number, index: number) => void;
}

function toAbortError(reason?: unknown): Error {
  if (reason instanceof Error) {
    return reason;
  }
  const err = new Error(typeof reason === 'string' && reason ? reason : 'Operation aborted');
  err.name = 'AbortError';
  return err;
}

function normalizeOptions(options: ConcurrencyOptions | number): ConcurrencyOptions {
  if (typeof options === 'number') {
    return { limit: options };
  }
  return options;
}

/**
 * Runs an async worker across `items` with a bounded concurrency limit and
 * AbortSignal support. Rejects fast on the first worker error or abort.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  worker: (item: T, index: number, signal: AbortSignal) => Promise<R>,
  options: ConcurrencyOptions | number,
): Promise<R[]> {
  const opts = normalizeOptions(options);
  if (opts.signal?.aborted) {
    throw toAbortError(opts.signal.reason);
  }
  if (items.length === 0) {
    return [];
  }

  const concurrency = Math.max(1, Math.min(items.length, Math.floor(opts.limit || 1)));
  const results = new Array<R>(items.length);
  const internalController = new AbortController();

  const onExternalAbort = (): void => {
    internalController.abort(toAbortError(opts.signal?.reason));
  };

  if (opts.signal) {
    opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let nextIndex = 0;
  let completed = 0;
  let firstError: unknown = null;

  const abortPromise = new Promise<never>((_resolve, reject) => {
    if (internalController.signal.aborted) {
      reject(toAbortError(internalController.signal.reason));
      return;
    }
    internalController.signal.addEventListener(
      'abort',
      () => {
        reject(toAbortError(internalController.signal.reason));
      },
      { once: true },
    );
  });

  const runWorker = async (): Promise<void> => {
    while (true) {
      if (internalController.signal.aborted || firstError !== null) {
        return;
      }
      const index = nextIndex;
      if (index >= items.length) {
        return;
      }
      nextIndex += 1;

      try {
        const item = items[index] as T;
        const value = await worker(item, index, internalController.signal);
        results[index] = value;
        completed += 1;
        opts.onProgress?.(completed, items.length, index);
      } catch (err) {
        if (firstError === null) {
          firstError = err;
          internalController.abort(err);
        }
        return;
      }
    }
  };

  try {
    const runners = Array.from({ length: concurrency }, () => runWorker());
    await Promise.race([Promise.all(runners), abortPromise]);
    if (firstError !== null) {
      throw firstError;
    }
    if (internalController.signal.aborted) {
      throw toAbortError(internalController.signal.reason);
    }
    return results;
  } finally {
    if (opts.signal) {
      opts.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Runs an async worker across `items` with bounded concurrency, capturing
 * per-item fulfillment or rejection without failing the whole batch on one error.
 * Still aborts launching remaining items when `signal` is aborted.
 */
export async function runWithConcurrencySettled<T, R>(
  items: readonly T[],
  worker: (item: T, index: number, signal: AbortSignal) => Promise<R>,
  options: ConcurrencyOptions | number,
): Promise<PromiseSettledResult<R>[]> {
  const opts = normalizeOptions(options);
  if (opts.signal?.aborted) {
    throw toAbortError(opts.signal.reason);
  }
  if (items.length === 0) {
    return [];
  }

  const concurrency = Math.max(1, Math.min(items.length, Math.floor(opts.limit || 1)));
  const results = new Array<PromiseSettledResult<R>>(items.length);
  const internalController = new AbortController();

  const onExternalAbort = (): void => {
    internalController.abort(toAbortError(opts.signal?.reason));
  };

  if (opts.signal) {
    opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let nextIndex = 0;
  let completed = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      if (internalController.signal.aborted) {
        return;
      }
      const index = nextIndex;
      if (index >= items.length) {
        return;
      }
      nextIndex += 1;

      try {
        const item = items[index] as T;
        const value = await worker(item, index, internalController.signal);
        results[index] = { status: 'fulfilled', value };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      } finally {
        completed += 1;
        opts.onProgress?.(completed, items.length, index);
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
    if (internalController.signal.aborted) {
      const abortErr = toAbortError(internalController.signal.reason);
      for (let i = 0; i < results.length; i += 1) {
        if (!results[i]) {
          results[i] = { status: 'rejected', reason: abortErr };
        }
      }
    }
    return results;
  } finally {
    if (opts.signal) {
      opts.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
