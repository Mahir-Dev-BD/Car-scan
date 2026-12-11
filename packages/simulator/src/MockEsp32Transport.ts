import {
  AdapterError,
  createEsp32ProtocolError,
  createUnknownProtocolIdentification,
  decodeWebSocketJsonFrame,
  encodeSerialJsonFrame,
  encodeWebSocketJsonFrame,
  ESP32_CONCRETE_PROTOCOLS,
  ESP32_DEFAULT_MAX_MESSAGE_BYTES,
  ESP32_PROTOCOL_VERSION,
  esp32DiagnosticResponseToTransportResponse,
  Esp32ProtocolSession,
  esp32ProtocolStateToIdentificationResult,
  evaluateEsp32HelloHandshake,
  mapEsp32ErrorToAdapterError,
  mapProtocolLabelToId,
  SerialJsonFrameDecoder,
  validateIncomingEsp32DiagnosticRequest,
  type AdapterConnectOptions,
  type AdapterEvent,
  type DataQuality,
  type DiagnosticOutcomeStatus,
  type DiagnosticTransport,
  type Esp32HardwareCapabilities,
  type Esp32IncomingDispatchResult,
  type Esp32MessageByType,
  type Esp32ProtocolError,
  type Esp32ProtocolMessage,
  type Esp32ProtocolState,
  type Esp32TransportChannel,
  type ProtocolId,
  type ProtocolIdentificationResult,
  type TransportCapabilities,
  type TransportConnectionMetadata,
  type TransportConnectionStatus,
  type TransportEventListener,
  type TransportRequest,
  type TransportResponse,
} from '@kurumadiag/adapter-interface';
import type { VehicleProfile } from '@kurumadiag/vehicle-data';
import { SimulatedTransport } from './SimulatedTransport';
import type {
  FaultInjectionConfig,
  SimulatedDtcSeed,
  SimulationScenarioId,
  SimulatorOptions,
} from './types';

export type MockEsp32FailureScenario =
  | 'none'
  | 'connection_failure'
  | 'handshake_timeout'
  | 'unsupported_protocol_version'
  | 'malformed_json'
  | 'invalid_protocol_envelope'
  | 'invalid_utf8'
  | 'adapter_info_failure'
  | 'capability_discovery_failure'
  | 'diagnostic_timeout'
  | 'delayed_response'
  | 'late_response'
  | 'unexpected_disconnect';

export type MockEsp32ConnectionStage =
  | 'disconnected'
  | 'connecting'
  | 'handshaking'
  | 'discovering_capabilities'
  | 'ready'
  | 'disconnecting'
  | 'error';

export interface MockEsp32WireTraceEntry {
  direction: 'host_to_esp32' | 'esp32_to_host';
  channel: Esp32TransportChannel;
  rawFrame: string;
  parsedType?: string;
  correlationId?: string;
  accepted: boolean;
  anomaly?: string;
  errorCode?: string;
  timestamp: string;
}

export interface MockEsp32TransportOptions extends SimulatorOptions {
  framingChannel?: Esp32TransportChannel;
  controlTimeoutMs?: number;
  expirationCheckIntervalMs?: number;
  delayedResponseMs?: number;
  lateResponseDelayMs?: number;
  failureScenario?: MockEsp32FailureScenario;
  now?: () => number;
  clientName?: string;
  clientVersion?: string;
  supportedProtocolVersions?: string[];
  peerSupportedProtocolVersions?: string[];
}

const MOCK_ESP32_ADAPTER_ID = 'mock-esp32-bridge-sim';
const MOCK_ESP32_ADAPTER_NAME = 'KurumaDiag Mock ESP32 Bridge (Simulated)';
const MOCK_ESP32_FIRMWARE_VERSION = 'MOCK-ESP32-1.0.0';
const MOCK_ESP32_HARDWARE_REVISION = 'SOFTWARE-MOCK-ONLY';
const HEX_RESPONSE_REGEX = /^(?:[0-9A-F]{2}(?: [0-9A-F]{2})*)?$/;

function parseHexBytesSafe(hex: string): number[] {
  const trimmed = hex.trim();
  if (!trimmed) return [];
  return trimmed.split(/\s+/).map((token) => Number.parseInt(token, 16));
}

interface PendingControlWaiter {
  correlationId: string;
  generation: number;
  expectedKind: 'handshake' | 'adapter_info' | 'capabilities' | 'connected' | 'disconnected' | 'status_update' | 'heartbeat_ack';
  resolve: (msg: Esp32ProtocolMessage) => void;
  reject: (err: AdapterError) => void;
}

interface PendingDiagnosticWaiter {
  wireRequestId: string;
  callerRequestId: string;
  generation: number;
  rawCommand: string;
  startedAtMs: number;
  expiresAtMs: number;
  abortController: AbortController;
  cleanupSignal: () => void;
  resolve: (res: TransportResponse) => void;
  reject: (err: AdapterError) => void;
}

interface ActiveConnectAttempt {
  epoch: number;
  generation: number;
  cancelled: boolean;
  superseded: boolean;
  cancelReason?: string;
}

/**
 * Software-only Mock ESP32 Transport implementing DiagnosticTransport.
 *
 * All communication between the host session (`Esp32ProtocolSession`) and the simulated
 * ESP32 bridge peer passes strictly through the versioned ESP32 JSON protocol envelopes,
 * framing codecs (`SerialJsonFrameDecoder` / WebSocket codecs), schema parsers, and
 * context-aware safety validation. Raw OBD-II hex generation is delegated to an internal
 * `SimulatedTransport` ECU responder.
 *
 * This module does NOT implement physical ESP32 firmware, Web Serial drivers, WebSocket
 * hardware drivers, or vehicle bus compatibility.
 */
export class MockEsp32Transport implements DiagnosticTransport {
  private readonly backingTransport: SimulatedTransport;
  private readonly framingChannel: Esp32TransportChannel;
  private readonly controlTimeoutMs: number;
  private readonly expirationCheckIntervalMs: number;
  private readonly now: () => number;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly hostPreferredVersions: string[];
  private readonly peerSupportedVersions: string[];

  private delayedResponseMs: number;
  private lateResponseDelayMs: number;
  private failureScenario: MockEsp32FailureScenario;
  private simulatedProtocolOverride?: string;

  private session: Esp32ProtocolSession;
  private sessionSequenceFloor = 0;
  private hostDecoder: SerialJsonFrameDecoder;
  private peerDecoder: SerialJsonFrameDecoder;

  private status: TransportConnectionStatus = 'disconnected';
  private detailedStage: MockEsp32ConnectionStage = 'disconnected';
  private connectionEpoch = 0;
  private lifecycleGeneration = 0;
  private activeConnectAttempt: ActiveConnectAttempt | null = null;
  private pendingBackingCleanup: Promise<void> | null = null;
  private connectedAt?: string;
  private startedAtMs: number;
  private peerMessageSeq = 0;
  private disposed = false;

  private listeners = new Set<TransportEventListener>();
  private stageListeners = new Set<(stage: MockEsp32ConnectionStage) => void>();
  private wireTrace: MockEsp32WireTraceEntry[] = [];
  private lateResponsesRejected = 0;
  private expirationTicksRun = 0;
  private expiredOperationCount = 0;

  private expirationTimer: ReturnType<typeof setInterval> | null = null;
  private pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private pendingControlWaiters = new Map<string, PendingControlWaiter>();
  private pendingDiagnosticWaiter: PendingDiagnosticWaiter | null = null;

  constructor(options: MockEsp32TransportOptions) {
    this.now = options.now ?? (() => Date.now());
    this.startedAtMs = this.now();
    this.framingChannel = options.framingChannel ?? 'web_serial';
    this.controlTimeoutMs = options.controlTimeoutMs ?? 5000;
    this.expirationCheckIntervalMs = Math.max(5, options.expirationCheckIntervalMs ?? 100);
    this.delayedResponseMs = options.delayedResponseMs ?? 200;
    this.lateResponseDelayMs = options.lateResponseDelayMs ?? 40;
    this.failureScenario = options.failureScenario ?? 'none';
    this.simulatedProtocolOverride = options.simulatedProtocol;
    this.clientName = options.clientName ?? 'KurumaDiag';
    this.clientVersion = options.clientVersion ?? '0.1.0';
    this.hostPreferredVersions = options.supportedProtocolVersions ?? [ESP32_PROTOCOL_VERSION];
    this.peerSupportedVersions = options.peerSupportedProtocolVersions ?? [ESP32_PROTOCOL_VERSION];

    this.backingTransport = new SimulatedTransport({
      ...options,
      latencyMs: options.latencyMs ?? 15,
    });

    this.session = this.createFreshSession();
    this.hostDecoder = new SerialJsonFrameDecoder({
      safetyContext: { adapterKind: 'simulated', isSimulated: true },
    });
    this.peerDecoder = new SerialJsonFrameDecoder({
      safetyContext: { adapterKind: 'simulated', isSimulated: true },
    });
  }

  private createFreshSession(): Esp32ProtocolSession {
    if (this.session) {
      this.sessionSequenceFloor = Math.max(
        this.sessionSequenceFloor,
        this.session.getSequenceCounter()
      );
    }
    return new Esp32ProtocolSession({
      now: this.now,
      controlTimeoutMs: this.controlTimeoutMs,
      safetyContext: { adapterKind: 'simulated', isSimulated: true },
      initialSequence: this.sessionSequenceFloor,
    });
  }

  public getMetadata(): TransportConnectionMetadata {
    return {
      transportId: MOCK_ESP32_ADAPTER_ID,
      transportType: 'simulated',
      adapterKind: 'simulated',
      adapterName: MOCK_ESP32_ADAPTER_NAME,
      firmwareVersion: MOCK_ESP32_FIRMWARE_VERSION,
      connectionEpoch: this.connectionEpoch,
      connectedAt: this.connectedAt,
      isSimulated: true,
    };
  }

  public getCapabilities(): TransportCapabilities {
    return {
      transportType: 'simulated',
      adapterKind: 'simulated',
      requiresSerializedQueue: true,
      supportsCancellation: true,
      supportsTimeout: true,
      supportedProtocols: [...ESP32_CONCRETE_PROTOCOLS],
      maxConcurrentRequests: 1,
      browserApiRequirement: 'none',
      notes:
        'Software-only Mock ESP32 Bridge over simulated ESP32 JSON protocol; does not connect to physical hardware.',
    };
  }

  public getStatus(): TransportConnectionStatus {
    return this.status;
  }

  public getDetailedStage(): MockEsp32ConnectionStage {
    return this.detailedStage;
  }

  public onDetailedStageChange(
    listener: (stage: MockEsp32ConnectionStage) => void
  ): () => void {
    this.stageListeners.add(listener);
    return () => {
      this.stageListeners.delete(listener);
    };
  }

  public onEvent(listener: TransportEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getProtocolSession(): Esp32ProtocolSession {
    return this.session;
  }

  public getWireTrace(): MockEsp32WireTraceEntry[] {
    return [...this.wireTrace];
  }

  public clearWireTrace(): void {
    this.wireTrace = [];
  }

  public getLateResponsesRejected(): number {
    return this.lateResponsesRejected;
  }

  public getExpirationStats(): {
    activeScheduler: boolean;
    ticksRun: number;
    expiredOperationCount: number;
  } {
    return {
      activeScheduler: this.expirationTimer !== null,
      ticksRun: this.expirationTicksRun,
      expiredOperationCount: this.expiredOperationCount,
    };
  }

  public hasActiveExpirationScheduler(): boolean {
    return this.expirationTimer !== null;
  }

  public getPendingTimerCount(): number {
    return this.pendingTimers.size;
  }

  public getPendingControlWaiterCount(): number {
    return this.pendingControlWaiters.size;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public setFailureScenario(scenario: MockEsp32FailureScenario): void {
    this.failureScenario = scenario;
  }

  public getFailureScenario(): MockEsp32FailureScenario {
    return this.failureScenario;
  }

  public setDelayedResponseMs(ms: number): void {
    this.delayedResponseMs = Math.max(0, ms);
  }

  public setLateResponseDelayMs(ms: number): void {
    this.lateResponseDelayMs = Math.max(1, ms);
  }

  // --- Simulator state delegates (preserves SimulatedTransport behavior) ---

  public setVehicleProfile(profile: VehicleProfile): void {
    this.backingTransport.setVehicleProfile(profile);
  }

  public getVehicleProfile(): VehicleProfile {
    return this.backingTransport.getVehicleProfile();
  }

  public setSimulatedProtocol(protocol?: string): void {
    this.simulatedProtocolOverride = protocol;
    this.backingTransport.setSimulatedProtocol(protocol);
  }

  public setScenario(scenario: SimulationScenarioId): void {
    this.backingTransport.setScenario(scenario);
  }

  public getScenario(): SimulationScenarioId {
    return this.backingTransport.getScenario();
  }

  public getActiveDtcs(): SimulatedDtcSeed[] {
    return this.backingTransport.getActiveDtcs();
  }

  public setSimulatedDtcs(
    dtcs: SimulatedDtcSeed[],
    freezeFrameTriggerDtc?: string | null
  ): void {
    this.backingTransport.setSimulatedDtcs(dtcs, freezeFrameTriggerDtc);
  }

  public setFreezeFrameTriggerDtc(triggerDtc: string | null | undefined): void {
    this.backingTransport.setFreezeFrameTriggerDtc(triggerDtc);
  }

  public setFaultInjection(partial: Partial<FaultInjectionConfig>): void {
    this.backingTransport.setFaultInjection(partial);
  }

  public getFaultInjection(): FaultInjectionConfig {
    return this.backingTransport.getFaultInjection();
  }

  public resetScenarioDtcs(): void {
    this.backingTransport.resetScenarioDtcs();
  }

  private emit(event: AdapterEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private setDetailedStage(next: MockEsp32ConnectionStage): void {
    if (this.detailedStage === next) return;
    this.detailedStage = next;
    for (const listener of this.stageListeners) {
      listener(next);
    }
  }

  private setStatus(
    next: TransportConnectionStatus,
    error?: AdapterError | null
  ): void {
    this.status = next;
    this.emit({
      type: 'transport_status_changed',
      status: next,
      connectionEpoch: this.connectionEpoch,
      timestamp: this.nowIso(),
      error: error ?? null,
    });
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  private nextPeerMessageId(prefix: string): string {
    this.peerMessageSeq += 1;
    return `esp32-${prefix}-${this.peerMessageSeq}`;
  }

  private scheduleTimer(
    callback: () => void,
    delayMs: number,
    expectedGeneration: number = this.lifecycleGeneration
  ): ReturnType<typeof setTimeout> {
    const handle = setTimeout(() => {
      this.pendingTimers.delete(handle);
      if (this.disposed || expectedGeneration !== this.lifecycleGeneration) {
        return;
      }
      callback();
    }, Math.max(0, delayMs));
    this.pendingTimers.add(handle);
    return handle;
  }

  private clearAllPendingTimers(): void {
    for (const handle of this.pendingTimers) {
      clearTimeout(handle);
    }
    this.pendingTimers.clear();
  }

  private rejectWaitersBeforeGeneration(
    minActiveGeneration: number,
    error: AdapterError
  ): void {
    for (const [id, waiter] of this.pendingControlWaiters.entries()) {
      if (waiter.generation < minActiveGeneration) {
        this.pendingControlWaiters.delete(id);
        waiter.reject(error);
      }
    }
    if (
      this.pendingDiagnosticWaiter &&
      this.pendingDiagnosticWaiter.generation < minActiveGeneration
    ) {
      const waiter = this.pendingDiagnosticWaiter;
      this.pendingDiagnosticWaiter = null;
      waiter.cleanupSignal();
      waiter.abortController.abort();
      waiter.reject(error);
    }
  }

  private rejectWaitersForGeneration(
    targetGeneration: number,
    error: AdapterError
  ): void {
    for (const [id, waiter] of this.pendingControlWaiters.entries()) {
      if (waiter.generation === targetGeneration) {
        this.pendingControlWaiters.delete(id);
        waiter.reject(error);
      }
    }
    if (
      this.pendingDiagnosticWaiter &&
      this.pendingDiagnosticWaiter.generation === targetGeneration
    ) {
      const waiter = this.pendingDiagnosticWaiter;
      this.pendingDiagnosticWaiter = null;
      waiter.cleanupSignal();
      waiter.abortController.abort();
      waiter.reject(error);
    }
  }

  private startExpirationScheduler(): void {
    this.stopExpirationScheduler();
    this.expirationTimer = setInterval(() => {
      this.runExpirationTick();
    }, this.expirationCheckIntervalMs);
  }

  private stopExpirationScheduler(): void {
    if (this.expirationTimer !== null) {
      clearInterval(this.expirationTimer);
      this.expirationTimer = null;
    }
  }

  /**
   * Executes one deterministic expiration pass on pending ESP32 control and diagnostic
   * operations. Invoked automatically by the single active scheduler while connected/connecting.
   */
  public runExpirationTick(): void {
    this.expirationTicksRun += 1;
    const nowMs = this.now();
    const expiredControls = this.session.expirePendingOperations(nowMs);

    for (const item of expiredControls) {
      this.expiredOperationCount += 1;
      const waiter = this.pendingControlWaiters.get(item.correlationId);
      if (waiter) {
        this.pendingControlWaiters.delete(item.correlationId);
        waiter.reject(mapEsp32ErrorToAdapterError(item.error));
      }
    }

    if (
      this.pendingDiagnosticWaiter &&
      nowMs >= this.pendingDiagnosticWaiter.expiresAtMs
    ) {
      const waiter = this.pendingDiagnosticWaiter;
      this.expiredOperationCount += 1;
      const elapsedMs = Math.max(1, nowMs - waiter.startedAtMs);
      const timeoutEnvelope: Esp32MessageByType<'request_timeout'> = {
        protocolVersion:
          this.session.getNegotiatedProtocolVersion() ?? ESP32_PROTOCOL_VERSION,
        type: 'request_timeout',
        messageId: this.nextPeerMessageId('to'),
        correlationId: waiter.wireRequestId,
        timestamp: this.nowIso(),
        payload: {
          requestId: waiter.wireRequestId,
          timeoutMs: Math.max(100, waiter.expiresAtMs - waiter.startedAtMs),
          elapsedMs,
        },
        error: createEsp32ProtocolError(
          'REQUEST_TIMEOUT',
          `ESP32 diagnostic request "${waiter.wireRequestId}" timed out after ${elapsedMs}ms.`
        ),
      };
      this.deliverPeerEnvelopeToHost(timeoutEnvelope);
    }
  }

  private buildSimulatedHardwareCapabilities(): Esp32HardwareCapabilities {
    return {
      adapterId: MOCK_ESP32_ADAPTER_ID,
      adapterName: MOCK_ESP32_ADAPTER_NAME,
      adapterKind: 'simulated',
      firmwareVersion: MOCK_ESP32_FIRMWARE_VERSION,
      hardwareRevision: MOCK_ESP32_HARDWARE_REVISION,
      canSupported: true,
      klineHardwareAvailable: true,
      transceiverPresent: true,
      electricalProtectionDeclared: false,
      supportedProtocols: [...ESP32_CONCRETE_PROTOCOLS],
      supportedServices: ['01', '02', '03', '04', '07', '09', '0A'],
      supportedTransports: ['web_serial', 'websocket_wifi'],
      supportsCancellation: true,
      supportsHeartbeat: true,
      maxMessageBytes: ESP32_DEFAULT_MAX_MESSAGE_BYTES,
      maxConcurrentRequests: 1,
      notes:
        'Software-only Mock ESP32 Transport for development and testing. Does NOT communicate with physical hardware.',
    };
  }

  private buildSimulatedProtocolState(): Esp32ProtocolState {
    const fault = this.backingTransport.getFaultInjection();
    if (fault.forceProtocolUnknown) {
      return {
        hardwareCapabilities: [...ESP32_CONCRETE_PROTOCOLS],
        configuredProtocol: 'unknown',
        activeProtocol: 'unknown',
        protocolSource: 'unverified',
        verificationStatus: 'unverified',
        evidenceNote: 'Simulated unknown protocol state: no silent CAN fallback.',
      };
    }

    const backingStatus = this.backingTransport.getStatus();
    if (backingStatus !== 'connected') {
      return {
        hardwareCapabilities: [...ESP32_CONCRETE_PROTOCOLS],
        configuredProtocol: 'unknown',
        activeProtocol: 'unknown',
        protocolSource: 'unverified',
        verificationStatus: 'unverified',
        evidenceNote: 'Mock ESP32 link is not connected yet.',
      };
    }

    const profile = this.backingTransport.getVehicleProfile();
    const rawCandidate =
      this.simulatedProtocolOverride ??
      profile.capabilities.supportedProtocols[0] ??
      'Unknown';
    const mapped = mapProtocolLabelToId(rawCandidate);
    const activeProtocol: ProtocolId = mapped;

    if (activeProtocol === 'unknown') {
      return {
        hardwareCapabilities: [...ESP32_CONCRETE_PROTOCOLS],
        configuredProtocol: 'unknown',
        activeProtocol: 'unknown',
        protocolSource: 'unverified',
        verificationStatus: 'unverified',
        evidenceNote: 'Mock ESP32 has no simulated active protocol configured.',
      };
    }

    return {
      hardwareCapabilities: [...ESP32_CONCRETE_PROTOCOLS],
      configuredProtocol: activeProtocol,
      activeProtocol,
      protocolSource: 'simulated_mock',
      verificationStatus: 'simulated',
      evidenceNote:
        'Simulated Mock ESP32 protocol state (software simulation only, not physical vehicle bus verification).',
      verifiedAt: this.nowIso(),
    };
  }

  private encodeEnvelopeForChannel(message: Esp32ProtocolMessage): string {
    return this.framingChannel === 'web_serial'
      ? encodeSerialJsonFrame(message)
      : encodeWebSocketJsonFrame(message);
  }

  private sendHostEnvelopeToPeer(envelope: Esp32ProtocolMessage): void {
    const wireFrame = this.encodeEnvelopeForChannel(envelope);
    this.wireTrace.push({
      direction: 'host_to_esp32',
      channel: this.framingChannel,
      rawFrame: wireFrame,
      parsedType: envelope.type,
      correlationId: envelope.correlationId,
      accepted: true,
      timestamp: this.nowIso(),
    });

    if (this.framingChannel === 'web_serial') {
      const outcomes = this.peerDecoder.push(wireFrame);
      for (const outcome of outcomes) {
        if (!outcome.ok) {
          this.deliverPeerEnvelopeToHost({
            protocolVersion:
              this.session.getNegotiatedProtocolVersion() ?? ESP32_PROTOCOL_VERSION,
            type: 'error',
            messageId: this.nextPeerMessageId('err'),
            correlationId: outcome.correlationId ?? envelope.correlationId,
            timestamp: this.nowIso(),
            payload: {
              relatedMessageId: outcome.messageId ?? envelope.messageId,
            },
            error: outcome.error,
          });
          continue;
        }
        this.handlePeerInboundMessage(outcome.message);
      }
      return;
    }

    const wsOutcome = decodeWebSocketJsonFrame(wireFrame, {
      safetyContext: { adapterKind: 'simulated', isSimulated: true },
    });
    if (!wsOutcome.ok) {
      this.deliverPeerEnvelopeToHost({
        protocolVersion:
          this.session.getNegotiatedProtocolVersion() ?? ESP32_PROTOCOL_VERSION,
        type: 'error',
        messageId: this.nextPeerMessageId('err'),
        correlationId: wsOutcome.correlationId ?? envelope.correlationId,
        timestamp: this.nowIso(),
        payload: {
          relatedMessageId: wsOutcome.messageId ?? envelope.messageId,
        },
        error: wsOutcome.error,
      });
      return;
    }
    this.handlePeerInboundMessage(wsOutcome.message);
  }

  private deliverPeerEnvelopeToHost(
    envelope: Esp32ProtocolMessage,
    expectedGeneration?: number
  ): void {
    if (
      expectedGeneration !== undefined &&
      (this.disposed || expectedGeneration !== this.lifecycleGeneration)
    ) {
      this.lateResponsesRejected += 1;
      return;
    }
    const wireFrame = this.encodeEnvelopeForChannel(envelope);
    this.deliverRawWireToHost(wireFrame);
  }

  /**
   * Simulates arrival of a peer frame (or raw wire payload) directly through the host
   * framing decoder and protocol session validator. Useful for testing late/stale frames.
   */
  public simulateLatePeerFrame(frameOrEnvelope: Esp32ProtocolMessage | string | Uint8Array): void {
    if (this.disposed) return;
    if (typeof frameOrEnvelope === 'string' || frameOrEnvelope instanceof Uint8Array) {
      this.deliverRawWireToHost(frameOrEnvelope);
      return;
    }
    this.deliverPeerEnvelopeToHost(frameOrEnvelope);
  }

  private deliverRawWireToHost(rawWire: string | Uint8Array): void {
    const displayFrame =
      typeof rawWire === 'string'
        ? rawWire
        : `[binary ${rawWire.byteLength} bytes]`;

    const outcomes =
      this.framingChannel === 'web_serial'
        ? this.hostDecoder.push(rawWire)
        : [
            decodeWebSocketJsonFrame(rawWire, {
              safetyContext: { adapterKind: 'simulated', isSimulated: true },
            }),
          ];

    for (const outcome of outcomes) {
      if (!outcome.ok) {
        this.wireTrace.push({
          direction: 'esp32_to_host',
          channel: this.framingChannel,
          rawFrame: displayFrame,
          parsedType: outcome.rawType,
          correlationId: outcome.correlationId,
          accepted: false,
          anomaly: 'parse_error',
          errorCode: outcome.error.code,
          timestamp: this.nowIso(),
        });
        this.rejectActiveWaitersFromProtocolError(
          outcome.error,
          outcome.correlationId
        );
        continue;
      }

      const dispatch = this.session.handleIncoming(outcome.message, this.now());
      this.wireTrace.push({
        direction: 'esp32_to_host',
        channel: this.framingChannel,
        rawFrame: displayFrame,
        parsedType: outcome.message.type,
        correlationId: outcome.message.correlationId,
        accepted: dispatch.accepted,
        anomaly: dispatch.accepted ? undefined : dispatch.anomaly,
        errorCode: dispatch.error?.code,
        timestamp: this.nowIso(),
      });

      this.handleHostDispatchResult(dispatch);
    }
  }

  private rejectActiveWaitersFromProtocolError(
    error: Esp32ProtocolError,
    correlationId?: string
  ): void {
    const adapterErr = mapEsp32ErrorToAdapterError(error);
    if (correlationId && this.pendingControlWaiters.has(correlationId)) {
      const waiter = this.pendingControlWaiters.get(correlationId)!;
      this.pendingControlWaiters.delete(correlationId);
      this.session.handleFramingOrParseError(error, correlationId);
      waiter.reject(adapterErr);
      return;
    }

    if (
      this.pendingDiagnosticWaiter &&
      (!correlationId ||
        correlationId === this.pendingDiagnosticWaiter.wireRequestId)
    ) {
      const waiter = this.pendingDiagnosticWaiter;
      this.pendingDiagnosticWaiter = null;
      this.session.handleFramingOrParseError(error, waiter.wireRequestId);
      waiter.cleanupSignal();
      waiter.reject(adapterErr);
      return;
    }

    if (this.pendingControlWaiters.size > 0) {
      const firstEntry = this.pendingControlWaiters.entries().next().value as
        | [string, PendingControlWaiter]
        | undefined;
      if (firstEntry) {
        this.pendingControlWaiters.delete(firstEntry[0]);
        this.session.handleFramingOrParseError(error, firstEntry[0]);
        firstEntry[1].reject(adapterErr);
      }
    }
  }

  private handleHostDispatchResult(dispatch: Esp32IncomingDispatchResult): void {
    if (!dispatch.accepted) {
      if (
        dispatch.anomaly === 'expired_correlation' ||
        dispatch.anomaly === 'duplicate_response' ||
        dispatch.anomaly === 'unknown_or_out_of_order_correlation'
      ) {
        this.lateResponsesRejected += 1;
      }
      if (
        dispatch.anomaly === 'unexpected_message_state' &&
        dispatch.correlationId &&
        this.pendingControlWaiters.has(dispatch.correlationId)
      ) {
        const waiter = this.pendingControlWaiters.get(dispatch.correlationId)!;
        this.pendingControlWaiters.delete(dispatch.correlationId);
        waiter.reject(mapEsp32ErrorToAdapterError(dispatch.error));
      }
      return;
    }

    switch (dispatch.kind) {
      case 'handshake_ack':
        // First stage of two-phase handshake; wait for protocol_version_supported
        return;

      case 'version_supported': {
        const waiter = dispatch.correlationId
          ? this.pendingControlWaiters.get(dispatch.correlationId)
          : undefined;
        if (waiter) {
          this.pendingControlWaiters.delete(dispatch.correlationId!);
          waiter.resolve(dispatch.message);
        }
        return;
      }

      case 'version_unsupported': {
        const waiter = dispatch.correlationId
          ? this.pendingControlWaiters.get(dispatch.correlationId)
          : undefined;
        if (waiter) {
          this.pendingControlWaiters.delete(dispatch.correlationId!);
          waiter.reject(
            mapEsp32ErrorToAdapterError(
              dispatch.error ??
                createEsp32ProtocolError(
                  'UNSUPPORTED_PROTOCOL_VERSION',
                  'Unsupported ESP32 protocol version.'
                )
            )
          );
        }
        return;
      }

      case 'adapter_info':
      case 'capabilities':
      case 'connected':
      case 'status_update':
      case 'heartbeat_ack': {
        const waiter = dispatch.correlationId
          ? this.pendingControlWaiters.get(dispatch.correlationId)
          : undefined;
        if (waiter) {
          this.pendingControlWaiters.delete(dispatch.correlationId!);
          waiter.resolve(dispatch.message);
        }
        return;
      }

      case 'disconnected': {
        const waiter = dispatch.correlationId
          ? this.pendingControlWaiters.get(dispatch.correlationId)
          : undefined;
        if (waiter) {
          this.pendingControlWaiters.delete(dispatch.correlationId!);
          waiter.resolve(dispatch.message);
          return;
        }
        const discPayload = (dispatch.message as Esp32MessageByType<'disconnected'>)
          .payload;
        if (!discPayload.expected) {
          this.handlePeerUnexpectedDisconnect(discPayload.reason);
        }
        return;
      }

      case 'connection_error': {
        const errMsg = dispatch.message as Esp32MessageByType<'connection_error'>;
        this.handlePeerUnexpectedDisconnect(errMsg.error.message);
        return;
      }

      case 'diagnostic_response': {
        const waiter = this.pendingDiagnosticWaiter;
        if (waiter && waiter.wireRequestId === dispatch.correlationId) {
          this.pendingDiagnosticWaiter = null;
          waiter.cleanupSignal();
          const env = dispatch.message as Esp32MessageByType<'diagnostic_response'>;
          const mapped = esp32DiagnosticResponseToTransportResponse(
            env,
            waiter.rawCommand,
            this.getMetadata()
          );
          mapped.requestId = waiter.callerRequestId;
          waiter.resolve(mapped);
        }
        return;
      }

      case 'diagnostic_cancelled': {
        const waiter = this.pendingDiagnosticWaiter;
        if (waiter && waiter.wireRequestId === dispatch.correlationId) {
          this.pendingDiagnosticWaiter = null;
          waiter.cleanupSignal();
          waiter.reject(
            new AdapterError(
              'CANCELLED',
              (dispatch.message as Esp32MessageByType<'diagnostic_cancelled'>)
                .payload.reason,
              { category: 'transport', recoverable: true }
            )
          );
        }
        return;
      }

      case 'request_timeout': {
        const waiter = this.pendingDiagnosticWaiter;
        if (waiter && waiter.wireRequestId === dispatch.correlationId) {
          this.pendingDiagnosticWaiter = null;
          waiter.cleanupSignal();
          const env = dispatch.message as Esp32MessageByType<'request_timeout'>;
          waiter.resolve({
            requestId: waiter.callerRequestId,
            rawRequest: waiter.rawCommand,
            rawResponse: '',
            timestamp: env.timestamp,
            durationMs: env.payload.elapsedMs,
            transportSuccess: false,
            ecuClassification: 'not_applicable',
            metadata: this.getMetadata(),
            error: {
              code: 'TIMEOUT',
              category: 'transport',
              message: env.error.message,
              recoverable: true,
            },
          });
        }
        return;
      }

      case 'unsupported_operation':
      case 'protocol_error': {
        const err = mapEsp32ErrorToAdapterError(
          dispatch.error ??
            createEsp32ProtocolError(
              'INTERNAL_ADAPTER_FAILURE',
              'ESP32 protocol error.'
            )
        );
        if (
          dispatch.correlationId &&
          this.pendingControlWaiters.has(dispatch.correlationId)
        ) {
          const waiter = this.pendingControlWaiters.get(dispatch.correlationId)!;
          this.pendingControlWaiters.delete(dispatch.correlationId);
          waiter.reject(err);
          return;
        }
        if (
          this.pendingDiagnosticWaiter &&
          (!dispatch.correlationId ||
            dispatch.correlationId ===
              this.pendingDiagnosticWaiter.wireRequestId)
        ) {
          const waiter = this.pendingDiagnosticWaiter;
          this.pendingDiagnosticWaiter = null;
          waiter.cleanupSignal();
          waiter.reject(err);
        }
      }
    }
  }

  private handlePeerUnexpectedDisconnect(reason: string): void {
    if (this.status === 'disconnected') return;
    const activeEpoch = this.connectionEpoch;
    this.activeConnectAttempt = null;
    this.lifecycleGeneration += 1;
    this.stopExpirationScheduler();
    this.clearAllPendingTimers();
    this.connectedAt = undefined;

    if (this.pendingDiagnosticWaiter) {
      const waiter = this.pendingDiagnosticWaiter;
      this.pendingDiagnosticWaiter = null;
      waiter.cleanupSignal();
      waiter.abortController.abort();
      waiter.reject(
        new AdapterError('DISCONNECTED_DURING_REQUEST', reason, {
          category: 'transport',
          recoverable: true,
        })
      );
    }

    for (const [id, waiter] of this.pendingControlWaiters.entries()) {
      this.pendingControlWaiters.delete(id);
      waiter.reject(
        new AdapterError('DISCONNECTED_DURING_REQUEST', reason, {
          category: 'transport',
          recoverable: true,
        })
      );
    }

    void this.backingTransport.disconnect(reason).catch(() => {});
    const err = new AdapterError('DISCONNECTED_DURING_REQUEST', reason, {
      category: 'transport',
      recoverable: true,
    });
    this.setDetailedStage('error');
    this.setStatus('error', err);
    this.emit({
      type: 'unexpected_disconnect',
      connectionEpoch: activeEpoch,
      timestamp: this.nowIso(),
      reason,
    });
  }

  /**
   * Simulates an unexpected link drop from the ESP32 bridge by emitting an unsolicited
   * `disconnected` (`expected: false`) protocol envelope through the framing layer.
   */
  public simulateUnexpectedDisconnect(
    reason = 'Simulated unexpected ESP32 bridge link drop'
  ): void {
    if (this.status === 'disconnected') return;
    const envelope: Esp32MessageByType<'disconnected'> = {
      protocolVersion:
        this.session.getNegotiatedProtocolVersion() ?? ESP32_PROTOCOL_VERSION,
      type: 'disconnected',
      messageId: this.nextPeerMessageId('unexp-disc'),
      timestamp: this.nowIso(),
      payload: {
        connectionEpoch: this.connectionEpoch,
        reason,
        expected: false,
      },
    };
    this.deliverPeerEnvelopeToHost(envelope);
  }

  private injectWireCorruptionIfConfigured(): boolean {
    if (this.failureScenario === 'malformed_json') {
      const badJson =
        this.framingChannel === 'web_serial'
          ? '{"protocolVersion":"1.0.0","type":"malformed\n'
          : '{"protocolVersion":"1.0.0","type":"malformed';
      this.deliverRawWireToHost(badJson);
      return true;
    }

    if (this.failureScenario === 'invalid_protocol_envelope') {
      const badEnvelope = JSON.stringify({
        protocolVersion: ESP32_PROTOCOL_VERSION,
        type: 'diagnostic_response',
        messageId: 'bad-env-1',
        timestamp: this.nowIso(),
        // missing required correlationId + invalid payload
        payload: { unknownField: true },
      });
      this.deliverRawWireToHost(
        this.framingChannel === 'web_serial' ? `${badEnvelope}\n` : badEnvelope
      );
      return true;
    }

    if (this.failureScenario === 'invalid_utf8') {
      const badUtf8 = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d, 0x0a]);
      this.deliverRawWireToHost(badUtf8);
      return true;
    }

    return false;
  }

  private handlePeerInboundMessage(msg: Esp32ProtocolMessage): void {
    const version =
      this.session.getNegotiatedProtocolVersion() ?? ESP32_PROTOCOL_VERSION;
    const msgGeneration = this.lifecycleGeneration;

    switch (msg.type) {
      case 'hello': {
        if (this.failureScenario === 'handshake_timeout') {
          // Intentionally withhold response so expiration scheduler triggers REQUEST_TIMEOUT
          return;
        }
        if (this.injectWireCorruptionIfConfigured()) {
          return;
        }

        const effectiveSupported =
          this.failureScenario === 'unsupported_protocol_version'
            ? ['2.0.0']
            : this.peerSupportedVersions;

        const evalResult = evaluateEsp32HelloHandshake(
          msg,
          {
            adapterId: MOCK_ESP32_ADAPTER_ID,
            adapterName: MOCK_ESP32_ADAPTER_NAME,
            adapterKind: 'simulated',
            firmwareVersion: MOCK_ESP32_FIRMWARE_VERSION,
            maxMessageBytes: ESP32_DEFAULT_MAX_MESSAGE_BYTES,
            supportedProtocolVersions: effectiveSupported,
          },
          this.nowIso()
        );

        this.scheduleTimer(
          () => {
            if (!evalResult.supported) {
              this.deliverPeerEnvelopeToHost(
                evalResult.versionUnsupported,
                msgGeneration
              );
              return;
            }
            this.deliverPeerEnvelopeToHost(evalResult.helloAck, msgGeneration);
            if (this.disposed || msgGeneration !== this.lifecycleGeneration) {
              return;
            }
            this.deliverPeerEnvelopeToHost(
              evalResult.versionSupported,
              msgGeneration
            );
          },
          2,
          msgGeneration
        );
        return;
      }

      case 'get_adapter_info': {
        if (this.injectWireCorruptionIfConfigured()) {
          return;
        }
        if (this.failureScenario === 'adapter_info_failure') {
          this.scheduleTimer(
            () => {
              this.deliverPeerEnvelopeToHost(
                {
                  protocolVersion: version,
                  type: 'error',
                  messageId: this.nextPeerMessageId('info-err'),
                  correlationId: msg.correlationId,
                  timestamp: this.nowIso(),
                  payload: {
                    relatedMessageId: msg.messageId,
                    relatedType: 'get_adapter_info',
                  },
                  error: createEsp32ProtocolError(
                    'INTERNAL_ADAPTER_FAILURE',
                    'Simulated adapter_info failure on Mock ESP32 bridge.'
                  ),
                },
                msgGeneration
              );
            },
            2,
            msgGeneration
          );
          return;
        }

        this.scheduleTimer(
          () => {
            this.deliverPeerEnvelopeToHost(
              {
                protocolVersion: version,
                type: 'adapter_info',
                messageId: this.nextPeerMessageId('info'),
                correlationId: msg.correlationId,
                timestamp: this.nowIso(),
                payload: {
                  adapterId: MOCK_ESP32_ADAPTER_ID,
                  adapterName: MOCK_ESP32_ADAPTER_NAME,
                  adapterKind: 'simulated',
                  firmwareVersion: MOCK_ESP32_FIRMWARE_VERSION,
                  hardwareRevision: MOCK_ESP32_HARDWARE_REVISION,
                  transportChannel: this.framingChannel,
                  lifecycleState: 'connected',
                  protocolState: this.buildSimulatedProtocolState(),
                  isSimulated: true,
                },
              },
              msgGeneration
            );
          },
          2,
          msgGeneration
        );
        return;
      }

      case 'get_capabilities': {
        if (this.injectWireCorruptionIfConfigured()) {
          return;
        }
        if (this.failureScenario === 'capability_discovery_failure') {
          this.scheduleTimer(
            () => {
              this.deliverPeerEnvelopeToHost(
                {
                  protocolVersion: version,
                  type: 'error',
                  messageId: this.nextPeerMessageId('caps-err'),
                  correlationId: msg.correlationId,
                  timestamp: this.nowIso(),
                  payload: {
                    relatedMessageId: msg.messageId,
                    relatedType: 'get_capabilities',
                  },
                  error: createEsp32ProtocolError(
                    'HARDWARE_COMMUNICATION_FAILURE',
                    'Simulated capability discovery failure on Mock ESP32 bridge.'
                  ),
                },
                msgGeneration
              );
            },
            2,
            msgGeneration
          );
          return;
        }

        this.scheduleTimer(
          () => {
            this.deliverPeerEnvelopeToHost(
              {
                protocolVersion: version,
                type: 'capabilities',
                messageId: this.nextPeerMessageId('caps'),
                correlationId: msg.correlationId,
                timestamp: this.nowIso(),
                payload: {
                  capabilities: this.buildSimulatedHardwareCapabilities(),
                  protocolState: this.buildSimulatedProtocolState(),
                },
              },
              msgGeneration
            );
          },
          2,
          msgGeneration
        );
        return;
      }

      case 'connect': {
        this.scheduleTimer(
          () => {
            const runBackingConnect = async () => {
              if (this.pendingBackingCleanup) {
                await this.pendingBackingCleanup;
              }
              if (this.disposed || msgGeneration !== this.lifecycleGeneration) {
                return;
              }
              const meta = await this.backingTransport.connect({
                protocol: msg.payload.preferredProtocol,
                timeoutMs: msg.payload.timeoutMs,
              });
              if (this.disposed || msgGeneration !== this.lifecycleGeneration) {
                this.lateResponsesRejected += 1;
                if (
                  meta &&
                  !this.disposed &&
                  this.status === 'disconnected' &&
                  !this.activeConnectAttempt
                ) {
                  void this.backingTransport
                    .disconnect('Stale connection attempt cleanup')
                    .catch(() => {});
                }
                return;
              }
              this.deliverPeerEnvelopeToHost(
                {
                  protocolVersion: version,
                  type: 'connected',
                  messageId: this.nextPeerMessageId('conn'),
                  correlationId: msg.correlationId,
                  timestamp: this.nowIso(),
                  payload: {
                    connectionEpoch: this.connectionEpoch,
                    transportChannel: this.framingChannel,
                    lifecycleState: 'ready',
                    protocolState: this.buildSimulatedProtocolState(),
                  },
                },
                msgGeneration
              );
            };
            void runBackingConnect().catch((err) => {
              if (this.disposed || msgGeneration !== this.lifecycleGeneration) {
                return;
              }
              this.deliverPeerEnvelopeToHost(
                {
                  protocolVersion: version,
                  type: 'error',
                  messageId: this.nextPeerMessageId('conn-err'),
                  correlationId: msg.correlationId,
                  timestamp: this.nowIso(),
                  payload: {
                    relatedMessageId: msg.messageId,
                    relatedType: 'connect',
                  },
                  error: createEsp32ProtocolError(
                    'HARDWARE_COMMUNICATION_FAILURE',
                    err instanceof Error
                      ? err.message
                      : 'Mock ESP32 connect failed.'
                  ),
                },
                msgGeneration
              );
            });
          },
          2,
          msgGeneration
        );
        return;
      }

      case 'disconnect': {
        this.scheduleTimer(
          () => {
            void this.backingTransport
              .disconnect(msg.payload.reason)
              .catch(() => {})
              .finally(() => {
                if (this.disposed || msgGeneration !== this.lifecycleGeneration) {
                  return;
                }
                this.deliverPeerEnvelopeToHost(
                  {
                    protocolVersion: version,
                    type: 'disconnected',
                    messageId: this.nextPeerMessageId('disc'),
                    correlationId: msg.correlationId,
                    timestamp: this.nowIso(),
                    payload: {
                      connectionEpoch: this.connectionEpoch,
                      reason: msg.payload.reason ?? 'Client requested disconnect',
                      expected: true,
                    },
                  },
                  msgGeneration
                );
              });
          },
          2,
          msgGeneration
        );
        return;
      }

      case 'status_request': {
        this.scheduleTimer(
          () => {
            this.deliverPeerEnvelopeToHost(
              {
                protocolVersion: version,
                type: 'status_update',
                messageId: this.nextPeerMessageId('stat'),
                correlationId: msg.correlationId,
                timestamp: this.nowIso(),
                payload: {
                  lifecycleState: this.status === 'connected' ? 'ready' : 'disconnected',
                  connectionEpoch: this.connectionEpoch,
                  activeRequestId: this.pendingDiagnosticWaiter?.wireRequestId ?? null,
                  queueDepth: this.pendingDiagnosticWaiter ? 1 : 0,
                  uptimeMs: Math.max(0, Math.round(this.now() - this.startedAtMs)),
                  protocolState: this.buildSimulatedProtocolState(),
                },
              },
              msgGeneration
            );
          },
          1,
          msgGeneration
        );
        return;
      }

      case 'heartbeat': {
        this.scheduleTimer(
          () => {
            this.deliverPeerEnvelopeToHost(
              {
                protocolVersion: version,
                type: 'heartbeat_ack',
                messageId: this.nextPeerMessageId('hb'),
                correlationId: msg.correlationId,
                timestamp: this.nowIso(),
                payload: {
                  sequence: msg.payload.sequence,
                  lifecycleState: this.status === 'connected' ? 'ready' : 'disconnected',
                  uptimeMs: Math.max(0, Math.round(this.now() - this.startedAtMs)),
                },
              },
              msgGeneration
            );
          },
          1,
          msgGeneration
        );
        return;
      }

      case 'diagnostic_cancel': {
        const targetId = msg.payload.targetRequestId;
        if (
          this.pendingDiagnosticWaiter &&
          this.pendingDiagnosticWaiter.wireRequestId === targetId
        ) {
          this.pendingDiagnosticWaiter.abortController.abort();
        }
        this.scheduleTimer(
          () => {
            this.deliverPeerEnvelopeToHost(
              {
                protocolVersion: version,
                type: 'diagnostic_cancelled',
                messageId: this.nextPeerMessageId('canc'),
                correlationId: targetId,
                timestamp: this.nowIso(),
                payload: {
                  targetRequestId: targetId,
                  cancelled: true,
                  wireStopped: true,
                  reason:
                    msg.payload.reason ??
                    'Cancelled by caller before simulated response completed.',
                },
              },
              msgGeneration
            );
          },
          1,
          msgGeneration
        );
        return;
      }

      case 'diagnostic_request': {
        void this.handlePeerDiagnosticRequest(msg, msgGeneration);
      }
    }
  }

  private async handlePeerDiagnosticRequest(
    msg: Esp32MessageByType<'diagnostic_request'>,
    msgGeneration: number = this.lifecycleGeneration
  ): Promise<void> {
    const version =
      this.session.getNegotiatedProtocolVersion() ?? ESP32_PROTOCOL_VERSION;

    // Peer independently validates incoming request with mandatory safety policy
    const peerValidation = validateIncomingEsp32DiagnosticRequest(msg, {
      adapterKind: 'simulated',
      isSimulated: true,
    });
    if (!peerValidation.ok) {
      this.deliverPeerEnvelopeToHost({
        protocolVersion: version,
        type: 'unsupported_operation',
        messageId: this.nextPeerMessageId('unsup'),
        correlationId: msg.correlationId,
        timestamp: this.nowIso(),
        payload: {
          requestedCommand: msg.payload.rawHex,
          reason: peerValidation.error.message,
        },
        error: peerValidation.error,
      });
      return;
    }

    if (this.failureScenario === 'unexpected_disconnect') {
      this.scheduleTimer(
        () => {
          this.simulateUnexpectedDisconnect(
            'Simulated unexpected ESP32 disconnect during diagnostic_request'
          );
        },
        5,
        msgGeneration
      );
      return;
    }

    if (this.injectWireCorruptionIfConfigured()) {
      return;
    }

    if (this.failureScenario === 'diagnostic_timeout') {
      // Withhold response so deadline triggers request_timeout deterministically
      return;
    }

    if (this.failureScenario === 'late_response') {
      const waiter = this.pendingDiagnosticWaiter;
      const timeoutDelay = waiter
        ? Math.max(10, waiter.expiresAtMs - this.now() + 2)
        : msg.payload.timeoutMs;
      this.scheduleTimer(
        () => {
          // Send late diagnostic_response AFTER timeout has already fired and settled
          const lateEnvelope: Esp32MessageByType<'diagnostic_response'> = {
            protocolVersion: version,
            type: 'diagnostic_response',
            messageId: this.nextPeerMessageId('late'),
            correlationId: msg.correlationId,
            timestamp: this.nowIso(),
            payload: {
              requestId: msg.payload.requestId,
              rawHex: '41 0C 0B B8',
              rawBytes: [0x41, 0x0c, 0x0b, 0xb8],
              ecuSourceAddress: '7E8',
              durationMs: timeoutDelay + this.lateResponseDelayMs,
              transportStatus: 'ok',
              diagnosticStatus: 'ok',
              dataQuality: 'valid',
              protocolState: this.buildSimulatedProtocolState(),
            },
          };
          this.deliverPeerEnvelopeToHost(lateEnvelope, msgGeneration);
        },
        timeoutDelay + this.lateResponseDelayMs,
        msgGeneration
      );
      return;
    }

    if (
      this.failureScenario === 'delayed_response' &&
      this.delayedResponseMs > 0
    ) {
      await new Promise<void>((resolve) => {
        const signal = this.pendingDiagnosticWaiter?.abortController.signal;
        if (signal?.aborted) {
          resolve();
          return;
        }
        const onAbort = () => {
          resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        this.scheduleTimer(
          () => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          },
          this.delayedResponseMs,
          msgGeneration
        );
      });
    }

    if (this.disposed || msgGeneration !== this.lifecycleGeneration) {
      return;
    }

    const activeWaiter = this.pendingDiagnosticWaiter;
    if (
      !activeWaiter ||
      activeWaiter.generation !== msgGeneration ||
      activeWaiter.wireRequestId !== msg.payload.requestId ||
      activeWaiter.abortController.signal.aborted
    ) {
      return;
    }

    let backingRes: TransportResponse;
    try {
      backingRes = await this.backingTransport.send({
        requestId: msg.payload.requestId,
        mode: msg.payload.mode,
        pid: msg.payload.pid,
        frameNumber: msg.payload.frameNumber,
        rawCommand: msg.payload.rawHex,
        timeoutMs: msg.payload.timeoutMs,
        signal: activeWaiter.abortController.signal,
      });
    } catch (err) {
      if (
        this.disposed ||
        msgGeneration !== this.lifecycleGeneration ||
        (err instanceof AdapterError && err.code === 'CANCELLED')
      ) {
        return;
      }
      this.deliverPeerEnvelopeToHost(
        {
          protocolVersion: version,
          type: 'error',
          messageId: this.nextPeerMessageId('diag-err'),
          correlationId: msg.correlationId,
          timestamp: this.nowIso(),
          payload: {
            relatedMessageId: msg.messageId,
            relatedType: 'diagnostic_request',
          },
          error: createEsp32ProtocolError(
            'HARDWARE_COMMUNICATION_FAILURE',
            err instanceof Error ? err.message : 'Backing simulator error.'
          ),
        },
        msgGeneration
      );
      return;
    }

    // Re-check waiter wasn't cancelled/expired while backing simulator waited
    if (
      this.disposed ||
      msgGeneration !== this.lifecycleGeneration ||
      this.pendingDiagnosticWaiter?.wireRequestId !== msg.payload.requestId ||
      activeWaiter.abortController.signal.aborted
    ) {
      return;
    }

    if (!backingRes.transportSuccess && backingRes.error?.code === 'TIMEOUT') {
      this.deliverPeerEnvelopeToHost({
        protocolVersion: version,
        type: 'request_timeout',
        messageId: this.nextPeerMessageId('to'),
        correlationId: msg.correlationId,
        timestamp: this.nowIso(),
        payload: {
          requestId: msg.payload.requestId,
          timeoutMs: msg.payload.timeoutMs,
          elapsedMs: Math.max(1, backingRes.durationMs),
        },
        error: createEsp32ProtocolError(
          'REQUEST_TIMEOUT',
          backingRes.error.message
        ),
      });
      return;
    }

    let diagnosticStatus: DiagnosticOutcomeStatus = 'ok';
    let dataQuality: DataQuality = 'valid';
    let rawHex = backingRes.rawResponse;
    let rawBytes: number[] = [];
    let responseError: Esp32ProtocolError | undefined;

    if (backingRes.ecuClassification === 'no_data') {
      diagnosticStatus = 'no_data';
      dataQuality = 'no_data';
      rawHex = '';
      rawBytes = [];
    } else if (backingRes.ecuClassification === 'negative_ecu') {
      diagnosticStatus = 'negative_ecu';
      dataQuality = 'ecu_error';
      rawHex = HEX_RESPONSE_REGEX.test(backingRes.rawResponse)
        ? backingRes.rawResponse
        : '';
      rawBytes = parseHexBytesSafe(rawHex);
      responseError = createEsp32ProtocolError(
        'ECU_NEGATIVE_RESPONSE',
        backingRes.error?.message ??
          `ECU negative response (${backingRes.rawResponse})`
      );
    } else if (backingRes.ecuClassification === 'malformed_frame') {
      diagnosticStatus = 'malformed';
      dataQuality = 'malformed';
      rawHex = HEX_RESPONSE_REGEX.test(backingRes.rawResponse)
        ? backingRes.rawResponse
        : '';
      rawBytes = parseHexBytesSafe(rawHex);
      responseError = createEsp32ProtocolError(
        'MALFORMED_ECU_RESPONSE',
        backingRes.error?.message ??
          `Malformed ECU response (${backingRes.rawResponse})`
      );
    } else {
      rawHex = HEX_RESPONSE_REGEX.test(backingRes.rawResponse)
        ? backingRes.rawResponse
        : '';
      rawBytes = parseHexBytesSafe(rawHex);
    }

    const respEnvelope: Esp32MessageByType<'diagnostic_response'> = {
      protocolVersion: version,
      type: 'diagnostic_response',
      messageId: this.nextPeerMessageId('resp'),
      correlationId: msg.correlationId,
      timestamp: this.nowIso(),
      payload: {
        requestId: msg.payload.requestId,
        rawHex,
        rawBytes,
        ecuSourceAddress: '7E8',
        durationMs: Math.max(0, backingRes.durationMs),
        transportStatus: 'ok',
        diagnosticStatus,
        dataQuality,
        protocolState: this.buildSimulatedProtocolState(),
      },
      ...(responseError ? { error: responseError } : {}),
    };

    this.deliverPeerEnvelopeToHost(respEnvelope);
  }

  private sendControlAndAwait<T extends Esp32ProtocolMessage>(
    envelope: Esp32ProtocolMessage,
    expectedKind: PendingControlWaiter['expectedKind'],
    generation: number = this.lifecycleGeneration
  ): Promise<T> {
    const correlationId = envelope.correlationId;
    if (!correlationId) {
      return Promise.reject(
        new AdapterError(
          'TRANSPORT_ERROR',
          `Control message "${envelope.type}" missing correlationId.`
        )
      );
    }

    return new Promise<T>((resolve, reject) => {
      this.pendingControlWaiters.set(correlationId, {
        correlationId,
        generation,
        expectedKind,
        resolve: (msg) => resolve(msg as T),
        reject,
      });
      this.sendHostEnvelopeToPeer(envelope);
    });
  }

  public async connect(
    options?: AdapterConnectOptions
  ): Promise<TransportConnectionMetadata> {
    if (this.disposed) {
      throw new AdapterError(
        'NOT_CONNECTED',
        'Cannot connect MockEsp32Transport after dispose().',
        { category: 'lifecycle', recoverable: false }
      );
    }

    if (this.activeConnectAttempt) {
      this.activeConnectAttempt.superseded = true;
    }

    this.connectionEpoch += 1;
    this.lifecycleGeneration += 1;
    const connectEpoch = this.connectionEpoch;
    const connectGeneration = this.lifecycleGeneration;

    const attempt: ActiveConnectAttempt = {
      epoch: connectEpoch,
      generation: connectGeneration,
      cancelled: false,
      superseded: false,
    };
    this.activeConnectAttempt = attempt;

    this.stopExpirationScheduler();
    this.clearAllPendingTimers();
    this.rejectWaitersBeforeGeneration(
      connectGeneration,
      new AdapterError(
        'CONNECTION_FAILED',
        'Mock ESP32 connection superseded by a newer connect() attempt.',
        { category: 'transport', recoverable: true }
      )
    );
    this.hostDecoder.reset();
    this.peerDecoder.reset();
    this.session = this.createFreshSession();
    this.connectedAt = undefined;

    this.setDetailedStage('connecting');
    this.setStatus('connecting');

    if (
      this.failureScenario === 'connection_failure' ||
      this.backingTransport.getFaultInjection().forceConnectionFailure
    ) {
      const err = new AdapterError(
        'CONNECTION_FAILED',
        'Simulated Mock ESP32 transport connection failure: bridge link did not respond.',
        { category: 'transport', recoverable: true }
      );
      if (
        this.activeConnectAttempt === attempt &&
        this.lifecycleGeneration === connectGeneration &&
        !attempt.cancelled &&
        !attempt.superseded
      ) {
        this.activeConnectAttempt = null;
        this.setDetailedStage('error');
        this.setStatus('error', err);
      }
      throw err;
    }

    this.startExpirationScheduler();

    const assertAttemptActive = (): void => {
      if (this.disposed) {
        throw new AdapterError(
          'DISCONNECTED_DURING_REQUEST',
          'Mock ESP32 connection cancelled because transport was disposed.',
          { category: 'transport', recoverable: false }
        );
      }
      if (attempt.cancelled) {
        throw new AdapterError(
          'DISCONNECTED_DURING_REQUEST',
          attempt.cancelReason ?? 'Mock ESP32 connection cancelled by disconnect().',
          { category: 'transport', recoverable: true }
        );
      }
      if (
        attempt.superseded ||
        this.activeConnectAttempt !== attempt ||
        this.lifecycleGeneration !== connectGeneration ||
        this.connectionEpoch !== connectEpoch
      ) {
        throw new AdapterError(
          'CONNECTION_FAILED',
          'Mock ESP32 connection superseded by a newer lifecycle operation.',
          { category: 'transport', recoverable: true }
        );
      }
    };

    try {
      // 1. Handshake & version negotiation (`hello` -> `hello_ack` + `protocol_version_supported`)
      assertAttemptActive();
      this.setDetailedStage('handshaking');
      const helloEnvelope = this.session.createHello({
        clientName: this.clientName,
        clientVersion: this.clientVersion,
        transportChannel: this.framingChannel,
        preferredProtocolVersions: this.hostPreferredVersions,
        timeoutMs: Math.min(this.controlTimeoutMs, options?.timeoutMs ?? this.controlTimeoutMs),
        timestamp: this.nowIso(),
      });
      await this.sendControlAndAwait<Esp32MessageByType<'protocol_version_supported'>>(
        helloEnvelope,
        'handshake',
        connectGeneration
      );
      assertAttemptActive();

      // 2. Adapter info & capability discovery (`get_adapter_info` + `get_capabilities`)
      this.setDetailedStage('discovering_capabilities');
      const infoEnvelope = this.session.createGetAdapterInfoRequest({
        timeoutMs: this.controlTimeoutMs,
        timestamp: this.nowIso(),
      });
      await this.sendControlAndAwait<Esp32MessageByType<'adapter_info'>>(
        infoEnvelope,
        'adapter_info',
        connectGeneration
      );
      assertAttemptActive();

      const capsEnvelope = this.session.createGetCapabilitiesRequest({
        timeoutMs: this.controlTimeoutMs,
        timestamp: this.nowIso(),
      });
      await this.sendControlAndAwait<Esp32MessageByType<'capabilities'>>(
        capsEnvelope,
        'capabilities',
        connectGeneration
      );
      assertAttemptActive();

      // 3. Link initialization (`connect` -> `connected`)
      const preferredProtocol = options?.protocol
        ? mapProtocolLabelToId(options.protocol)
        : undefined;
      const connectEnvelope = this.session.createConnectRequest({
        preferredProtocol:
          preferredProtocol && preferredProtocol !== 'unsupported'
            ? preferredProtocol
            : undefined,
        timeoutMs: options?.timeoutMs ?? this.controlTimeoutMs,
        timestamp: this.nowIso(),
      });
      await this.sendControlAndAwait<Esp32MessageByType<'connected'>>(
        connectEnvelope,
        'connected',
        connectGeneration
      );
      assertAttemptActive();

      this.activeConnectAttempt = null;
      this.connectedAt = this.nowIso();
      this.setStatus('connected');
      return this.getMetadata();
    } catch (err) {
      const adapterErr =
        err instanceof AdapterError
          ? err
          : new AdapterError(
              'CONNECTION_FAILED',
              err instanceof Error ? err.message : 'Mock ESP32 connection failed.',
              { category: 'transport', recoverable: true }
            );

      // 1. Disposed while connecting: dispose() already finalized cleanup
      if (this.disposed) {
        throw adapterErr;
      }

      // 2. Intentional cancellation via disconnect(): preserve disconnecting/disconnected state
      if (attempt.cancelled) {
        throw new AdapterError(
          'DISCONNECTED_DURING_REQUEST',
          attempt.cancelReason ?? adapterErr.message,
          { category: 'transport', recoverable: true }
        );
      }

      // 3. Superseded by a newer connect() or lifecycle operation: do not touch newer state/timers
      if (
        attempt.superseded ||
        this.activeConnectAttempt !== attempt ||
        this.lifecycleGeneration !== connectGeneration ||
        this.connectionEpoch !== connectEpoch
      ) {
        throw adapterErr;
      }

      // 4. Genuine connection failure in the active connection attempt
      this.activeConnectAttempt = null;
      this.stopExpirationScheduler();
      this.clearAllPendingTimers();
      this.rejectWaitersForGeneration(connectGeneration, adapterErr);
      this.hostDecoder.reset();
      this.peerDecoder.reset();
      this.setDetailedStage('error');
      this.setStatus('error', adapterErr);
      throw adapterErr;
    }
  }

  public async disconnect(reason = 'Client requested disconnect'): Promise<void> {
    const cancellingInFlightConnect = this.activeConnectAttempt !== null;

    if (this.status === 'disconnected' && !cancellingInFlightConnect) {
      this.stopExpirationScheduler();
      this.clearAllPendingTimers();
      this.setDetailedStage('disconnected');
      return;
    }

    // Invalidate any active connection attempt synchronously before any await
    if (this.activeConnectAttempt) {
      this.activeConnectAttempt.cancelled = true;
      this.activeConnectAttempt.cancelReason = reason;
      this.activeConnectAttempt = null;
    }

    this.lifecycleGeneration += 1;
    const disconnectGeneration = this.lifecycleGeneration;

    this.setDetailedStage('disconnecting');
    this.setStatus('disconnecting');

    // Reject any pending diagnostic/control operations from prior generations immediately
    this.rejectWaitersBeforeGeneration(
      disconnectGeneration,
      new AdapterError('DISCONNECTED_DURING_REQUEST', reason, {
        category: 'transport',
        recoverable: true,
      })
    );

    if (
      !cancellingInFlightConnect &&
      this.session.getNegotiatedProtocolVersion() &&
      this.session.getPhase() === 'connected'
    ) {
      try {
        const discEnvelope = this.session.createDisconnectRequest(reason, {
          timeoutMs: Math.min(250, this.controlTimeoutMs),
          timestamp: this.nowIso(),
        });
        await this.sendControlAndAwait<Esp32MessageByType<'disconnected'>>(
          discEnvelope,
          'disconnected',
          disconnectGeneration
        );
      } catch {
        // Best-effort protocol teardown; always complete local cleanup
      }
    }

    // Abort cleanup if a newer connect() or dispose() took ownership while awaiting
    if (this.disposed || this.lifecycleGeneration !== disconnectGeneration) {
      return;
    }

    this.stopExpirationScheduler();
    this.clearAllPendingTimers();
    this.rejectWaitersForGeneration(
      disconnectGeneration,
      new AdapterError('DISCONNECTED_DURING_REQUEST', reason, {
        category: 'transport',
        recoverable: true,
      })
    );

    this.session.handleTransportDisconnect(reason);
    this.hostDecoder.reset();
    this.peerDecoder.reset();
    this.connectedAt = undefined;

    const cleanupPromise = this.backingTransport
      .disconnect(reason)
      .catch(() => {})
      .finally(() => {
        if (this.pendingBackingCleanup === cleanupPromise) {
          this.pendingBackingCleanup = null;
        }
      });
    this.pendingBackingCleanup = cleanupPromise;
    await cleanupPromise;

    if (this.disposed || this.lifecycleGeneration !== disconnectGeneration) {
      return;
    }

    this.setDetailedStage('disconnected');
    this.setStatus('disconnected');
  }

  /**
   * Stops all schedulers, clears pending timers/promises, clears event listeners, and
   * releases backing resources cleanly.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.activeConnectAttempt) {
      this.activeConnectAttempt.cancelled = true;
      this.activeConnectAttempt.cancelReason = 'MockEsp32Transport disposed.';
      this.activeConnectAttempt = null;
    }
    this.lifecycleGeneration += 1;
    this.stopExpirationScheduler();
    this.clearAllPendingTimers();

    if (this.pendingDiagnosticWaiter) {
      const waiter = this.pendingDiagnosticWaiter;
      this.pendingDiagnosticWaiter = null;
      waiter.cleanupSignal();
      waiter.abortController.abort();
      waiter.reject(
        new AdapterError(
          'DISCONNECTED_DURING_REQUEST',
          'MockEsp32Transport disposed.',
          { category: 'transport', recoverable: false }
        )
      );
    }

    for (const [id, waiter] of this.pendingControlWaiters.entries()) {
      this.pendingControlWaiters.delete(id);
      waiter.reject(
        new AdapterError(
          'DISCONNECTED_DURING_REQUEST',
          'MockEsp32Transport disposed.',
          { category: 'transport', recoverable: false }
        )
      );
    }

    this.session.handleTransportDisconnect('MockEsp32Transport disposed');
    this.hostDecoder.reset();
    this.peerDecoder.reset();
    void this.backingTransport.disconnect('Disposed').catch(() => {});
    this.connectedAt = undefined;
    this.status = 'disconnected';
    this.detailedStage = 'disconnected';
    this.listeners.clear();
    this.stageListeners.clear();
  }

  public async sendStatusRequest(): Promise<Esp32MessageByType<'status_update'>> {
    if (this.status !== 'connected') {
      throw new AdapterError(
        'NOT_CONNECTED',
        'Cannot request status while MockEsp32Transport is disconnected.'
      );
    }
    const envelope = this.session.createStatusRequest(true, {
      timeoutMs: this.controlTimeoutMs,
      timestamp: this.nowIso(),
    });
    return this.sendControlAndAwait<Esp32MessageByType<'status_update'>>(
      envelope,
      'status_update'
    );
  }

  public async sendHeartbeat(
    sequence: number
  ): Promise<Esp32MessageByType<'heartbeat_ack'>> {
    if (this.status !== 'connected') {
      throw new AdapterError(
        'NOT_CONNECTED',
        'Cannot send heartbeat while MockEsp32Transport is disconnected.'
      );
    }
    const envelope = this.session.createHeartbeatRequest(sequence, {
      timeoutMs: this.controlTimeoutMs,
      timestamp: this.nowIso(),
    });
    return this.sendControlAndAwait<Esp32MessageByType<'heartbeat_ack'>>(
      envelope,
      'heartbeat_ack'
    );
  }

  public async identifyProtocol(options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<ProtocolIdentificationResult> {
    if (this.status !== 'connected') {
      throw new AdapterError(
        'NOT_CONNECTED',
        'Cannot identify protocol while MockEsp32Transport is disconnected.',
        { category: 'lifecycle', recoverable: true }
      );
    }

    if (this.backingTransport.getFaultInjection().forceInitializationFailure) {
      throw new AdapterError(
        'INITIALIZATION_FAILED',
        'Simulated Mock ESP32 initialization failure during protocol identification.',
        { category: 'protocol', recoverable: true }
      );
    }

    const statusUpdate = await this.sendStatusRequest();
    const protocolState = statusUpdate.payload.protocolState;

    if (this.backingTransport.getFaultInjection().forceProtocolUnknown) {
      return createUnknownProtocolIdentification(
        [...protocolState.hardwareCapabilities],
        'Simulated unknown protocol state: no silent CAN fallback.'
      );
    }

    const probeResponse = await this.send({
      requestId: `esp32-probe-${this.connectionEpoch}`,
      mode: '01',
      pid: '00',
      rawCommand: '01 00',
      timeoutMs: Math.max(100, options?.timeoutMs ?? 1500),
      connectionEpoch: this.connectionEpoch,
      signal: options?.signal,
    });

    if (!probeResponse.transportSuccess) {
      return {
        protocolId: 'unknown',
        label: 'Unknown',
        status: 'failed',
        source: 'unverified',
        dtcFormat: 'unknown',
        rawProbeRequest: probeResponse.rawRequest,
        rawProbeResponse: probeResponse.rawResponse,
        adapterReportedCapabilities: [...protocolState.hardwareCapabilities],
        reason:
          probeResponse.error?.message ??
          'Simulated ESP32 protocol probe failed at transport layer.',
        verifiedAt: probeResponse.timestamp,
      };
    }

    this.setDetailedStage('ready');
    return esp32ProtocolStateToIdentificationResult(protocolState, {
      rawProbeRequest: probeResponse.rawRequest,
      rawProbeResponse: probeResponse.rawResponse,
    });
  }

  public async send(request: TransportRequest): Promise<TransportResponse> {
    const meta = this.getMetadata();

    if (this.disposed || this.status !== 'connected') {
      return {
        requestId: request.requestId,
        rawRequest: request.rawCommand,
        rawResponse: '',
        timestamp: this.nowIso(),
        durationMs: 0,
        transportSuccess: false,
        ecuClassification: 'not_applicable',
        metadata: meta,
        error: {
          code: 'NOT_CONNECTED',
          category: 'transport',
          message: 'Cannot send OBD-II request while MockEsp32Transport is disconnected.',
          recoverable: true,
        },
      };
    }

    if (
      request.connectionEpoch !== undefined &&
      request.connectionEpoch !== this.connectionEpoch
    ) {
      return {
        requestId: request.requestId,
        rawRequest: request.rawCommand,
        rawResponse: '',
        timestamp: this.nowIso(),
        durationMs: 0,
        transportSuccess: false,
        ecuClassification: 'not_applicable',
        metadata: meta,
        error: {
          code: 'DISCONNECTED_DURING_REQUEST',
          category: 'transport',
          message: 'Stale connection epoch rejected at MockEsp32Transport boundary.',
          recoverable: true,
        },
      };
    }

    if (request.signal?.aborted) {
      throw new AdapterError(
        'CANCELLED',
        'Mock ESP32 diagnostic request cancelled before dispatch.',
        { category: 'transport', recoverable: true }
      );
    }

    const boundedTimeoutMs = Math.max(100, Math.min(30000, request.timeoutMs ?? 2000));
    const envelope = this.session.createDiagnosticRequest(
      {
        mode: request.mode,
        pid: request.pid,
        frameNumber: request.frameNumber,
        rawCommand: request.rawCommand,
        timeoutMs: boundedTimeoutMs,
        signal: request.signal,
      },
      {
        safetyContext: { adapterKind: 'simulated', isSimulated: true },
        timestamp: this.nowIso(),
      }
    );

    const startedAtMs = this.now();
    const abortController = new AbortController();

    return new Promise<TransportResponse>((resolve, reject) => {
      const onCallerAbort = () => {
        abortController.abort();
        if (
          this.pendingDiagnosticWaiter?.wireRequestId ===
            envelope.payload.requestId &&
          this.session.getActiveDiagnostic()?.requestId ===
            envelope.payload.requestId
        ) {
          try {
            const cancelEnv = this.session.createDiagnosticCancel(
              envelope.payload.requestId,
              'Diagnostic request cancelled via AbortSignal.',
              this.nowIso()
            );
            this.sendHostEnvelopeToPeer(cancelEnv);
          } catch {
            // Best-effort cancellation frame
          }
        }
      };

      const cleanupSignal = () => {
        request.signal?.removeEventListener('abort', onCallerAbort);
      };

      request.signal?.addEventListener('abort', onCallerAbort, { once: true });

      const dispatchGeneration = this.lifecycleGeneration;
      this.pendingDiagnosticWaiter = {
        wireRequestId: envelope.payload.requestId,
        callerRequestId: request.requestId,
        generation: dispatchGeneration,
        rawCommand: request.rawCommand,
        startedAtMs,
        expiresAtMs: startedAtMs + boundedTimeoutMs,
        abortController,
        cleanupSignal,
        resolve,
        reject,
      };

      this.sendHostEnvelopeToPeer(envelope);
    });
  }
}
