import {
  AdapterError,
  type AdapterConnectionState,
  type AdapterLifecycleState,
} from './types';

export const VALID_LIFECYCLE_TRANSITIONS: Record<
  AdapterLifecycleState,
  readonly AdapterLifecycleState[]
> = {
  disconnected: ['connecting'],
  connecting: ['connected', 'error', 'disconnecting', 'disconnected'],
  connected: ['initializing', 'error', 'disconnecting', 'disconnected'],
  initializing: ['ready', 'error', 'disconnecting', 'disconnected'],
  ready: ['disconnecting', 'error', 'disconnected'],
  disconnecting: ['disconnected', 'error'],
  error: ['connecting', 'disconnecting', 'disconnected'],
};

export function isValidLifecycleTransition(
  from: AdapterLifecycleState,
  to: AdapterLifecycleState
): boolean {
  return VALID_LIFECYCLE_TRANSITIONS[from].includes(to);
}

export function mapLifecycleToLegacyConnectionState(
  state: AdapterLifecycleState
): AdapterConnectionState {
  switch (state) {
    case 'disconnected':
    case 'disconnecting':
      return 'disconnected';
    case 'connecting':
      return 'connecting';
    case 'connected':
    case 'initializing':
    case 'ready':
      return 'connected';
    case 'error':
      return 'error';
  }
}

export interface LifecycleChangeRecord {
  state: AdapterLifecycleState;
  previousState: AdapterLifecycleState;
  connectionEpoch: number;
  error: AdapterError | null;
}

export class AdapterLifecycleMachine {
  private state: AdapterLifecycleState = 'disconnected';
  private connectionEpoch = 0;
  private lastError: AdapterError | null = null;
  private listeners = new Set<(record: LifecycleChangeRecord) => void>();

  public getState(): AdapterLifecycleState {
    return this.state;
  }

  public getConnectionEpoch(): number {
    return this.connectionEpoch;
  }

  public getLastError(): AdapterError | null {
    return this.lastError;
  }

  public isReady(): boolean {
    return this.state === 'ready';
  }

  public onChange(listener: (record: LifecycleChangeRecord) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Starts a new connection attempt and increments the connection epoch.
   * Rejects duplicate connection attempts while connecting, initializing, ready, or disconnecting.
   */
  public beginConnect(): number {
    if (this.state !== 'disconnected' && this.state !== 'error') {
      throw new AdapterError(
        'INVALID_TRANSITION',
        `Cannot begin connection while adapter is in '${this.state}' state.`,
        { category: 'lifecycle', recoverable: true }
      );
    }
    const previousState = this.state;
    this.connectionEpoch += 1;
    this.state = 'connecting';
    this.lastError = null;
    this.emit({
      state: this.state,
      previousState,
      connectionEpoch: this.connectionEpoch,
      error: null,
    });
    return this.connectionEpoch;
  }

  /**
   * Transitions to `nextState` only if the transition is valid AND `expectedEpoch`
   * matches the active `connectionEpoch`. Returns `false` if a stale epoch attempted a write.
   */
  public transition(
    nextState: AdapterLifecycleState,
    expectedEpoch: number,
    error: AdapterError | null = null
  ): boolean {
    if (expectedEpoch !== this.connectionEpoch) {
      return false;
    }

    if (!isValidLifecycleTransition(this.state, nextState)) {
      throw new AdapterError(
        'INVALID_TRANSITION',
        `Invalid adapter lifecycle transition: '${this.state}' -> '${nextState}'.`,
        { category: 'lifecycle', recoverable: false }
      );
    }

    const previousState = this.state;
    this.state = nextState;
    this.lastError = nextState === 'error' ? error : null;
    this.emit({
      state: nextState,
      previousState,
      connectionEpoch: this.connectionEpoch,
      error: this.lastError,
    });
    return true;
  }

  /**
   * Bumps epoch so any in-flight connect/init promises from an older attempt cannot overwrite state.
   */
  public invalidateEpoch(): number {
    this.connectionEpoch += 1;
    return this.connectionEpoch;
  }

  private emit(record: LifecycleChangeRecord): void {
    for (const listener of this.listeners) {
      listener(record);
    }
  }
}
