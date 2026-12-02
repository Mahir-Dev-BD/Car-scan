import {
  AdapterError,
  createUnknownProtocolIdentification,
  identifySimulatedProtocol,
  mapProtocolLabelToId,
  type AdapterConnectOptions,
  type AdapterEvent,
  type DiagnosticTransport,
  type EcuResponseClassification,
  type ProtocolId,
  type ProtocolIdentificationResult,
  type TransportCapabilities,
  type TransportConnectionMetadata,
  type TransportConnectionStatus,
  type TransportEventListener,
  type TransportRequest,
  type TransportResponse,
} from '@kurumadiag/adapter-interface';
import {
  encodeDtcToBytes,
  parseRawHexFrame,
  type PidCode,
} from '@kurumadiag/diagnostic-core';
import type { VehicleProfile } from '@kurumadiag/vehicle-data';
import type {
  FaultInjectionConfig,
  SimulatedDtcSeed,
  SimulationScenarioDefinition,
  SimulationScenarioId,
  SimulatorOptions,
} from './types';

export const SIMULATION_SCENARIOS: Record<
  SimulationScenarioId,
  SimulationScenarioDefinition
> = {
  nominal_idle: {
    id: 'nominal_idle',
    label: 'Nominal Warm Idle',
    description: 'Steady warm engine idle (~760 RPM, 88°C coolant, 0 km/h, no active DTCs).',
    defaultDtcs: [],
  },
  highway_cruise: {
    id: 'highway_cruise',
    label: 'Highway Cruise (80–95 km/h)',
    description: 'Simulated steady highway load with varying throttle and engine speed.',
    defaultDtcs: [],
  },
  misfire_lean_fault: {
    id: 'misfire_lean_fault',
    label: 'Misfire & Lean Trim Fault (P0301 / P0171)',
    description:
      'Rough idle oscillation with stored P0301, pending P0171, and Mode 02 freeze-frame capture.',
    defaultDtcs: [
      { code: 'P0301', status: 'stored' },
      { code: 'P0171', status: 'pending' },
    ],
  },
  thermostat_catalyst_fault: {
    id: 'thermostat_catalyst_fault',
    label: 'Thermostat & Catalyst Fault (P0128 / P0420)',
    description:
      'Coolant temperature held below regulating threshold (~68°C) with stored P0128 and P0420.',
    defaultDtcs: [
      { code: 'P0128', status: 'stored' },
      { code: 'P0420', status: 'permanent' },
    ],
  },
};

function toHexByte(value: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(value)));
  return clamped.toString(16).toUpperCase().padStart(2, '0');
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      new AdapterError('CANCELLED', 'Simulated transport operation cancelled.', {
        category: 'transport',
        recoverable: true,
      })
    );
  }
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new AdapterError('CANCELLED', 'Simulated transport operation cancelled.', {
          category: 'transport',
          recoverable: true,
        })
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const SIMULATOR_CAPABLE_PROTOCOLS: ProtocolId[] = [
  'iso_15765_4_can_11bit_500kbps',
  'iso_15765_4_can_29bit_500kbps',
  'iso_15765_4_can_11bit_250kbps',
  'iso_15765_4_can_29bit_250kbps',
  'iso_9141_2',
  'iso_14230_4_kwp2000',
];

export class SimulatedTransport implements DiagnosticTransport {
  private vehicleProfile: VehicleProfile;
  private scenario: SimulationScenarioId;
  private latencyMs: number;
  private simulatedProtocolOverride?: string;
  private faultInjection: FaultInjectionConfig;
  private status: TransportConnectionStatus = 'disconnected';
  private connectionEpoch = 0;
  private connectedAt?: string;
  private listeners = new Set<TransportEventListener>();
  private activeDtcs: SimulatedDtcSeed[] = [];
  private freezeFrameTriggerDtc: string | null | undefined = undefined;
  private simTick = 0;
  private startTimeMs = Date.now();

  constructor(options: SimulatorOptions) {
    this.vehicleProfile = options.vehicleProfile;
    this.scenario = options.scenario ?? 'nominal_idle';
    this.latencyMs = options.latencyMs ?? 35;
    this.simulatedProtocolOverride = options.simulatedProtocol;
    this.freezeFrameTriggerDtc = options.freezeFrameTriggerDtc;
    this.faultInjection = {
      injectTimeout: false,
      injectMalformedFrame: false,
      injectEcuError: false,
      forceConnectionFailure: false,
      forceInitializationFailure: false,
      forceProtocolUnknown: false,
      faultProbability: 1,
      ...options.faultInjection,
    };
    this.resetScenarioDtcs();
  }

  public getMetadata(): TransportConnectionMetadata {
    return {
      transportId: 'sim-elm327-iso15765',
      transportType: 'simulated',
      adapterKind: 'simulated',
      adapterName: 'KurumaDiag Simulated OBD-II Interface',
      firmwareVersion: 'SIM-ELM327-v1.0',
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
      supportedProtocols: [...SIMULATOR_CAPABLE_PROTOCOLS],
      maxConcurrentRequests: 1,
      browserApiRequirement: 'none',
      notes: 'In-memory simulated transport only; never communicates with physical vehicle hardware.',
    };
  }

  public getStatus(): TransportConnectionStatus {
    return this.status;
  }

  public onEvent(listener: TransportEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: AdapterEvent): void {
    for (const listener of this.listeners) {
      listener(event);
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
      timestamp: new Date().toISOString(),
      error: error ?? null,
    });
  }

  public setVehicleProfile(profile: VehicleProfile): void {
    this.vehicleProfile = profile;
  }

  public getVehicleProfile(): VehicleProfile {
    return this.vehicleProfile;
  }

  public setSimulatedProtocol(protocol?: string): void {
    this.simulatedProtocolOverride = protocol;
  }

  public setScenario(scenario: SimulationScenarioId): void {
    this.scenario = scenario;
    this.simTick = 0;
    this.startTimeMs = Date.now();
    this.resetScenarioDtcs();
  }

  public getScenario(): SimulationScenarioId {
    return this.scenario;
  }

  public getActiveDtcs(): SimulatedDtcSeed[] {
    return [...this.activeDtcs];
  }

  public setSimulatedDtcs(
    dtcs: SimulatedDtcSeed[],
    freezeFrameTriggerDtc?: string | null
  ): void {
    this.activeDtcs = dtcs.map((d) => ({ ...d }));
    this.freezeFrameTriggerDtc = freezeFrameTriggerDtc;
  }

  public setFreezeFrameTriggerDtc(triggerDtc: string | null | undefined): void {
    this.freezeFrameTriggerDtc = triggerDtc;
  }

  public setFaultInjection(partial: Partial<FaultInjectionConfig>): void {
    this.faultInjection = { ...this.faultInjection, ...partial };
  }

  public getFaultInjection(): FaultInjectionConfig {
    return { ...this.faultInjection };
  }

  public resetScenarioDtcs(): void {
    const def = SIMULATION_SCENARIOS[this.scenario];
    const supportsMode0A =
      this.vehicleProfile.capabilities.supportedServices.includes('0A');
    this.activeDtcs = def.defaultDtcs.map((d) => ({
      code: d.code,
      status: d.status === 'permanent' && !supportsMode0A ? 'stored' : d.status,
    }));
    if (this.scenario === 'nominal_idle' || this.scenario === 'highway_cruise') {
      this.freezeFrameTriggerDtc = undefined;
    }
  }

  public async connect(
    options?: AdapterConnectOptions
  ): Promise<TransportConnectionMetadata> {
    this.connectionEpoch += 1;
    const connectEpoch = this.connectionEpoch;
    this.setStatus('connecting');

    const handshakeDelay = Math.min(this.latencyMs * 2, options?.timeoutMs ?? 5000);
    await abortableDelay(handshakeDelay);

    if (connectEpoch !== this.connectionEpoch) {
      throw new AdapterError(
        'CONNECTION_FAILED',
        'Simulated transport connection superseded by a newer attempt.',
        { category: 'transport', recoverable: true }
      );
    }

    if (this.faultInjection.forceConnectionFailure) {
      const err = new AdapterError(
        'CONNECTION_FAILED',
        'Simulated adapter connection failure: Ignition or CAN bus handshake did not respond.',
        { rawResponse: 'UNABLE TO CONNECT', recoverable: true, category: 'transport' }
      );
      this.setStatus('error', err);
      throw err;
    }

    this.startTimeMs = Date.now();
    this.connectedAt = new Date().toISOString();
    this.setStatus('connected');
    return this.getMetadata();
  }

  public async disconnect(_reason = 'Client requested disconnect'): Promise<void> {
    if (this.status === 'disconnected') return;
    this.setStatus('disconnecting');
    await abortableDelay(Math.min(15, this.latencyMs));
    this.connectedAt = undefined;
    this.setStatus('disconnected');
  }

  public simulateUnexpectedDisconnect(
    reason = 'Simulated unexpected adapter link drop'
  ): void {
    if (this.status === 'disconnected') return;
    const activeEpoch = this.connectionEpoch;
    this.connectedAt = undefined;
    const err = new AdapterError('DISCONNECTED_DURING_REQUEST', reason, {
      category: 'transport',
      recoverable: true,
    });
    this.setStatus('error', err);
    this.emit({
      type: 'unexpected_disconnect',
      connectionEpoch: activeEpoch,
      timestamp: new Date().toISOString(),
      reason,
    });
  }

  public async identifyProtocol(options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<ProtocolIdentificationResult> {
    if (this.status !== 'connected') {
      throw new AdapterError(
        'NOT_CONNECTED',
        'Cannot identify protocol while simulated transport is disconnected.',
        { category: 'lifecycle', recoverable: true }
      );
    }

    if (this.faultInjection.forceInitializationFailure) {
      throw new AdapterError(
        'INITIALIZATION_FAILED',
        'Simulated adapter initialization failure during protocol negotiation.',
        { category: 'protocol', recoverable: true }
      );
    }

    const caps = this.getCapabilities().supportedProtocols;
    if (this.faultInjection.forceProtocolUnknown) {
      return createUnknownProtocolIdentification(
        caps,
        'Simulated unknown protocol state: no silent CAN fallback.'
      );
    }

    const probeResponse = await this.send({
      requestId: `probe-${this.connectionEpoch}`,
      mode: '01',
      pid: '00',
      rawCommand: '01 00',
      timeoutMs: options?.timeoutMs ?? 1500,
      connectionEpoch: this.connectionEpoch,
      signal: options?.signal,
    });

    // Simulator explicitly models a simulated link-layer protocol (never claimed as physical ECU verification).
    // A Mode 01 PID 00 frame checks simulated responder reachability, not physical bus framing.
    const configuredProtocol =
      this.simulatedProtocolOverride ??
      this.vehicleProfile.capabilities.supportedProtocols[0] ??
      'Unknown';
    const mappedCandidate = mapProtocolLabelToId(configuredProtocol);

    return identifySimulatedProtocol({
      simulatedProtocol:
        mappedCandidate === 'unsupported' ? configuredProtocol : mappedCandidate,
      rawProbeRequest: probeResponse.rawRequest,
      rawProbeResponse: probeResponse.rawResponse,
      transportSuccess: probeResponse.transportSuccess,
      adapterReportedCapabilities: caps,
      verifiedAt: probeResponse.timestamp,
    });
  }

  private shouldTriggerFault(enabled: boolean): boolean {
    if (!enabled) return false;
    const prob = this.faultInjection.faultProbability ?? 1;
    return prob >= 1 ? true : Math.random() <= prob;
  }

  public async send(request: TransportRequest): Promise<TransportResponse> {
    const started = Date.now();
    const meta = this.getMetadata();

    if (this.status !== 'connected') {
      return {
        requestId: request.requestId,
        rawRequest: request.rawCommand,
        rawResponse: '',
        timestamp: new Date().toISOString(),
        durationMs: 0,
        transportSuccess: false,
        ecuClassification: 'not_applicable',
        metadata: meta,
        error: {
          code: 'NOT_CONNECTED',
          category: 'transport',
          message: 'Cannot send OBD-II request while transport is disconnected.',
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
        timestamp: new Date().toISOString(),
        durationMs: 0,
        transportSuccess: false,
        ecuClassification: 'not_applicable',
        metadata: meta,
        error: {
          code: 'DISCONNECTED_DURING_REQUEST',
          category: 'transport',
          message: 'Stale connection epoch rejected at transport boundary.',
          recoverable: true,
        },
      };
    }

    const timeoutLimit = request.timeoutMs ?? 2000;

    if (
      this.shouldTriggerFault(this.faultInjection.injectTimeout) ||
      timeoutLimit < this.latencyMs
    ) {
      await abortableDelay(
        Math.min(timeoutLimit, Math.max(25, this.latencyMs)),
        request.signal
      );
      return {
        requestId: request.requestId,
        rawRequest: request.rawCommand,
        rawResponse: '',
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - started,
        transportSuccess: false,
        ecuClassification: 'not_applicable',
        metadata: meta,
        error: {
          code: 'TIMEOUT',
          category: 'transport',
          message: `Simulated communication timeout after ${timeoutLimit}ms waiting for ${request.rawCommand}`,
          recoverable: true,
        },
      };
    }

    await abortableDelay(this.latencyMs, request.signal);
    this.simTick += 1;

    if (this.shouldTriggerFault(this.faultInjection.injectMalformedFrame)) {
      const malformedSamples = [
        `41 ${request.pid ?? '0C'} ZZ`,
        `41 ${request.pid ?? '0C'}`,
        `4F ${request.pid ?? '00'} 1A`,
      ];
      const rawHex = malformedSamples[this.simTick % malformedSamples.length];
      return {
        requestId: request.requestId,
        rawRequest: request.rawCommand,
        rawResponse: rawHex,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - started,
        transportSuccess: true,
        ecuClassification: 'malformed_frame',
        metadata: meta,
        error: {
          code: 'MALFORMED_RESPONSE',
          category: 'validation',
          message: `Simulated malformed frame received: ${rawHex}`,
          recoverable: true,
        },
      };
    }

    if (this.shouldTriggerFault(this.faultInjection.injectEcuError)) {
      const rawHex = `7F ${request.mode} 22`;
      return {
        requestId: request.requestId,
        rawRequest: request.rawCommand,
        rawResponse: rawHex,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - started,
        transportSuccess: true,
        ecuClassification: 'negative_ecu',
        metadata: meta,
        error: {
          code: 'ECU_ERROR',
          category: 'ecu',
          message: `Simulated ECU conditions-not-correct negative response (${rawHex})`,
          recoverable: true,
        },
      };
    }

    const rawHex = this.buildRawResponseHex(request);
    const parsed = parseRawHexFrame(rawHex);
    const ecuClassification: EcuResponseClassification =
      parsed.quality === 'no_data'
        ? 'no_data'
        : rawHex.startsWith('7F')
        ? 'negative_ecu'
        : parsed.ok
        ? 'positive'
        : 'malformed_frame';

    return {
      requestId: request.requestId,
      rawRequest: request.rawCommand,
      rawResponse: rawHex,
      timestamp: new Date().toISOString(),
      durationMs: Date.now() - started,
      transportSuccess: true,
      ecuClassification,
      metadata: meta,
      ...(ecuClassification === 'negative_ecu'
        ? {
            error: {
              code: 'ECU_ERROR',
              category: 'ecu',
              message: `ECU negative response (${rawHex})`,
              recoverable: true,
            },
          }
        : {}),
    };
  }

  private buildRawResponseHex(request: TransportRequest): string {
    const { capabilities } = this.vehicleProfile;

    if (!capabilities.supportedServices.includes(request.mode)) {
      return `7F ${request.mode} 11`;
    }

    switch (request.mode) {
      case '01':
        return this.buildMode01Hex((request.pid ?? '00').toUpperCase() as PidCode);
      case '02':
        return this.buildMode02Hex(
          (request.pid ?? '0C').toUpperCase(),
          request.frameNumber ?? 0
        );
      case '03':
        return this.buildDtcHex('43', 'stored');
      case '07':
        return this.buildDtcHex('47', 'pending');
      case '0A':
        return this.buildDtcHex('4A', 'permanent');
      case '04':
        this.activeDtcs = this.activeDtcs.filter((d) => d.status === 'permanent');
        return '44';
      case '09':
        return this.buildMode09Hex(request.pid ?? '02');
      default:
        return `7F ${request.mode} 11`;
    }
  }

  private samplePhysicsState(): Record<PidCode, number> {
    const t = (Date.now() - this.startTimeMs) / 1000 + this.simTick * 0.35;
    const waveA = Math.sin(t * 1.4);
    const waveB = Math.cos(t * 0.8);

    switch (this.scenario) {
      case 'highway_cruise':
        return {
          '00': 0,
          '01': 0,
          '0C': 2320 + waveA * 180 + waveB * 65,
          '0D': Math.round(86 + waveB * 6),
          '05': Math.round(89 + waveA * 1.5),
          '11': Number((27.5 + waveA * 4.2).toFixed(1)),
          '0F': Math.round(29 + waveB * 1.5),
          '04': Number((46.0 + waveA * 7.5).toFixed(1)),
          '0B': Math.round(68 + waveA * 8),
          '10': Number((24.8 + waveA * 3.4).toFixed(2)),
        };
      case 'misfire_lean_fault':
        return {
          '00': 0,
          '01': 0,
          '0C': 735 + waveA * 78 + Math.sin(t * 4.5) * 32,
          '0D': 0,
          '05': Math.round(87 + waveB * 1),
          '11': Number((15.2 + waveA * 1.8).toFixed(1)),
          '0F': Math.round(35 + waveB * 1),
          '04': Number((31.5 + waveA * 4.5).toFixed(1)),
          '0B': Math.round(41 + waveA * 5),
          '10': Number((4.1 + waveA * 0.6).toFixed(2)),
        };
      case 'thermostat_catalyst_fault':
        return {
          '00': 0,
          '01': 0,
          '0C': 1420 + waveA * 140,
          '0D': Math.round(44 + waveB * 5),
          '05': Math.round(67 + waveA * 1.5),
          '11': Number((21.0 + waveA * 3.0).toFixed(1)),
          '0F': Math.round(31 + waveB * 1),
          '04': Number((38.0 + waveA * 5.0).toFixed(1)),
          '0B': Math.round(54 + waveA * 4),
          '10': Number((13.4 + waveA * 1.9).toFixed(2)),
        };
      case 'nominal_idle':
      default:
        return {
          '00': 0,
          '01': 0,
          '0C': 760 + waveA * 22 + waveB * 10,
          '0D': 0,
          '05': Math.round(88 + waveB * 1),
          '11': Number((13.3 + waveA * 0.8).toFixed(1)),
          '0F': Math.round(32 + waveB * 1),
          '04': Number((22.4 + waveA * 1.6).toFixed(1)),
          '0B': Math.round(33 + waveA * 2),
          '10': Number((3.45 + waveA * 0.25).toFixed(2)),
        };
    }
  }

  private encodePidDataBytes(pid: PidCode, value: number): string[] {
    switch (pid) {
      case '04':
      case '11': {
        const a = Math.round((value * 255) / 100);
        return [toHexByte(a)];
      }
      case '05':
      case '0F': {
        const a = Math.round(value + 40);
        return [toHexByte(a)];
      }
      case '0B':
      case '0D': {
        return [toHexByte(value)];
      }
      case '0C': {
        const scaled = Math.max(0, Math.round(value * 4));
        const a = (scaled >> 8) & 0xff;
        const b = scaled & 0xff;
        return [toHexByte(a), toHexByte(b)];
      }
      case '10': {
        const scaled = Math.max(0, Math.round(value * 100));
        const a = (scaled >> 8) & 0xff;
        const b = scaled & 0xff;
        return [toHexByte(a), toHexByte(b)];
      }
      case '01': {
        const storedCount = this.activeDtcs.filter((d) => d.status === 'stored').length;
        const milOn = storedCount > 0 ? 0x80 : 0x00;
        const count = Math.min(127, storedCount);
        const isDiesel = this.vehicleProfile.identity.fuelType === 'Diesel';
        const byteB = isDiesel ? 0x0f : 0x07;
        const byteC = isDiesel ? 0xeb : 0xe5;
        const hasCatalystFault = this.activeDtcs.some((d) => d.code === 'P0420');
        const byteD = !isDiesel && hasCatalystFault ? 0x01 : 0x00;
        return [
          toHexByte(milOn | count),
          toHexByte(byteB),
          toHexByte(byteC),
          toHexByte(byteD),
        ];
      }
      case '00':
      default:
        return this.buildSupportedPidBitmaskBytes();
    }
  }

  private buildSupportedPidBitmaskBytes(): string[] {
    const bytes = [0, 0, 0, 0];
    for (const pidHex of this.vehicleProfile.capabilities.supportedPids) {
      const pidNum = parseInt(pidHex, 16);
      if (pidNum >= 1 && pidNum <= 32) {
        const zeroBased = pidNum - 1;
        const byteIdx = Math.floor(zeroBased / 8);
        const bitIdx = 7 - (zeroBased % 8);
        bytes[byteIdx] |= 1 << bitIdx;
      }
    }
    return bytes.map(toHexByte);
  }

  private buildMode01Hex(pid: PidCode): string {
    if (pid !== '00' && !this.vehicleProfile.capabilities.supportedPids.includes(pid)) {
      return `7F 01 12`;
    }
    const state = this.samplePhysicsState();
    const dataBytes = this.encodePidDataBytes(pid, state[pid] ?? 0);
    return `41 ${pid} ${dataBytes.join(' ')}`;
  }

  private buildMode02Hex(pid: string, frameNumber: number): string {
    if (this.activeDtcs.length === 0) {
      return 'NO DATA';
    }

    const normalizedPid = pid.toUpperCase().padStart(2, '0');
    if (normalizedPid === '02') {
      if (this.freezeFrameTriggerDtc === null) {
        return '7F 02 12';
      }
      const triggerCode =
        this.freezeFrameTriggerDtc ??
        this.activeDtcs.find((d) => d.status === 'stored')?.code ??
        this.activeDtcs[0]?.code;
      if (!triggerCode) {
        return `42 02 ${toHexByte(frameNumber)} 00 00`;
      }
      const [hh, ll] = encodeDtcToBytes(triggerCode);
      return `42 02 ${toHexByte(frameNumber)} ${toHexByte(hh)} ${toHexByte(ll)}`;
    }

    const sensorPid = normalizedPid as PidCode;
    if (!this.vehicleProfile.capabilities.supportedPids.includes(sensorPid)) {
      return '7F 02 12';
    }
    const freezeSnapshot: Record<PidCode, number> =
      this.scenario === 'thermostat_catalyst_fault'
        ? {
            '00': 0,
            '01': 0,
            '0C': 1850,
            '0D': 58,
            '05': 66,
            '11': 24.3,
            '0F': 27,
            '04': 42.0,
            '0B': 56,
            '10': 16.5,
          }
        : {
            '00': 0,
            '01': 0,
            '0C': 1620,
            '0D': 42,
            '05': 86,
            '11': 19.6,
            '0F': 34,
            '04': 38.4,
            '0B': 48,
            '10': 11.8,
          };

    const dataBytes = this.encodePidDataBytes(sensorPid, freezeSnapshot[sensorPid] ?? 0);
    return `42 ${sensorPid} ${toHexByte(frameNumber)} ${dataBytes.join(' ')}`;
  }

  private buildDtcHex(
    responseHeader: '43' | '47' | '4A',
    targetStatus: 'stored' | 'pending' | 'permanent'
  ): string {
    const matching = this.activeDtcs.filter((d) => d.status === targetStatus);
    if (matching.length === 0) {
      return `${responseHeader} 00 00 00`;
    }
    const pairs = matching.flatMap((d) =>
      encodeDtcToBytes(d.code).map((b) => toHexByte(b))
    );
    return `${responseHeader} ${toHexByte(matching.length)} ${pairs.join(' ')}`;
  }

  private getSimulatedCalibrationId(): string | null {
    const cal = this.vehicleProfile.capabilities.sampleCalibrationId?.trim();
    if (!cal || cal === 'UNKNOWN-SIM' || cal === 'UNVERIFIED-LOCAL') {
      return null;
    }
    return cal;
  }

  private buildMode09Hex(pid: string): string {
    const normalized = pid.toUpperCase().padStart(2, '0');
    const ecuId = this.vehicleProfile.capabilities.simulatedEcuIdentifier;
    const calId = this.getSimulatedCalibrationId();

    if (normalized === '00') {
      const bytes = [0, 0, 0, 0];
      if (ecuId) {
        bytes[0] |= 0x40;
      }
      if (calId) {
        bytes[0] |= 0x10;
      }
      return `49 00 01 ${bytes.map(toHexByte).join(' ')}`;
    }
    if (normalized === '02') {
      if (!ecuId) {
        return '7F 09 12';
      }
      const asciiHex = ecuId
        .split('')
        .map((c) => toHexByte(c.charCodeAt(0)))
        .join(' ');
      return `49 02 01 ${asciiHex}`;
    }
    if (normalized === '04') {
      if (!calId) {
        return '7F 09 12';
      }
      const calRecords = calId
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (calRecords.length === 0) {
        return '7F 09 12';
      }
      const encodedBytes: string[] = [];
      for (const record of calRecords) {
        const clipped = record.slice(0, 16);
        for (let i = 0; i < 16; i++) {
          const byteVal = i < clipped.length ? clipped.charCodeAt(i) : 0x00;
          encodedBytes.push(toHexByte(byteVal));
        }
      }
      return `49 04 ${toHexByte(calRecords.length)} ${encodedBytes.join(' ')}`;
    }
    return '7F 09 12';
  }
}
