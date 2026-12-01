import {
  AdapterLifecycleMachine,
  mapLifecycleToLegacyConnectionState,
} from './lifecycle';
import { validateSafeDiagnosticRequest } from './commandAllowlist';
import {
  createUnknownProtocolIdentification,
  type ProtocolIdentificationResult,
} from './protocol';
import { SerializedRequestQueue } from './requestQueue';
import type {
  AdapterEvent,
  DiagnosticTransport,
  TransportCapabilities,
  TransportConnectionMetadata,
  TransportEventListener,
  TransportResponse,
} from './transport';
import {
  AdapterError,
  type AdapterConnectOptions,
  type AdapterConnectionState,
  type AdapterInfo,
  type AdapterLifecycleListener,
  type AdapterLifecycleState,
  type AdapterStatusListener,
  type DiagnosticAdapter,
  type DiagnosticRequest,
  type DiagnosticResponse,
} from './types';

export interface TransportBackedAdapterOptions {
  transport: DiagnosticTransport;
  defaultRequestTimeoutMs?: number;
}

export class TransportBackedAdapter implements DiagnosticAdapter {
  protected readonly transport: DiagnosticTransport;
  private readonly lifecycle = new AdapterLifecycleMachine();
  private readonly queue = new SerializedRequestQueue();
  private readonly defaultRequestTimeoutMs: number;

  private protocolIdentification: ProtocolIdentificationResult;
  private statusListeners = new Set<AdapterStatusListener>();
  private lifecycleListeners = new Set<AdapterLifecycleListener>();
  private eventListeners = new Set<TransportEventListener>();
  private lastLegacyStatus: AdapterConnectionState = 'disconnected';
  private activeTransportEpoch: number | null = null;
  private requestCounter = 0;

  constructor(options: TransportBackedAdapterOptions) {
    this.transport = options.transport;
    this.defaultRequestTimeoutMs = options.defaultRequestTimeoutMs ?? 2000;
    this.protocolIdentification = createUnknownProtocolIdentification(
      this.transport.getCapabilities().supportedProtocols
    );

    this.lifecycle.onChange((record) => {
      const event: AdapterEvent = {
        type: 'lifecycle_changed',
        state: record.state,
        previousState: record.previousState,
        connectionEpoch: record.connectionEpoch,
        timestamp: new Date().toISOString(),
        error: record.error,
      };
      this.emitAdapterEvent(event);

      for (const listener of this.lifecycleListeners) {
        listener(record.state, record.error);
      }

      const nextLegacy = mapLifecycleToLegacyConnectionState(record.state);
      if (nextLegacy !== this.lastLegacyStatus || (record.state === 'error' && record.error)) {
        this.lastLegacyStatus = nextLegacy;
        for (const listener of this.statusListeners) {
          listener(nextLegacy, record.error);
        }
      }
    });

    this.transport.onEvent((event) => {
      this.emitAdapterEvent(event);

      if (event.type === 'unexpected_disconnect') {
        if (
          this.activeTransportEpoch !== null &&
          event.connectionEpoch === this.activeTransportEpoch
        ) {
          this.activeTransportEpoch = null;
          const currentEpoch = this.lifecycle.getConnectionEpoch();
          this.queue.abortAll('DISCONNECTED_DURING_REQUEST', event.reason);
          const state = this.lifecycle.getState();
          if (state !== 'disconnected' && state !== 'error') {
            const err = new AdapterError('DISCONNECTED_DURING_REQUEST', event.reason, {
              category: 'transport',
              recoverable: true,
            });
            this.protocolIdentification = createUnknownProtocolIdentification(
              this.transport.getCapabilities().supportedProtocols,
              event.reason
            );
            this.lifecycle.transition('error', currentEpoch, err);
          }
        }
      }
    });
  }

  public getTransport(): DiagnosticTransport {
    return this.transport;
  }

  public getTransportCapabilities(): TransportCapabilities {
    return this.transport.getCapabilities();
  }

  public getTransportMetadata(): TransportConnectionMetadata {
    return this.transport.getMetadata();
  }

  public getProtocolIdentification(): ProtocolIdentificationResult {
    return {
      ...this.protocolIdentification,
      adapterReportedCapabilities: [
        ...this.protocolIdentification.adapterReportedCapabilities,
      ],
    };
  }

  public getLifecycleState(): AdapterLifecycleState {
    return this.lifecycle.getState();
  }

  public getConnectionEpoch(): number {
    return this.lifecycle.getConnectionEpoch();
  }

  public getStatus(): AdapterConnectionState {
    return mapLifecycleToLegacyConnectionState(this.lifecycle.getState());
  }

  public getInfo(): AdapterInfo {
    const meta = this.transport.getMetadata();
    return {
      id: meta.transportId,
      name: meta.adapterName,
      adapterKind: meta.adapterKind,
      transport: meta.transportType,
      protocol: this.protocolIdentification.label,
      firmwareVersion: meta.firmwareVersion,
      isSimulated: meta.isSimulated,
    };
  }

  public onStatusChange(listener: AdapterStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  public onLifecycleChange(listener: AdapterLifecycleListener): () => void {
    this.lifecycleListeners.add(listener);
    return () => {
      this.lifecycleListeners.delete(listener);
    };
  }

  public onAdapterEvent(listener: TransportEventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  private emitAdapterEvent(event: AdapterEvent): void {
    for (const listener of this.eventListeners) {
      listener(event);
    }
  }

  public async connect(options?: AdapterConnectOptions): Promise<void> {
    const epoch = this.lifecycle.beginConnect();
    this.queue.setEpoch(epoch);
    this.protocolIdentification = createUnknownProtocolIdentification(
      this.transport.getCapabilities().supportedProtocols
    );

    this.activeTransportEpoch = null;
    try {
      const metadata = await this.transport.connect(options);
      if (epoch === this.lifecycle.getConnectionEpoch()) {
        this.activeTransportEpoch = metadata.connectionEpoch;
      }
    } catch (err) {
      this.activeTransportEpoch = null;
      const adapterErr =
        err instanceof AdapterError
          ? err
          : new AdapterError(
              'CONNECTION_FAILED',
              err instanceof Error ? err.message : 'Transport connection failed.',
              { category: 'transport', recoverable: true }
            );
      this.lifecycle.transition('error', epoch, adapterErr);
      throw adapterErr;
    }

    if (!this.lifecycle.transition('connected', epoch)) {
      return;
    }

    if (!this.lifecycle.transition('initializing', epoch)) {
      return;
    }

    try {
      const identified = await this.transport.identifyProtocol({
        timeoutMs: options?.timeoutMs,
      });

      if (epoch !== this.lifecycle.getConnectionEpoch()) {
        return;
      }

      this.protocolIdentification = identified;
      this.emitAdapterEvent({
        type: 'protocol_identified',
        identification: identified,
        connectionEpoch: epoch,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      const initErr =
        err instanceof AdapterError
          ? err
          : new AdapterError(
              'INITIALIZATION_FAILED',
              err instanceof Error
                ? err.message
                : 'Adapter initialization failed during protocol identification.',
              { category: 'protocol', recoverable: true }
            );
      this.protocolIdentification = createUnknownProtocolIdentification(
        this.transport.getCapabilities().supportedProtocols,
        initErr.message
      );
      if (epoch === this.lifecycle.getConnectionEpoch()) {
        this.activeTransportEpoch = null;
        await this.transport.disconnect('Initialization failed').catch(() => {});
        this.lifecycle.transition('error', epoch, initErr);
      }
      throw initErr;
    }

    this.lifecycle.transition('ready', epoch);
  }

  public async disconnect(reason = 'Client requested disconnect'): Promise<void> {
    const state = this.lifecycle.getState();

    if (state === 'disconnected') {
      return;
    }

    this.activeTransportEpoch = null;
    const disconnectEpoch = this.lifecycle.invalidateEpoch();
    this.queue.abortAll('DISCONNECTED_DURING_REQUEST', reason);
    this.queue.setEpoch(disconnectEpoch);
    this.protocolIdentification = createUnknownProtocolIdentification(
      this.transport.getCapabilities().supportedProtocols
    );

    if (state !== 'disconnecting') {
      this.lifecycle.transition('disconnecting', disconnectEpoch);
    }

    try {
      await this.transport.disconnect(reason);
    } catch (err) {
      const adapterErr =
        err instanceof AdapterError
          ? err
          : new AdapterError(
              'TRANSPORT_ERROR',
              err instanceof Error ? err.message : 'Error during transport disconnect.',
              { category: 'transport', recoverable: true }
            );
      this.lifecycle.transition('error', disconnectEpoch, adapterErr);
      throw adapterErr;
    }

    this.lifecycle.transition('disconnected', disconnectEpoch);
  }

  /**
   * Executes a validated diagnostic request through the serialized queue and underlying transport,
   * returning the full TransportResponse envelope.
   */
  public async sendTransportRequest(
    request: DiagnosticRequest
  ): Promise<TransportResponse> {
    const state = this.lifecycle.getState();
    if (state !== 'ready') {
      throw new AdapterError(
        state === 'disconnected' ? 'NOT_CONNECTED' : 'NOT_READY',
        `Cannot send OBD-II request while adapter lifecycle is '${state}' (must be 'ready').`,
        { category: 'lifecycle', recoverable: true }
      );
    }

    const meta = this.transport.getMetadata();
    const validated = validateSafeDiagnosticRequest(request, {
      adapterKind: meta.adapterKind,
      isSimulated: meta.isSimulated,
    });

    const epoch = this.lifecycle.getConnectionEpoch();
    const requestId = `req-${epoch}-${++this.requestCounter}`;
    const timeoutMs = validated.timeoutMs ?? this.defaultRequestTimeoutMs;
    const caps = this.transport.getCapabilities();

    const execute = async (queueSignal: AbortSignal): Promise<TransportResponse> => {
      if (epoch !== this.lifecycle.getConnectionEpoch() || !this.lifecycle.isReady()) {
        throw new AdapterError(
          'DISCONNECTED_DURING_REQUEST',
          'Adapter is no longer ready in the active connection epoch.',
          { category: 'transport', recoverable: true }
        );
      }

      const response = await this.transport.send({
        requestId,
        mode: validated.mode,
        pid: validated.pid,
        frameNumber: validated.frameNumber,
        rawCommand: validated.normalizedCommand,
        timeoutMs,
        connectionEpoch: epoch,
        signal: queueSignal,
      });

      this.emitAdapterEvent({
        type: 'request_completed',
        requestId: response.requestId,
        rawRequest: response.rawRequest,
        transportSuccess: response.transportSuccess,
        ecuClassification: response.ecuClassification,
        durationMs: response.durationMs,
        timestamp: response.timestamp,
      });

      if (!response.transportSuccess && response.error && response.error.code !== 'TIMEOUT') {
        throw new AdapterError(response.error.code, response.error.message, {
          category: response.error.category,
          recoverable: response.error.recoverable,
          rawResponse: response.rawResponse || undefined,
        });
      }

      return response;
    };

    if (caps.requiresSerializedQueue) {
      return this.queue.enqueue({
        requestId,
        epoch,
        timeoutMs,
        signal: validated.signal,
        execute,
      });
    }

    // Even when a transport allows concurrency, still enforce timeout, signal, and epoch isolation via direct execution
    return this.queue.enqueue({
      requestId,
      epoch,
      timeoutMs,
      signal: validated.signal,
      execute,
    });
  }

  public async sendRequest(request: DiagnosticRequest): Promise<DiagnosticResponse> {
    const tr = await this.sendTransportRequest(request);

    if (!tr.transportSuccess) {
      if (tr.error?.code === 'TIMEOUT') {
        return {
          requestHex: tr.rawRequest,
          rawHex: tr.rawResponse,
          receivedAt: tr.timestamp,
          durationMs: tr.durationMs,
          status: 'timeout',
          errorCode: 'TIMEOUT',
          errorMessage: tr.error.message,
        };
      }

      throw new AdapterError(
        tr.error?.code ?? 'TRANSPORT_ERROR',
        tr.error?.message ?? 'Transport failure',
        {
          category: tr.error?.category ?? 'transport',
          recoverable: tr.error?.recoverable ?? true,
          rawResponse: tr.rawResponse || undefined,
        }
      );
    }

    if (tr.ecuClassification === 'malformed_frame') {
      return {
        requestHex: tr.rawRequest,
        rawHex: tr.rawResponse,
        receivedAt: tr.timestamp,
        durationMs: tr.durationMs,
        status: 'malformed',
        errorCode: 'MALFORMED_RESPONSE',
        errorMessage: tr.error?.message,
      };
    }

    if (tr.ecuClassification === 'negative_ecu') {
      return {
        requestHex: tr.rawRequest,
        rawHex: tr.rawResponse,
        receivedAt: tr.timestamp,
        durationMs: tr.durationMs,
        status: 'ecu_error',
        errorCode: tr.error?.code ?? 'ECU_ERROR',
        errorMessage: tr.error?.message,
      };
    }

    return {
      requestHex: tr.rawRequest,
      rawHex: tr.rawResponse,
      receivedAt: tr.timestamp,
      durationMs: tr.durationMs,
      status: 'ok',
    };
  }
}
