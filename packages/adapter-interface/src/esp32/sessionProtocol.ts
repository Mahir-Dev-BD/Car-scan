import type { RequestSafetyContext } from '../commandAllowlist';
import {
  createUnknownProtocolIdentification,
  type ProtocolId,
  type ProtocolIdentificationResult,
} from '../protocol';
import {
  AdapterError,
  type AdapterKind,
  type DiagnosticRequest,
} from '../types';
import {
  createUnverifiedEsp32ProtocolState,
  esp32ProtocolStateToIdentificationResult,
  type Esp32HardwareCapabilities,
  type Esp32ProtocolState,
  type Esp32TransportChannel,
} from './capabilities';
import {
  createEsp32ProtocolError,
  mapEsp32ErrorToAdapterError,
  type Esp32ProtocolError,
} from './errors';
import {
  createEsp32DiagnosticRequestEnvelope,
  ESP32_PROTOCOL_VERSION,
  ESP32_SUPPORTED_PROTOCOL_VERSIONS,
  isSupportedEsp32ProtocolVersion,
  parseEsp32Envelope,
  type Esp32MessageByType,
  type Esp32ProtocolMessage,
} from './messages';

export type Esp32SessionPhase =
  | 'uninitialized'
  | 'negotiating'
  | 'handshake_complete'
  | 'handshake_failed'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export interface ActiveDiagnosticCorrelation {
  requestId: string;
  correlationId: string;
  rawHex: string;
  cancelRequested: boolean;
  createdAt: string;
}

export interface PendingControlCorrelation {
  type:
    | 'hello'
    | 'get_adapter_info'
    | 'get_capabilities'
    | 'connect'
    | 'disconnect'
    | 'status_request'
    | 'heartbeat';
  correlationId: string;
  createdAt: string;
}

export type Esp32IncomingDispatchResult =
  | {
      accepted: true;
      kind:
        | 'handshake_ack'
        | 'version_supported'
        | 'version_unsupported'
        | 'adapter_info'
        | 'capabilities'
        | 'connected'
        | 'disconnected'
        | 'connection_error'
        | 'diagnostic_response'
        | 'diagnostic_cancelled'
        | 'request_timeout'
        | 'unsupported_operation'
        | 'status_update'
        | 'heartbeat_ack'
        | 'protocol_error';
      correlationId?: string;
      message: Esp32ProtocolMessage;
      error?: Esp32ProtocolError;
      abortedRequestId?: string;
    }
  | {
      accepted: false;
      anomaly:
        | 'parse_error'
        | 'duplicate_response'
        | 'unknown_or_out_of_order_correlation'
        | 'unexpected_message_state';
      correlationId?: string;
      error: Esp32ProtocolError;
    };

export interface Esp32AdapterDescriptor {
  adapterId: string;
  adapterName: string;
  adapterKind: AdapterKind;
  firmwareVersion: string;
  maxMessageBytes: number;
  supportedProtocolVersions?: readonly string[];
}

/**
 * Pure server/adapter-side version negotiation evaluator for `hello` envelopes.
 * Emits `hello_ack` + `protocol_version_supported` when compatible, or
 * `protocol_version_unsupported` with UNSUPPORTED_PROTOCOL_VERSION otherwise.
 */
export function evaluateEsp32HelloHandshake(
  hello: Esp32MessageByType<'hello'>,
  adapter: Esp32AdapterDescriptor,
  timestamp: string = new Date().toISOString()
):
  | {
      supported: true;
      helloAck: Esp32MessageByType<'hello_ack'>;
      versionSupported: Esp32MessageByType<'protocol_version_supported'>;
    }
  | {
      supported: false;
      versionUnsupported: Esp32MessageByType<'protocol_version_unsupported'>;
    } {
  const adapterSupported =
    adapter.supportedProtocolVersions ?? ESP32_SUPPORTED_PROTOCOL_VERSIONS;
  const matchedVersion = hello.payload.preferredProtocolVersions.find((v) =>
    adapterSupported.includes(v)
  );

  if (!matchedVersion || !isSupportedEsp32ProtocolVersion(hello.protocolVersion, adapterSupported)) {
    const requested = Array.from(
      new Set([hello.protocolVersion, ...hello.payload.preferredProtocolVersions])
    );
    return {
      supported: false,
      versionUnsupported: {
        protocolVersion: ESP32_PROTOCOL_VERSION,
        type: 'protocol_version_unsupported',
        messageId: `${hello.messageId}-ver-err`,
        correlationId: hello.correlationId,
        timestamp,
        payload: {
          requestedVersions: requested,
          supportedVersions: [...adapterSupported],
          reason: `No mutually supported ESP32 protocol version among [${requested.join(', ')}].`,
        },
        error: createEsp32ProtocolError(
          'UNSUPPORTED_PROTOCOL_VERSION',
          `Unsupported ESP32 protocol version; supported: ${adapterSupported.join(', ')}.`,
          {
            details: {
              requested: requested.join(', '),
              supported: adapterSupported.join(', '),
            },
          }
        ),
      },
    };
  }

  return {
    supported: true,
    helloAck: {
      protocolVersion: matchedVersion,
      type: 'hello_ack',
      messageId: `${hello.messageId}-ack`,
      correlationId: hello.correlationId,
      timestamp,
      payload: {
        adapterId: adapter.adapterId,
        adapterName: adapter.adapterName,
        adapterKind: adapter.adapterKind,
        firmwareVersion: adapter.firmwareVersion,
        negotiatedProtocolVersion: matchedVersion,
        supportedProtocolVersions: [...adapterSupported],
        maxMessageBytes: adapter.maxMessageBytes,
      },
    },
    versionSupported: {
      protocolVersion: matchedVersion,
      type: 'protocol_version_supported',
      messageId: `${hello.messageId}-ver-ok`,
      correlationId: hello.correlationId,
      timestamp,
      payload: {
        selectedVersion: matchedVersion,
        supportedVersions: [...adapterSupported],
      },
    },
  };
}

/**
 * Pure, deterministic ESP32 protocol session state and correlation coordinator.
 *
 * Responsibilities:
 * - Version negotiation & handshake state
 * - Hardware capability vs active protocol provenance tracking
 * - Serialized single-in-flight diagnostic request tracking (`maxConcurrentRequests = 1`)
 * - Correlation ID verification (detecting duplicate, unknown, and out-of-order responses)
 * - Cancellation, timeout, and disconnect/reconnect recovery
 *
 * Contains NO physical hardware drivers, WebSocket code, or Web Serial code.
 */
export class Esp32ProtocolSession {
  private phase: Esp32SessionPhase = 'uninitialized';
  private negotiatedProtocolVersion: string | null = null;
  private adapterKind: AdapterKind = 'unknown';
  private adapterId: string | null = null;
  private firmwareVersion: string | null = null;
  private connectionEpoch = 0;
  private capabilities: Esp32HardwareCapabilities | null = null;
  private protocolState: Esp32ProtocolState = createUnverifiedEsp32ProtocolState();
  private lastError: Esp32ProtocolError | null = null;

  private sequenceCounter = 0;
  private pendingControl = new Map<string, PendingControlCorrelation>();
  private activeDiagnostic: ActiveDiagnosticCorrelation | null = null;
  private completedDiagnosticIds: string[] = [];
  private completedDiagnosticSet = new Set<string>();
  private readonly maxCompletedHistory = 128;

  public getPhase(): Esp32SessionPhase {
    return this.phase;
  }

  public getNegotiatedProtocolVersion(): string | null {
    return this.negotiatedProtocolVersion;
  }

  public getConnectionEpoch(): number {
    return this.connectionEpoch;
  }

  public getCapabilities(): Esp32HardwareCapabilities | null {
    return this.capabilities;
  }

  public getProtocolState(): Esp32ProtocolState {
    return this.protocolState;
  }

  public getProtocolIdentification(): ProtocolIdentificationResult {
    if (!this.capabilities && this.protocolState.activeProtocol === 'unknown') {
      return createUnknownProtocolIdentification(
        [],
        this.protocolState.evidenceNote
      );
    }
    return esp32ProtocolStateToIdentificationResult(this.protocolState);
  }

  public getActiveDiagnostic(): ActiveDiagnosticCorrelation | null {
    return this.activeDiagnostic ? { ...this.activeDiagnostic } : null;
  }

  public getLastError(): Esp32ProtocolError | null {
    return this.lastError;
  }

  private nextId(prefix: string): string {
    this.sequenceCounter += 1;
    return `${prefix}-${this.sequenceCounter}`;
  }

  private recordCompletedDiagnostic(correlationId: string): void {
    if (this.completedDiagnosticSet.has(correlationId)) return;
    this.completedDiagnosticSet.add(correlationId);
    this.completedDiagnosticIds.push(correlationId);
    if (this.completedDiagnosticIds.length > this.maxCompletedHistory) {
      const evicted = this.completedDiagnosticIds.shift();
      if (evicted) {
        this.completedDiagnosticSet.delete(evicted);
      }
    }
  }

  public createHello(options: {
    clientName: string;
    clientVersion: string;
    transportChannel: Esp32TransportChannel;
    preferredProtocolVersions?: string[];
    timestamp?: string;
  }): Esp32MessageByType<'hello'> {
    if (
      this.phase === 'negotiating' ||
      this.phase === 'connecting' ||
      this.phase === 'connected'
    ) {
      throw new AdapterError(
        'INVALID_TRANSITION',
        `Cannot start ESP32 handshake while session phase is "${this.phase}".`,
        { category: 'lifecycle', recoverable: true }
      );
    }

    const correlationId = this.nextId('hello');
    const timestamp = options.timestamp ?? new Date().toISOString();
    this.phase = 'negotiating';
    this.lastError = null;
    this.negotiatedProtocolVersion = null;
    this.pendingControl.set(correlationId, {
      type: 'hello',
      correlationId,
      createdAt: timestamp,
    });

    return {
      protocolVersion: ESP32_PROTOCOL_VERSION,
      type: 'hello',
      messageId: correlationId,
      correlationId,
      timestamp,
      payload: {
        clientName: options.clientName,
        clientVersion: options.clientVersion,
        preferredProtocolVersions:
          options.preferredProtocolVersions ?? [...ESP32_SUPPORTED_PROTOCOL_VERSIONS],
        transportChannel: options.transportChannel,
      },
    };
  }

  private assertHandshakeComplete(): void {
    if (
      !this.negotiatedProtocolVersion ||
      this.phase === 'uninitialized' ||
      this.phase === 'negotiating' ||
      this.phase === 'handshake_failed'
    ) {
      throw new AdapterError(
        'NOT_READY',
        `ESP32 protocol handshake has not completed (phase="${this.phase}").`,
        { category: 'lifecycle', recoverable: true }
      );
    }
  }

  public createGetAdapterInfoRequest(
    timestamp: string = new Date().toISOString()
  ): Esp32MessageByType<'get_adapter_info'> {
    this.assertHandshakeComplete();
    const correlationId = this.nextId('info');
    this.pendingControl.set(correlationId, {
      type: 'get_adapter_info',
      correlationId,
      createdAt: timestamp,
    });
    return {
      protocolVersion: this.negotiatedProtocolVersion!,
      type: 'get_adapter_info',
      messageId: correlationId,
      correlationId,
      timestamp,
      payload: {},
    };
  }

  public createGetCapabilitiesRequest(
    timestamp: string = new Date().toISOString()
  ): Esp32MessageByType<'get_capabilities'> {
    this.assertHandshakeComplete();
    const correlationId = this.nextId('caps');
    this.pendingControl.set(correlationId, {
      type: 'get_capabilities',
      correlationId,
      createdAt: timestamp,
    });
    return {
      protocolVersion: this.negotiatedProtocolVersion!,
      type: 'get_capabilities',
      messageId: correlationId,
      correlationId,
      timestamp,
      payload: {},
    };
  }

  public createConnectRequest(options?: {
    preferredProtocol?: ProtocolId;
    timeoutMs?: number;
    requirePhysicalVerification?: boolean;
    timestamp?: string;
  }): Esp32MessageByType<'connect'> {
    this.assertHandshakeComplete();
    const correlationId = this.nextId('conn');
    const timestamp = options?.timestamp ?? new Date().toISOString();
    this.phase = 'connecting';
    this.pendingControl.set(correlationId, {
      type: 'connect',
      correlationId,
      createdAt: timestamp,
    });

    return {
      protocolVersion: this.negotiatedProtocolVersion!,
      type: 'connect',
      messageId: correlationId,
      correlationId,
      timestamp,
      payload: {
        ...(options?.preferredProtocol
          ? { preferredProtocol: options.preferredProtocol }
          : {}),
        ...(options?.timeoutMs !== undefined
          ? { timeoutMs: options.timeoutMs }
          : {}),
        ...(options?.requirePhysicalVerification !== undefined
          ? { requirePhysicalVerification: options.requirePhysicalVerification }
          : {}),
      },
    };
  }

  public createDisconnectRequest(
    reason = 'Client requested disconnect',
    timestamp: string = new Date().toISOString()
  ): Esp32MessageByType<'disconnect'> {
    this.assertHandshakeComplete();
    const correlationId = this.nextId('disc');
    this.pendingControl.set(correlationId, {
      type: 'disconnect',
      correlationId,
      createdAt: timestamp,
    });

    return {
      protocolVersion: this.negotiatedProtocolVersion!,
      type: 'disconnect',
      messageId: correlationId,
      correlationId,
      timestamp,
      payload: { reason },
    };
  }

  public createHeartbeatRequest(
    sequence: number,
    timestamp: string = new Date().toISOString()
  ): Esp32MessageByType<'heartbeat'> {
    this.assertHandshakeComplete();
    const correlationId = this.nextId('hb');
    this.pendingControl.set(correlationId, {
      type: 'heartbeat',
      correlationId,
      createdAt: timestamp,
    });

    return {
      protocolVersion: this.negotiatedProtocolVersion!,
      type: 'heartbeat',
      messageId: correlationId,
      correlationId,
      timestamp,
      payload: { sequence },
    };
  }

  public createStatusRequest(
    includeProtocolState = true,
    timestamp: string = new Date().toISOString()
  ): Esp32MessageByType<'status_request'> {
    this.assertHandshakeComplete();
    const correlationId = this.nextId('stat');
    this.pendingControl.set(correlationId, {
      type: 'status_request',
      correlationId,
      createdAt: timestamp,
    });

    return {
      protocolVersion: this.negotiatedProtocolVersion!,
      type: 'status_request',
      messageId: correlationId,
      correlationId,
      timestamp,
      payload: { includeProtocolState },
    };
  }

  public createDiagnosticRequest(
    request: DiagnosticRequest,
    options?: {
      safetyContext?: RequestSafetyContext;
      targetEcuAddress?: string;
      protocolConstraints?: {
        preferredProtocol?: ProtocolId;
        allowedProtocols?: ProtocolId[];
        strictProtocolMatch?: boolean;
      };
      timestamp?: string;
    }
  ): Esp32MessageByType<'diagnostic_request'> {
    if (this.phase !== 'connected') {
      throw new AdapterError(
        this.phase === 'disconnected' ? 'NOT_CONNECTED' : 'NOT_READY',
        `Cannot send ESP32 diagnostic_request while session phase is "${this.phase}" (must be "connected").`,
        { category: 'lifecycle', recoverable: true }
      );
    }

    if (this.activeDiagnostic !== null) {
      throw new AdapterError(
        'NOT_READY',
        `ESP32 adapter is busy: diagnostic request "${this.activeDiagnostic.requestId}" is still in flight.`,
        { category: 'lifecycle', recoverable: true }
      );
    }

    const safetyContext: RequestSafetyContext = options?.safetyContext ?? {
      adapterKind: this.adapterKind,
      isSimulated: this.adapterKind === 'simulated',
    };

    const requestId = this.nextId('diag');
    const timestamp = options?.timestamp ?? new Date().toISOString();

    const envelope = createEsp32DiagnosticRequestEnvelope(request, {
      adapterKind: safetyContext.adapterKind,
      isSimulated: safetyContext.isSimulated,
      requestId,
      messageId: requestId,
      timestamp,
      targetEcuAddress: options?.targetEcuAddress,
      protocolConstraints: options?.protocolConstraints,
    });

    this.activeDiagnostic = {
      requestId,
      correlationId: requestId,
      rawHex: envelope.payload.rawHex,
      cancelRequested: false,
      createdAt: timestamp,
    };

    return envelope;
  }

  public createDiagnosticCancel(
    targetRequestId: string,
    reason = 'Caller requested diagnostic cancellation',
    timestamp: string = new Date().toISOString()
  ): Esp32MessageByType<'diagnostic_cancel'> {
    this.assertHandshakeComplete();
    if (!this.activeDiagnostic || this.activeDiagnostic.requestId !== targetRequestId) {
      throw new AdapterError(
        'INVALID_TRANSITION',
        `No active diagnostic request matches targetRequestId "${targetRequestId}".`,
        { category: 'lifecycle', recoverable: true }
      );
    }
    this.activeDiagnostic.cancelRequested = true;
    const messageId = this.nextId('cancel');
    return {
      protocolVersion: this.negotiatedProtocolVersion!,
      type: 'diagnostic_cancel',
      messageId,
      correlationId: targetRequestId,
      timestamp,
      payload: {
        targetRequestId,
        reason,
      },
    };
  }

  /**
   * Simulates or processes a link-layer disconnect, aborting any pending request
   * with ADAPTER_DISCONNECTED and clearing the active slot so reconnection can proceed.
   */
  public handleTransportDisconnect(
    reason = 'Underlying transport connection lost'
  ): {
    abortedRequestId?: string;
    error: Esp32ProtocolError;
  } {
    const abortedRequestId = this.activeDiagnostic?.requestId;
    if (this.activeDiagnostic) {
      this.recordCompletedDiagnostic(this.activeDiagnostic.correlationId);
      this.activeDiagnostic = null;
    }
    this.pendingControl.clear();
    this.phase = 'disconnected';
    this.protocolState = createUnverifiedEsp32ProtocolState(
      this.capabilities?.supportedProtocols ?? [],
      this.protocolState.configuredProtocol,
      reason
    );

    const error = createEsp32ProtocolError('ADAPTER_DISCONNECTED', reason);
    this.lastError = error;
    return { abortedRequestId, error };
  }

  /**
   * Parses raw JSON or accepts a pre-parsed envelope and routes it through the
   * protocol state machine & correlation validator.
   */
  public handleIncoming(input: string | unknown): Esp32IncomingDispatchResult {
    const parsed = parseEsp32Envelope(input, {
      supportedVersions: ESP32_SUPPORTED_PROTOCOL_VERSIONS,
    });

    if (!parsed.ok) {
      // Allow incoming `protocol_version_unsupported` to still fail handshake cleanly
      // if it was sent in response to a handshake with a supported envelope version.
      this.lastError = parsed.error;
      return {
        accepted: false,
        anomaly: 'parse_error',
        correlationId: parsed.correlationId,
        error: parsed.error,
      };
    }

    const msg = parsed.message;

    switch (msg.type) {
      case 'hello_ack': {
        const pending = this.pendingControl.get(msg.correlationId);
        if (!pending || pending.type !== 'hello') {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }
        this.pendingControl.delete(msg.correlationId);
        if (!isSupportedEsp32ProtocolVersion(msg.payload.negotiatedProtocolVersion)) {
          this.phase = 'handshake_failed';
          const err = createEsp32ProtocolError(
            'UNSUPPORTED_PROTOCOL_VERSION',
            `Adapter selected unsupported protocol version "${msg.payload.negotiatedProtocolVersion}".`
          );
          this.lastError = err;
          return {
            accepted: false,
            anomaly: 'unexpected_message_state',
            correlationId: msg.correlationId,
            error: err,
          };
        }
        this.negotiatedProtocolVersion = msg.payload.negotiatedProtocolVersion;
        this.adapterKind = msg.payload.adapterKind;
        this.adapterId = msg.payload.adapterId;
        this.firmwareVersion = msg.payload.firmwareVersion;
        this.phase = 'handshake_complete';
        return {
          accepted: true,
          kind: 'handshake_ack',
          correlationId: msg.correlationId,
          message: msg,
        };
      }

      case 'protocol_version_supported': {
        if (!isSupportedEsp32ProtocolVersion(msg.payload.selectedVersion)) {
          this.phase = 'handshake_failed';
          const err = createEsp32ProtocolError(
            'UNSUPPORTED_PROTOCOL_VERSION',
            `Unsupported selectedVersion "${msg.payload.selectedVersion}".`
          );
          this.lastError = err;
          return {
            accepted: false,
            anomaly: 'unexpected_message_state',
            correlationId: msg.correlationId,
            error: err,
          };
        }
        this.negotiatedProtocolVersion = msg.payload.selectedVersion;
        if (this.phase === 'negotiating') {
          this.phase = 'handshake_complete';
        }
        this.pendingControl.delete(msg.correlationId);
        return {
          accepted: true,
          kind: 'version_supported',
          correlationId: msg.correlationId,
          message: msg,
        };
      }

      case 'protocol_version_unsupported': {
        this.pendingControl.delete(msg.correlationId);
        this.phase = 'handshake_failed';
        this.negotiatedProtocolVersion = null;
        this.lastError = msg.error;
        return {
          accepted: true,
          kind: 'version_unsupported',
          correlationId: msg.correlationId,
          message: msg,
          error: msg.error,
        };
      }

      case 'adapter_info': {
        const pending = this.pendingControl.get(msg.correlationId);
        if (!pending || pending.type !== 'get_adapter_info') {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }
        this.pendingControl.delete(msg.correlationId);
        this.adapterKind = msg.payload.adapterKind;
        this.adapterId = msg.payload.adapterId;
        this.firmwareVersion = msg.payload.firmwareVersion;
        this.protocolState = msg.payload.protocolState;
        return {
          accepted: true,
          kind: 'adapter_info',
          correlationId: msg.correlationId,
          message: msg,
        };
      }

      case 'capabilities': {
        const pending = this.pendingControl.get(msg.correlationId);
        if (!pending || pending.type !== 'get_capabilities') {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }
        this.pendingControl.delete(msg.correlationId);
        this.capabilities = msg.payload.capabilities;
        this.protocolState = msg.payload.protocolState;
        this.adapterKind = msg.payload.capabilities.adapterKind;
        return {
          accepted: true,
          kind: 'capabilities',
          correlationId: msg.correlationId,
          message: msg,
        };
      }

      case 'connected': {
        const pending = this.pendingControl.get(msg.correlationId);
        if (!pending || pending.type !== 'connect') {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }
        this.pendingControl.delete(msg.correlationId);
        this.connectionEpoch = msg.payload.connectionEpoch;
        this.protocolState = msg.payload.protocolState;
        this.phase = 'connected';
        return {
          accepted: true,
          kind: 'connected',
          correlationId: msg.correlationId,
          message: msg,
        };
      }

      case 'disconnected': {
        if (msg.correlationId) {
          this.pendingControl.delete(msg.correlationId);
        }
        const { abortedRequestId } = this.handleTransportDisconnect(msg.payload.reason);
        return {
          accepted: true,
          kind: 'disconnected',
          correlationId: msg.correlationId,
          message: msg,
          abortedRequestId,
        };
      }

      case 'connection_error': {
        const { abortedRequestId } = this.handleTransportDisconnect(msg.error.message);
        this.phase = 'error';
        this.lastError = msg.error;
        return {
          accepted: true,
          kind: 'connection_error',
          correlationId: msg.correlationId,
          message: msg,
          error: msg.error,
          abortedRequestId,
        };
      }

      case 'diagnostic_response': {
        if (this.completedDiagnosticSet.has(msg.correlationId)) {
          return {
            accepted: false,
            anomaly: 'duplicate_response',
            correlationId: msg.correlationId,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              `Duplicate diagnostic_response ignored for already-settled correlationId "${msg.correlationId}".`,
              { details: { correlationId: msg.correlationId } }
            ),
          };
        }

        if (
          !this.activeDiagnostic ||
          this.activeDiagnostic.correlationId !== msg.correlationId
        ) {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }

        this.recordCompletedDiagnostic(msg.correlationId);
        this.activeDiagnostic = null;
        this.protocolState = msg.payload.protocolState;

        if (msg.error) {
          this.lastError = msg.error;
        }

        return {
          accepted: true,
          kind: 'diagnostic_response',
          correlationId: msg.correlationId,
          message: msg,
          error: msg.error,
        };
      }

      case 'diagnostic_cancelled': {
        if (this.completedDiagnosticSet.has(msg.correlationId)) {
          return {
            accepted: false,
            anomaly: 'duplicate_response',
            correlationId: msg.correlationId,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              `Duplicate diagnostic_cancelled ignored for correlationId "${msg.correlationId}".`
            ),
          };
        }

        if (
          !this.activeDiagnostic ||
          this.activeDiagnostic.correlationId !== msg.correlationId
        ) {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }

        this.recordCompletedDiagnostic(msg.correlationId);
        this.activeDiagnostic = null;
        const cancelError =
          msg.error ??
          createEsp32ProtocolError('REQUEST_CANCELLED', msg.payload.reason);
        this.lastError = cancelError;

        return {
          accepted: true,
          kind: 'diagnostic_cancelled',
          correlationId: msg.correlationId,
          message: msg,
          error: cancelError,
        };
      }

      case 'request_timeout': {
        if (this.completedDiagnosticSet.has(msg.correlationId)) {
          return {
            accepted: false,
            anomaly: 'duplicate_response',
            correlationId: msg.correlationId,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              `Duplicate request_timeout ignored for correlationId "${msg.correlationId}".`
            ),
          };
        }

        if (
          !this.activeDiagnostic ||
          this.activeDiagnostic.correlationId !== msg.correlationId
        ) {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }

        this.recordCompletedDiagnostic(msg.correlationId);
        this.activeDiagnostic = null;
        this.lastError = msg.error;

        return {
          accepted: true,
          kind: 'request_timeout',
          correlationId: msg.correlationId,
          message: msg,
          error: msg.error,
        };
      }

      case 'unsupported_operation': {
        if (
          this.activeDiagnostic &&
          this.activeDiagnostic.correlationId === msg.correlationId
        ) {
          this.recordCompletedDiagnostic(msg.correlationId);
          this.activeDiagnostic = null;
        } else if (this.pendingControl.has(msg.correlationId)) {
          this.pendingControl.delete(msg.correlationId);
        } else {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }

        this.lastError = msg.error;
        return {
          accepted: true,
          kind: 'unsupported_operation',
          correlationId: msg.correlationId,
          message: msg,
          error: msg.error,
        };
      }

      case 'status_update': {
        if (msg.correlationId) {
          const pending = this.pendingControl.get(msg.correlationId);
          if (pending?.type === 'status_request') {
            this.pendingControl.delete(msg.correlationId);
          }
        }
        this.connectionEpoch = msg.payload.connectionEpoch;
        this.protocolState = msg.payload.protocolState;
        return {
          accepted: true,
          kind: 'status_update',
          correlationId: msg.correlationId,
          message: msg,
        };
      }

      case 'heartbeat_ack': {
        const pending = this.pendingControl.get(msg.correlationId);
        if (!pending || pending.type !== 'heartbeat') {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }
        this.pendingControl.delete(msg.correlationId);
        return {
          accepted: true,
          kind: 'heartbeat_ack',
          correlationId: msg.correlationId,
          message: msg,
        };
      }

      case 'error': {
        this.lastError = msg.error;
        let abortedRequestId: string | undefined;
        if (
          msg.correlationId &&
          this.activeDiagnostic?.correlationId === msg.correlationId
        ) {
          abortedRequestId = this.activeDiagnostic.requestId;
          this.recordCompletedDiagnostic(msg.correlationId);
          this.activeDiagnostic = null;
        } else if (msg.correlationId && this.pendingControl.has(msg.correlationId)) {
          const pending = this.pendingControl.get(msg.correlationId);
          this.pendingControl.delete(msg.correlationId);
          if (pending?.type === 'hello') {
            this.phase = 'handshake_failed';
          }
        }
        return {
          accepted: true,
          kind: 'protocol_error',
          correlationId: msg.correlationId,
          message: msg,
          error: msg.error,
          abortedRequestId,
        };
      }

      default:
        return {
          accepted: false,
          anomaly: 'unexpected_message_state',
          correlationId: msg.correlationId,
          error: createEsp32ProtocolError(
            'INVALID_MESSAGE',
            `Host session cannot accept adapter-bound message type "${msg.type}".`
          ),
        };
    }
  }

  private unknownCorrelation(
    correlationId: string,
    messageType: string
  ): Esp32IncomingDispatchResult {
    return {
      accepted: false,
      anomaly: 'unknown_or_out_of_order_correlation',
      correlationId,
      error: createEsp32ProtocolError(
        'INVALID_MESSAGE',
        `Received "${messageType}" with unknown or out-of-order correlationId "${correlationId}".`,
        {
          details: {
            correlationId,
            messageType,
            activeCorrelationId: this.activeDiagnostic?.correlationId ?? null,
          },
        }
      ),
    };
  }

  public getAdapterIdentitySummary(): {
    adapterId: string | null;
    adapterKind: AdapterKind;
    firmwareVersion: string | null;
  } {
    return {
      adapterId: this.adapterId,
      adapterKind: this.adapterKind,
      firmwareVersion: this.firmwareVersion,
    };
  }

  public toAdapterError(error: Esp32ProtocolError, rawResponse?: string): AdapterError {
    return mapEsp32ErrorToAdapterError(error, rawResponse);
  }
}
