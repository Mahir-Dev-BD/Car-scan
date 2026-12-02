import { AdapterError, type AdapterErrorCode } from './types';

export interface QueuedRequestOptions<T> {
  requestId: string;
  epoch: number;
  timeoutMs: number;
  signal?: AbortSignal;
  execute: (signal: AbortSignal) => Promise<T>;
}

export interface UnconfirmedOperationInfo {
  requestId: string;
  epoch: number;
  reason: string;
}

export interface SerializedRequestQueueOptions {
  /**
   * Grace window (ms) after an in-flight request is cancelled or times out for the
   * underlying transport promise to settle and confirm the wire operation has stopped.
   * Defaults to 250ms.
   */
  abortConfirmationGraceMs?: number;
  /**
   * Called when an aborted or timed-out in-flight operation fails to settle within
   * `abortConfirmationGraceMs`.
   */
  onUnconfirmedOperation?: (info: UnconfirmedOperationInfo) => void;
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

interface InFlightWireOperation {
  token: symbol;
  requestId: string;
  epoch: number;
  callerSettled: boolean;
  wireSettled: boolean;
  wedged: boolean;
  abortController: AbortController;
  recoveryTimer: ReturnType<typeof setTimeout> | null;
  cancelCaller: (err: AdapterError) => void;
}

export class SerializedRequestQueue {
  private queue: PendingQueueEntry<unknown>[] = [];
  private activeWire: InFlightWireOperation | null = null;
  private activeEpoch = 0;
  private readonly abortConfirmationGraceMs: number;
  private readonly onUnconfirmedOperation?: (info: UnconfirmedOperationInfo) => void;

  constructor(options?: SerializedRequestQueueOptions) {
    this.abortConfirmationGraceMs = options?.abortConfirmationGraceMs ?? 250;
    this.onUnconfirmedOperation = options?.onUnconfirmedOperation;
  }

  /**
   * Advances or resets the active connection epoch.
   * Any unsettled operation from a previous (disconnected/superseded) epoch is detached so
   * it cannot block requests on the fresh connection or settle into the new epoch.
   */
  public setEpoch(epoch: number): void {
    this.activeEpoch = epoch;

    if (this.activeWire && this.activeWire.epoch !== epoch) {
      this.clearRecoveryTimer(this.activeWire);
      this.activeWire = null;
    }

    // Reject any leftover queued entries from superseded epochs
    const remaining: PendingQueueEntry<unknown>[] = [];
    for (const entry of this.queue) {
      if (entry.epoch !== epoch) {
        entry.cleanupCallerSignal?.();
        entry.reject(
          new AdapterError(
            'DISCONNECTED_DURING_REQUEST',
            `Request ${entry.requestId} rejected: connection epoch ${entry.epoch} superseded by ${epoch}.`,
            { category: 'transport', recoverable: true }
          )
        );
      } else {
        remaining.push(entry);
      }
    }
    this.queue = remaining;
  }

  public getEpoch(): number {
    return this.activeEpoch;
  }

  public getPendingCount(): number {
    return (
      this.queue.length +
      (this.activeWire && !this.activeWire.callerSettled ? 1 : 0)
    );
  }

  public hasActiveWireOperation(): boolean {
    return this.activeWire !== null && !this.activeWire.wireSettled;
  }

  public hasUnconfirmedOperation(): boolean {
    return (
      this.activeWire !== null &&
      this.activeWire.callerSettled &&
      !this.activeWire.wireSettled
    );
  }

  public isWedged(): boolean {
    return (
      this.activeWire !== null &&
      this.activeWire.wedged &&
      this.activeWire.epoch === this.activeEpoch
    );
  }

  private clearRecoveryTimer(op: InFlightWireOperation): void {
    if (op.recoveryTimer) {
      clearTimeout(op.recoveryTimer);
      op.recoveryTimer = null;
    }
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

    if (this.isWedged()) {
      return Promise.reject(
        new AdapterError(
          'TRANSPORT_ERROR',
          `Cannot queue ${options.requestId}: prior transport operation (${this.activeWire?.requestId}) failed to confirm stop; disconnect and reconnect to recover safely.`,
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
   * Immediately rejects all queued and in-flight caller promises on connection teardown,
   * advances the connection epoch, and detaches any hung wire operation from blocking
   * subsequent fresh connections.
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

    if (this.activeWire) {
      const op = this.activeWire;
      this.clearRecoveryTimer(op);
      // Detach activeWire on disconnect so a subsequent fresh connection is never blocked.
      // Any late completion of `op` is ignored via op.token and op.epoch checks.
      this.activeWire = null;
      op.cancelCaller(
        new AdapterError(code, reason, {
          category: 'transport',
          recoverable: true,
        })
      );
    }
  }

  private scheduleUnconfirmedRecovery(op: InFlightWireOperation): void {
    if (op.wireSettled || op.recoveryTimer || op.wedged) {
      return;
    }

    const triggerRecovery = () => {
      op.recoveryTimer = null;
      if (
        op.wireSettled ||
        this.activeWire?.token !== op.token ||
        op.epoch !== this.activeEpoch
      ) {
        return;
      }

      op.wedged = true;
      const reason = `Previous request ${op.requestId} did not settle after cancellation/timeout; physical wire remains unconfirmed until disconnect/reconnect.`;

      // Reject any callers queued in this same epoch so they never hang indefinitely
      const remaining: PendingQueueEntry<unknown>[] = [];
      for (const queued of this.queue) {
        if (queued.epoch === op.epoch) {
          queued.cleanupCallerSignal?.();
          queued.reject(
            new AdapterError('TRANSPORT_ERROR', reason, {
              category: 'transport',
              recoverable: true,
            })
          );
        } else {
          remaining.push(queued);
        }
      }
      this.queue = remaining;

      this.onUnconfirmedOperation?.({
        requestId: op.requestId,
        epoch: op.epoch,
        reason,
      });
    };

    op.recoveryTimer = setTimeout(
      triggerRecovery,
      Math.max(1, this.abortConfirmationGraceMs)
    );
  }

  private pump(): void {
    // Strictly prevent overlapping wire execution while any operation in this epoch is unsettled
    if (this.activeWire !== null || this.queue.length === 0) {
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

    const opToken = Symbol(next.requestId);
    const internalController = new AbortController();
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

    const op: InFlightWireOperation = {
      token: opToken,
      requestId: next.requestId,
      epoch: next.epoch,
      callerSettled: false,
      wireSettled: false,
      wedged: false,
      abortController: internalController,
      recoveryTimer: null,
      cancelCaller: (err: AdapterError) => {
        internalController.abort();
        settleReject(err, false);
      },
    };

    const cleanupListeners = () => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      next.callerSignal?.removeEventListener('abort', onCallerAbort);
    };

    const settleReject = (err: AdapterError, startRecoveryCheck: boolean) => {
      if (op.callerSettled) return;
      op.callerSettled = true;
      cleanupListeners();
      next.reject(err);
      if (startRecoveryCheck && !op.wireSettled && this.activeWire?.token === opToken) {
        this.scheduleUnconfirmedRecovery(op);
      }
    };

    const settleResolve = (value: unknown) => {
      if (op.callerSettled) return;
      op.callerSettled = true;
      cleanupListeners();
      next.resolve(value);
    };

    const onCallerAbort = () => {
      internalController.abort();
      settleReject(
        new AdapterError('CANCELLED', `Request ${next.requestId} cancelled while in flight.`, {
          category: 'transport',
          recoverable: true,
        }),
        true
      );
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
          ),
          true
        );
      }, next.timeoutMs);
    }

    this.activeWire = op;

    next
      .execute(internalController.signal)
      .then((result) => {
        if (next.epoch !== this.activeEpoch || op.callerSettled) {
          settleReject(
            new AdapterError(
              'DISCONNECTED_DURING_REQUEST',
              `Request ${next.requestId} completed after connection epoch changed or cancellation.`,
              { category: 'transport', recoverable: true }
            ),
            false
          );
          return;
        }
        settleResolve(result);
      })
      .catch((err) => {
        if (op.callerSettled) {
          return;
        }
        const adapterErr =
          err instanceof AdapterError
            ? err
            : new AdapterError(
                'TRANSPORT_ERROR',
                err instanceof Error ? err.message : String(err),
                { category: 'transport', recoverable: true }
              );
        settleReject(adapterErr, false);
      })
      .finally(() => {
        op.wireSettled = true;
        this.clearRecoveryTimer(op);
        if (this.activeWire?.token === opToken) {
          this.activeWire = null;
          this.pump();
        }
      });
  }
}
