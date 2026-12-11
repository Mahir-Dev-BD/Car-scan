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
  validateIncomingEsp32DiagnosticRequest,
  type Esp32MessageByType,
  type Esp32ProtocolMessage,
  type IncomingDiagnosticRequestValidationResult,
} from './messages';

export const DEFAULT_ESP32_CONTROL_TIMEOUT_MS = 5000;

export type Esp32SessionPhase =
  | 'uninitialized'
  | 'negotiating'
  | 'handshake_complete'
  | 'handshake_failed'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error';

export type Esp32ControlOperationType =
  | 'hello'
  | 'get_adapter_info'
  | 'get_capabilities'
  | 'connect'
  | 'disconnect'
  | 'status_request'
  | 'heartbeat';

export interface ActiveDiagnosticCorrelation {
  requestId: string;
  correlationId: string;
  rawHex: string;
  cancelRequested: boolean;
  createdAt: string;
}

export interface PendingControlCorrelation {
  type: Esp32ControlOperationType;
  correlationId: string;
  createdAt: string;
  createdAtMs: number;
  timeoutMs: number;
  expiresAtMs: number;
}

export interface ExpiredControlOperation {
  type: Esp32ControlOperationType;
  correlationId: string;
  timeoutMs: number;
  elapsedMs: number;
  error: Esp32ProtocolError;
}

interface PendingHandshakeState {
  correlationId: string;
  preferredProtocolVersions: string[];
  stage: 'awaiting_hello_ack' | 'awaiting_version_confirmation';
  negotiatedProtocolVersion: string | null;
  adapterAdvertisedVersions: string[];
  adapterKind: AdapterKind;
  adapterId: string | null;
  firmwareVersion: string | null;
}

export interface Esp32ProtocolSessionOptions {
  /** Deterministic clock provider returning milliseconds. Defaults to Date.now. */
  now?: () => number;
  /** Default timeout (ms) for control requests (hello, info, capabilities, connect, disconnect, heartbeat, status). */
  controlTimeoutMs?: number;
  /** Optional explicit safety context override for incoming diagnostic_request checks. */
  safetyContext?: RequestSafetyContext;
  /** Optional starting sequence counter to preserve unique correlation IDs across reconnects. */
  initialSequence?: number;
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
        | 'expired_correlation'
        | 'unknown_or_out_of_order_correlation'
        | 'unexpected_message_state'
        | 'safety_rejected';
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

  if (
    !matchedVersion ||
    !isSupportedEsp32ProtocolVersion(hello.protocolVersion, adapterSupported)
  ) {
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
 * - Strict two-phase handshake correlation (`hello` -> `hello_ack` -> `protocol_version_supported`)
 * - Deterministic expiration & cleanup for all pending control operations
 * - Hardware capability vs active protocol provenance tracking
 * - Serialized single-in-flight diagnostic request tracking (`maxConcurrentRequests = 1`)
 * - Correlation ID verification (detecting duplicate, expired, unknown, and out-of-order responses)
 * - Context-aware safety enforcement (physical Mode 04 blocking)
 *
 * Contains NO physical hardware drivers, WebSocket code, Web Serial code, or timers.
 */
export class Esp32ProtocolSession {
  private readonly now: () => number;
  private readonly defaultControlTimeoutMs: number;
  private readonly explicitSafetyContext?: RequestSafetyContext;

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
  private pendingHandshake: PendingHandshakeState | null = null;
  private pendingControl = new Map<string, PendingControlCorrelation>();
  private completedControlIds: string[] = [];
  private completedControlSet = new Set<string>();
  private expiredControlIds: string[] = [];
  private expiredControlSet = new Set<string>();

  private activeDiagnostic: ActiveDiagnosticCorrelation | null = null;
  private completedDiagnosticIds: string[] = [];
  private completedDiagnosticSet = new Set<string>();
  private readonly maxHistory = 128;

  constructor(options?: Esp32ProtocolSessionOptions) {
    this.now = options?.now ?? (() => Date.now());
    const timeout = options?.controlTimeoutMs ?? DEFAULT_ESP32_CONTROL_TIMEOUT_MS;
    if (!Number.isFinite(timeout) || timeout <= 0) {
      throw new AdapterError(
        'TRANSPORT_ERROR',
        `Invalid controlTimeoutMs (${String(timeout)}); must be a positive number.`,
        { category: 'validation', recoverable: false }
      );
    }
    this.defaultControlTimeoutMs = timeout;
    this.explicitSafetyContext = options?.safetyContext;
    if (options?.initialSequence !== undefined && Number.isFinite(options.initialSequence)) {
      this.sequenceCounter = Math.max(0, Math.floor(options.initialSequence));
    }
  }

  public getSequenceCounter(): number {
    return this.sequenceCounter;
  }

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

  public getPendingControlOperations(): PendingControlCorrelation[] {
    return Array.from(this.pendingControl.values(), (entry) => ({ ...entry }));
  }

  public getLastError(): Esp32ProtocolError | null {
    return this.lastError;
  }

  private getEffectiveSafetyContext(): RequestSafetyContext {
    if (this.explicitSafetyContext) {
      return this.explicitSafetyContext;
    }
    return {
      adapterKind: this.adapterKind,
      isSimulated: this.adapterKind === 'simulated',
    };
  }

  private nextId(prefix: string): string {
    this.sequenceCounter += 1;
    return `${prefix}-${this.sequenceCounter}`;
  }

  private recordBounded(
    id: string,
    queue: string[],
    set: Set<string>
  ): void {
    if (set.has(id)) return;
    set.add(id);
    queue.push(id);
    if (queue.length > this.maxHistory) {
      const evicted = queue.shift();
      if (evicted) {
        set.delete(evicted);
      }
    }
  }

  private recordCompletedDiagnostic(correlationId: string): void {
    this.recordBounded(
      correlationId,
      this.completedDiagnosticIds,
      this.completedDiagnosticSet
    );
  }

  private recordCompletedControl(correlationId: string): void {
    this.recordBounded(
      correlationId,
      this.completedControlIds,
      this.completedControlSet
    );
  }

  private recordExpiredControl(correlationId: string): void {
    this.recordBounded(
      correlationId,
      this.expiredControlIds,
      this.expiredControlSet
    );
  }

  private registerPendingControl(
    type: Esp32ControlOperationType,
    correlationId: string,
    createdAt: string,
    timeoutMs?: number
  ): void {
    const resolvedTimeout = timeoutMs ?? this.defaultControlTimeoutMs;
    if (!Number.isFinite(resolvedTimeout) || resolvedTimeout <= 0) {
      throw new AdapterError(
        'COMMAND_REJECTED',
        `Invalid control operation timeoutMs (${String(resolvedTimeout)}).`,
        { category: 'validation', recoverable: true }
      );
    }
    const createdAtMs = this.now();
    this.pendingControl.set(correlationId, {
      type,
      correlationId,
      createdAt,
      createdAtMs,
      timeoutMs: resolvedTimeout,
      expiresAtMs: createdAtMs + resolvedTimeout,
    });
  }

  /**
   * Deterministically expires and removes any pending control operations whose
   * deadline has elapsed by `nowMs` (defaults to the session clock).
   */
  public expirePendingOperations(
    nowMs: number = this.now()
  ): ExpiredControlOperation[] {
    const expired: ExpiredControlOperation[] = [];

    for (const [correlationId, entry] of this.pendingControl.entries()) {
      if (nowMs < entry.expiresAtMs) {
        continue;
      }

      this.pendingControl.delete(correlationId);
      this.recordExpiredControl(correlationId);

      const elapsedMs = Math.max(0, nowMs - entry.createdAtMs);
      const error = createEsp32ProtocolError(
        'REQUEST_TIMEOUT',
        `Control operation "${entry.type}" (${correlationId}) timed out after ${elapsedMs}ms (limit ${entry.timeoutMs}ms).`,
        {
          details: {
            operationType: entry.type,
            correlationId,
            timeoutMs: entry.timeoutMs,
            elapsedMs,
          },
        }
      );

      if (
        entry.type === 'hello' &&
        this.pendingHandshake?.correlationId === correlationId
      ) {
        this.pendingHandshake = null;
        this.negotiatedProtocolVersion = null;
        if (this.phase === 'negotiating') {
          this.phase = 'handshake_failed';
        }
      } else if (entry.type === 'connect' && this.phase === 'connecting') {
        this.phase = 'error';
      }

      this.lastError = error;
      expired.push({
        type: entry.type,
        correlationId,
        timeoutMs: entry.timeoutMs,
        elapsedMs,
        error,
      });
    }

    return expired;
  }

  public createHello(options: {
    clientName: string;
    clientVersion: string;
    transportChannel: Esp32TransportChannel;
    preferredProtocolVersions?: string[];
    timeoutMs?: number;
    timestamp?: string;
  }): Esp32MessageByType<'hello'> {
    this.expirePendingOperations();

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
    const preferred =
      options.preferredProtocolVersions ?? [...ESP32_SUPPORTED_PROTOCOL_VERSIONS];

    this.phase = 'negotiating';
    this.lastError = null;
    this.negotiatedProtocolVersion = null;
    this.pendingHandshake = {
      correlationId,
      preferredProtocolVersions: [...preferred],
      stage: 'awaiting_hello_ack',
      negotiatedProtocolVersion: null,
      adapterAdvertisedVersions: [],
      adapterKind: 'unknown',
      adapterId: null,
      firmwareVersion: null,
    };
    this.registerPendingControl(
      'hello',
      correlationId,
      timestamp,
      options.timeoutMs
    );

    return {
      protocolVersion: ESP32_PROTOCOL_VERSION,
      type: 'hello',
      messageId: correlationId,
      correlationId,
      timestamp,
      payload: {
        clientName: options.clientName,
        clientVersion: options.clientVersion,
        preferredProtocolVersions: preferred,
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
    optionsOrTimestamp?: string | { timeoutMs?: number; timestamp?: string }
  ): Esp32MessageByType<'get_adapter_info'> {
    this.expirePendingOperations();
    this.assertHandshakeComplete();

    const timestamp =
      typeof optionsOrTimestamp === 'string'
        ? optionsOrTimestamp
        : optionsOrTimestamp?.timestamp ?? new Date().toISOString();
    const timeoutMs =
      typeof optionsOrTimestamp === 'object'
        ? optionsOrTimestamp.timeoutMs
        : undefined;

    const correlationId = this.nextId('info');
    this.registerPendingControl(
      'get_adapter_info',
      correlationId,
      timestamp,
      timeoutMs
    );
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
    optionsOrTimestamp?: string | { timeoutMs?: number; timestamp?: string }
  ): Esp32MessageByType<'get_capabilities'> {
    this.expirePendingOperations();
    this.assertHandshakeComplete();

    const timestamp =
      typeof optionsOrTimestamp === 'string'
        ? optionsOrTimestamp
        : optionsOrTimestamp?.timestamp ?? new Date().toISOString();
    const timeoutMs =
      typeof optionsOrTimestamp === 'object'
        ? optionsOrTimestamp.timeoutMs
        : undefined;

    const correlationId = this.nextId('caps');
    this.registerPendingControl(
      'get_capabilities',
      correlationId,
      timestamp,
      timeoutMs
    );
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
    this.expirePendingOperations();
    this.assertHandshakeComplete();
    if (this.phase === 'connecting' || this.phase === 'connected') {
      throw new AdapterError(
        'INVALID_TRANSITION',
        `Cannot send connect request while session phase is "${this.phase}".`,
        { category: 'lifecycle', recoverable: true }
      );
    }

    const correlationId = this.nextId('conn');
    const timestamp = options?.timestamp ?? new Date().toISOString();
    this.phase = 'connecting';
    this.registerPendingControl(
      'connect',
      correlationId,
      timestamp,
      options?.timeoutMs
    );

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
    optionsOrTimestamp?: string | { timeoutMs?: number; timestamp?: string }
  ): Esp32MessageByType<'disconnect'> {
    this.expirePendingOperations();
    this.assertHandshakeComplete();

    const timestamp =
      typeof optionsOrTimestamp === 'string'
        ? optionsOrTimestamp
        : optionsOrTimestamp?.timestamp ?? new Date().toISOString();
    const timeoutMs =
      typeof optionsOrTimestamp === 'object'
        ? optionsOrTimestamp.timeoutMs
        : undefined;

    const correlationId = this.nextId('disc');
    this.registerPendingControl(
      'disconnect',
      correlationId,
      timestamp,
      timeoutMs
    );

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
    optionsOrTimestamp?: string | { timeoutMs?: number; timestamp?: string }
  ): Esp32MessageByType<'heartbeat'> {
    this.expirePendingOperations();
    this.assertHandshakeComplete();

    const timestamp =
      typeof optionsOrTimestamp === 'string'
        ? optionsOrTimestamp
        : optionsOrTimestamp?.timestamp ?? new Date().toISOString();
    const timeoutMs =
      typeof optionsOrTimestamp === 'object'
        ? optionsOrTimestamp.timeoutMs
        : undefined;

    const correlationId = this.nextId('hb');
    this.registerPendingControl(
      'heartbeat',
      correlationId,
      timestamp,
      timeoutMs
    );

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
    optionsOrTimestamp?: string | { timeoutMs?: number; timestamp?: string }
  ): Esp32MessageByType<'status_request'> {
    this.expirePendingOperations();
    this.assertHandshakeComplete();

    const timestamp =
      typeof optionsOrTimestamp === 'string'
        ? optionsOrTimestamp
        : optionsOrTimestamp?.timestamp ?? new Date().toISOString();
    const timeoutMs =
      typeof optionsOrTimestamp === 'object'
        ? optionsOrTimestamp.timeoutMs
        : undefined;

    const correlationId = this.nextId('stat');
    this.registerPendingControl(
      'status_request',
      correlationId,
      timestamp,
      timeoutMs
    );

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

    const safetyContext = options?.safetyContext ?? this.getEffectiveSafetyContext();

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
   * Validates an incoming wire `diagnostic_request` envelope against safety policy
   * (adapterKind, simulation status, mode, PID/subfunction, rawBytes/rawHex,
   * targetEcuAddress, frameNumber, and Mode 04 physical blocking).
   */
  public validateIncomingDiagnosticRequest(
    input: string | unknown,
    contextOverride?: RequestSafetyContext
  ): IncomingDiagnosticRequestValidationResult {
    return validateIncomingEsp32DiagnosticRequest(
      input,
      contextOverride ?? this.getEffectiveSafetyContext()
    );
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
    for (const correlationId of this.pendingControl.keys()) {
      this.recordExpiredControl(correlationId);
    }
    this.pendingControl.clear();
    this.pendingHandshake = null;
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
   * Clears an in-flight diagnostic or pending control correlation when the framing/parse
   * layer rejects a malformed frame before `handleIncoming()` can dispatch it.
   */
  public handleFramingOrParseError(
    error: Esp32ProtocolError,
    correlationId?: string
  ): void {
    this.lastError = error;

    if (correlationId && this.pendingControl.has(correlationId)) {
      const pending = this.pendingControl.get(correlationId);
      this.pendingControl.delete(correlationId);
      this.recordCompletedControl(correlationId);
      if (pending?.type === 'hello') {
        this.pendingHandshake = null;
        this.negotiatedProtocolVersion = null;
        if (this.phase === 'negotiating') {
          this.phase = 'handshake_failed';
        }
      }
      return;
    }

    if (
      this.activeDiagnostic &&
      (!correlationId ||
        this.activeDiagnostic.correlationId === correlationId)
    ) {
      this.recordCompletedDiagnostic(this.activeDiagnostic.correlationId);
      this.activeDiagnostic = null;
      return;
    }

    if (!correlationId && this.pendingControl.size === 1) {
      const onlyKey = this.pendingControl.keys().next().value as string | undefined;
      if (onlyKey) {
        const pending = this.pendingControl.get(onlyKey);
        this.pendingControl.delete(onlyKey);
        this.recordCompletedControl(onlyKey);
        if (pending?.type === 'hello') {
          this.pendingHandshake = null;
          this.negotiatedProtocolVersion = null;
          if (this.phase === 'negotiating') {
            this.phase = 'handshake_failed';
          }
        }
      }
    }
  }

  private failHandshake(
    correlationId: string,
    code: 'UNSUPPORTED_PROTOCOL_VERSION' | 'HANDSHAKE_FAILED',
    message: string
  ): Esp32IncomingDispatchResult {
    this.pendingControl.delete(correlationId);
    this.recordCompletedControl(correlationId);
    this.pendingHandshake = null;
    this.negotiatedProtocolVersion = null;
    this.phase = 'handshake_failed';
    const error = createEsp32ProtocolError(code, message, {
      details: { correlationId },
    });
    this.lastError = error;
    return {
      accepted: false,
      anomaly: 'unexpected_message_state',
      correlationId,
      error,
    };
  }

  private rejectIfControlCompletedOrExpired(
    correlationId: string,
    messageType: string
  ): Esp32IncomingDispatchResult | null {
    if (this.expiredControlSet.has(correlationId)) {
      return {
        accepted: false,
        anomaly: 'expired_correlation',
        correlationId,
        error: createEsp32ProtocolError(
          'REQUEST_TIMEOUT',
          `Late "${messageType}" rejected for expired correlationId "${correlationId}".`,
          { details: { correlationId, messageType } }
        ),
      };
    }

    if (this.completedControlSet.has(correlationId)) {
      return {
        accepted: false,
        anomaly: 'duplicate_response',
        correlationId,
        error: createEsp32ProtocolError(
          'INVALID_MESSAGE',
          `Duplicate "${messageType}" ignored for already-completed correlationId "${correlationId}".`,
          { details: { correlationId, messageType } }
        ),
      };
    }

    return null;
  }

  /**
   * Parses raw JSON or accepts a pre-parsed envelope and routes it through the
   * protocol state machine & correlation validator.
   */
  public handleIncoming(
    input: string | unknown,
    nowMs: number = this.now()
  ): Esp32IncomingDispatchResult {
    this.expirePendingOperations(nowMs);

    const parsed = parseEsp32Envelope(input, {
      supportedVersions: ESP32_SUPPORTED_PROTOCOL_VERSIONS,
    });

    if (!parsed.ok) {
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
        const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
          msg.correlationId,
          msg.type
        );
        if (staleOrDuplicate) return staleOrDuplicate;

        const pending = this.pendingControl.get(msg.correlationId);
        const hs = this.pendingHandshake;
        if (
          !pending ||
          pending.type !== 'hello' ||
          !hs ||
          hs.correlationId !== msg.correlationId ||
          this.phase !== 'negotiating'
        ) {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }

        if (hs.stage !== 'awaiting_hello_ack') {
          return {
            accepted: false,
            anomaly: 'duplicate_response',
            correlationId: msg.correlationId,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              `Duplicate hello_ack ignored for handshake "${msg.correlationId}".`,
              { details: { correlationId: msg.correlationId } }
            ),
          };
        }

        const negotiated = msg.payload.negotiatedProtocolVersion;
        if (!isSupportedEsp32ProtocolVersion(negotiated)) {
          return this.failHandshake(
            msg.correlationId,
            'UNSUPPORTED_PROTOCOL_VERSION',
            `Adapter selected unsupported protocol version "${negotiated}".`
          );
        }

        if (!msg.payload.supportedProtocolVersions.includes(negotiated)) {
          return this.failHandshake(
            msg.correlationId,
            'HANDSHAKE_FAILED',
            `Adapter hello_ack negotiatedVersion "${negotiated}" is not listed in its own supportedProtocolVersions.`
          );
        }

        if (!hs.preferredProtocolVersions.includes(negotiated)) {
          return this.failHandshake(
            msg.correlationId,
            'UNSUPPORTED_PROTOCOL_VERSION',
            `Adapter hello_ack selected "${negotiated}", which was not requested in preferredProtocolVersions.`
          );
        }

        if (msg.protocolVersion !== negotiated) {
          return this.failHandshake(
            msg.correlationId,
            'HANDSHAKE_FAILED',
            `hello_ack envelope protocolVersion "${msg.protocolVersion}" conflicts with negotiatedProtocolVersion "${negotiated}".`
          );
        }

        hs.stage = 'awaiting_version_confirmation';
        hs.negotiatedProtocolVersion = negotiated;
        hs.adapterAdvertisedVersions = [...msg.payload.supportedProtocolVersions];
        hs.adapterKind = msg.payload.adapterKind;
        hs.adapterId = msg.payload.adapterId;
        hs.firmwareVersion = msg.payload.firmwareVersion;

        return {
          accepted: true,
          kind: 'handshake_ack',
          correlationId: msg.correlationId,
          message: msg,
        };
      }

      case 'protocol_version_supported': {
        const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
          msg.correlationId,
          msg.type
        );
        if (staleOrDuplicate) return staleOrDuplicate;

        const pending = this.pendingControl.get(msg.correlationId);
        const hs = this.pendingHandshake;
        if (
          !pending ||
          pending.type !== 'hello' ||
          !hs ||
          hs.correlationId !== msg.correlationId ||
          this.phase !== 'negotiating'
        ) {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }

        if (hs.stage !== 'awaiting_version_confirmation') {
          return {
            accepted: false,
            anomaly: 'unknown_or_out_of_order_correlation',
            correlationId: msg.correlationId,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              `Received out-of-order protocol_version_supported before hello_ack for correlationId "${msg.correlationId}".`,
              { details: { correlationId: msg.correlationId } }
            ),
          };
        }

        const selected = msg.payload.selectedVersion;
        if (!isSupportedEsp32ProtocolVersion(selected)) {
          return this.failHandshake(
            msg.correlationId,
            'UNSUPPORTED_PROTOCOL_VERSION',
            `Unsupported selectedVersion "${selected}".`
          );
        }

        if (selected !== hs.negotiatedProtocolVersion) {
          return this.failHandshake(
            msg.correlationId,
            'HANDSHAKE_FAILED',
            `protocol_version_supported selectedVersion "${selected}" does not match hello_ack negotiatedProtocolVersion "${hs.negotiatedProtocolVersion ?? 'none'}".`
          );
        }

        if (
          !hs.adapterAdvertisedVersions.includes(selected) ||
          !msg.payload.supportedVersions.includes(selected)
        ) {
          return this.failHandshake(
            msg.correlationId,
            'UNSUPPORTED_PROTOCOL_VERSION',
            `selectedVersion "${selected}" is not advertised in adapter supported versions.`
          );
        }

        if (msg.protocolVersion !== selected) {
          return this.failHandshake(
            msg.correlationId,
            'HANDSHAKE_FAILED',
            `protocol_version_supported envelope protocolVersion "${msg.protocolVersion}" conflicts with selectedVersion "${selected}".`
          );
        }

        this.pendingControl.delete(msg.correlationId);
        this.recordCompletedControl(msg.correlationId);
        this.negotiatedProtocolVersion = selected;
        this.adapterKind = hs.adapterKind;
        this.adapterId = hs.adapterId;
        this.firmwareVersion = hs.firmwareVersion;
        this.pendingHandshake = null;
        this.phase = 'handshake_complete';

        return {
          accepted: true,
          kind: 'version_supported',
          correlationId: msg.correlationId,
          message: msg,
        };
      }

      case 'protocol_version_unsupported': {
        const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
          msg.correlationId,
          msg.type
        );
        if (staleOrDuplicate) return staleOrDuplicate;

        const pending = this.pendingControl.get(msg.correlationId);
        const hs = this.pendingHandshake;
        if (
          !pending ||
          pending.type !== 'hello' ||
          !hs ||
          hs.correlationId !== msg.correlationId ||
          this.phase !== 'negotiating'
        ) {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }

        this.pendingControl.delete(msg.correlationId);
        this.recordCompletedControl(msg.correlationId);
        this.pendingHandshake = null;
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
        const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
          msg.correlationId,
          msg.type
        );
        if (staleOrDuplicate) return staleOrDuplicate;

        const pending = this.pendingControl.get(msg.correlationId);
        if (!pending || pending.type !== 'get_adapter_info') {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }
        this.pendingControl.delete(msg.correlationId);
        this.recordCompletedControl(msg.correlationId);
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
        const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
          msg.correlationId,
          msg.type
        );
        if (staleOrDuplicate) return staleOrDuplicate;

        const pending = this.pendingControl.get(msg.correlationId);
        if (!pending || pending.type !== 'get_capabilities') {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }
        this.pendingControl.delete(msg.correlationId);
        this.recordCompletedControl(msg.correlationId);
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
        const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
          msg.correlationId,
          msg.type
        );
        if (staleOrDuplicate) return staleOrDuplicate;

        const pending = this.pendingControl.get(msg.correlationId);
        if (!pending || pending.type !== 'connect') {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }
        this.pendingControl.delete(msg.correlationId);
        this.recordCompletedControl(msg.correlationId);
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
          const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
            msg.correlationId,
            msg.type
          );
          if (staleOrDuplicate) return staleOrDuplicate;

          const pending = this.pendingControl.get(msg.correlationId);
          if (pending?.type === 'disconnect') {
            this.pendingControl.delete(msg.correlationId);
            this.recordCompletedControl(msg.correlationId);
          } else {
            return this.unknownCorrelation(msg.correlationId, msg.type);
          }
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

      case 'diagnostic_request': {
        const validation = this.validateIncomingDiagnosticRequest(msg);
        if (!validation.ok) {
          this.lastError = validation.error;
          return {
            accepted: false,
            anomaly: 'safety_rejected',
            correlationId: msg.correlationId,
            error: validation.error,
          };
        }
        return {
          accepted: false,
          anomaly: 'unexpected_message_state',
          correlationId: msg.correlationId,
          error: createEsp32ProtocolError(
            'INVALID_MESSAGE',
            'Host session cannot accept inbound diagnostic_request messages.'
          ),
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
        } else {
          const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
            msg.correlationId,
            msg.type
          );
          if (staleOrDuplicate) return staleOrDuplicate;

          if (this.pendingControl.has(msg.correlationId)) {
            const pending = this.pendingControl.get(msg.correlationId);
            this.pendingControl.delete(msg.correlationId);
            this.recordCompletedControl(msg.correlationId);
            if (pending?.type === 'hello') {
              this.pendingHandshake = null;
              this.phase = 'handshake_failed';
            }
          } else {
            return this.unknownCorrelation(msg.correlationId, msg.type);
          }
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
          const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
            msg.correlationId,
            msg.type
          );
          if (staleOrDuplicate) return staleOrDuplicate;

          const pending = this.pendingControl.get(msg.correlationId);
          if (!pending || pending.type !== 'status_request') {
            return this.unknownCorrelation(msg.correlationId, msg.type);
          }
          this.pendingControl.delete(msg.correlationId);
          this.recordCompletedControl(msg.correlationId);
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
        const staleOrDuplicate = this.rejectIfControlCompletedOrExpired(
          msg.correlationId,
          msg.type
        );
        if (staleOrDuplicate) return staleOrDuplicate;

        const pending = this.pendingControl.get(msg.correlationId);
        if (!pending || pending.type !== 'heartbeat') {
          return this.unknownCorrelation(msg.correlationId, msg.type);
        }
        this.pendingControl.delete(msg.correlationId);
        this.recordCompletedControl(msg.correlationId);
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
          this.recordCompletedControl(msg.correlationId);
          if (pending?.type === 'hello') {
            this.pendingHandshake = null;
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
