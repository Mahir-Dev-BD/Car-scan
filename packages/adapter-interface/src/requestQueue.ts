import { AdapterError, type AdapterErrorCode } from './types';

export interface QueuedRequestOptions<T> {
  requestId: string;
  epoch: number;
  timeoutMs: number;
  signal?: AbortSignal;
  execute: (signal: AbortSignal) => Promise<T>;
}

interface PendingQueueEntry<T> {
  requestId: string;
  epoch: number;
  timeoutMs: number;
  callerSignal?: AbortSignal;
  execute: (signal: AbortSignal) => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: AdapterError) => void;
  cleanupCallerSignal?: () => void;
}

interface ActiveExecution {
  requestId: string;
  epoch: number;
  abortController: AbortController;
  cancelWith: (err: AdapterError) => void;
}

export class SerializedRequestQueue {
  private queue: PendingQueueEntry<unknown>[] = [];
  private active: ActiveExecution | null = null;
  private activeEpoch = 0;

  public setEpoch(epoch: number): void {
    this.activeEpoch = epoch;
  }

  public getEpoch(): number {
    return this.activeEpoch;
  }

  public getPendingCount(): number {
    return this.queue.length + (this.active ? 1 : 0);
  }

  public enqueue<T>(options: QueuedRequestOptions<T>): Promise<T> {
    if (options.signal?.aborted) {
      return Promise.reject(
        new AdapterError('CANCELLED', `Request ${options.requestId} was cancelled before queuing.`, {
          category: 'transport',
          recoverable: true,
        })
      );
    }

    if (options.epoch !== this.activeEpoch) {
      return Promise.reject(
        new AdapterError(
          'DISCONNECTED_DURING_REQUEST',
          `Request ${options.requestId} rejected: connection epoch ${options.epoch} is no longer active.`,
          { category: 'transport', recoverable: true }
        )
      );
    }

    return new Promise<T>((resolve, reject) => {
      const entry: PendingQueueEntry<T> = {
        requestId: options.requestId,
        epoch: options.epoch,
        timeoutMs: options.timeoutMs,
        callerSignal: options.signal,
        execute: options.execute,
        resolve,
        reject,
      };

      if (options.signal) {
        const onCallerAbort = () => {
          const queuedIndex = this.queue.indexOf(entry as PendingQueueEntry<unknown>);
          if (queuedIndex !== -1) {
            this.queue.splice(queuedIndex, 1);
            entry.cleanupCallerSignal?.();
            reject(
              new AdapterError(
                'CANCELLED',
                `Queued request ${options.requestId} cancelled by caller.`,
                { category: 'transport', recoverable: true }
              )
            );
          }
        };
        options.signal.addEventListener('abort', onCallerAbort, { once: true });
        entry.cleanupCallerSignal = () => {
          options.signal?.removeEventListener('abort', onCallerAbort);
        };
      }

      this.queue.push(entry as PendingQueueEntry<unknown>);
      this.pump();
    });
  }

  /**
   * Immediately rejects all queued and in-flight requests for `epoch` (or all epochs if omitted)
   * and advances the epoch to prevent stale completions.
   */
  public abortAll(
    code: AdapterErrorCode = 'DISCONNECTED_DURING_REQUEST',
    reason = 'Adapter disconnected while diagnostic request was pending.'
  ): void {
    this.activeEpoch += 1;

    const queuedToReject = this.queue.splice(0, this.queue.length);
    for (const entry of queuedToReject) {
      entry.cleanupCallerSignal?.();
      entry.reject(
        new AdapterError(code, reason, {
          category: 'transport',
          recoverable: true,
        })
      );
    }

    if (this.active) {
      this.active.cancelWith(
        new AdapterError(code, reason, {
          category: 'transport',
          recoverable: true,
        })
      );
    }
  }

  private pump(): void {
    if (this.active !== null || this.queue.length === 0) {
      return;
    }

    const next = this.queue.shift()!;
    next.cleanupCallerSignal?.();

    if (next.epoch !== this.activeEpoch) {
      next.reject(
        new AdapterError(
          'DISCONNECTED_DURING_REQUEST',
          `Stale request ${next.requestId} discarded after reconnection.`,
          { category: 'transport', recoverable: true }
        )
      );
      this.pump();
      return;
    }

    if (next.callerSignal?.aborted) {
      next.reject(
        new AdapterError('CANCELLED', `Request ${next.requestId} cancelled before dispatch.`, {
          category: 'transport',
          recoverable: true,
        })
      );
      this.pump();
      return;
    }

    const internalController = new AbortController();
    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

    const settleReject = (err: AdapterError) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      next.reject(err);
    };

    const settleResolve = (value: unknown) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      next.resolve(value);
    };

    const onCallerAbort = () => {
      internalController.abort();
      settleReject(
        new AdapterError('CANCELLED', `Request ${next.requestId} cancelled while in flight.`, {
          category: 'transport',
          recoverable: true,
        })
      );
    };

    const cleanupListeners = () => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      next.callerSignal?.removeEventListener('abort', onCallerAbort);
    };

    if (next.callerSignal) {
      next.callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    if (next.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        internalController.abort();
        settleReject(
          new AdapterError(
            'TIMEOUT',
            `Request ${next.requestId} timed out after ${next.timeoutMs}ms.`,
            { category: 'transport', recoverable: true }
          )
        );
      }, next.timeoutMs);
    }

    this.active = {
      requestId: next.requestId,
      epoch: next.epoch,
      abortController: internalController,
      cancelWith: (err: AdapterError) => {
        internalController.abort();
        settleReject(err);
      },
    };

    next
      .execute(internalController.signal)
      .then((result) => {
        if (next.epoch !== this.activeEpoch) {
          settleReject(
            new AdapterError(
              'DISCONNECTED_DURING_REQUEST',
              `Request ${next.requestId} completed after connection epoch changed.`,
              { category: 'transport', recoverable: true }
            )
          );
          return;
        }
        settleResolve(result);
      })
      .catch((err) => {
        const adapterErr =
          err instanceof AdapterError
            ? err
            : new AdapterError(
                'TRANSPORT_ERROR',
                err instanceof Error ? err.message : String(err),
                { category: 'transport', recoverable: true }
              );
        settleReject(adapterErr);
      })
      .finally(() => {
        if (this.active?.requestId === next.requestId) {
          this.active = null;
        }
        this.pump();
      });
  }
}
