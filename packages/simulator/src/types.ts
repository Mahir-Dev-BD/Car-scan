import type { DtcStatus } from '@kurumadiag/diagnostic-core';

export type SimulationScenarioId =
  | 'nominal_idle'
  | 'highway_cruise'
  | 'misfire_lean_fault'
  | 'thermostat_catalyst_fault';

export interface SimulatedDtcSeed {
  code: string;
  status: DtcStatus;
}

export interface FaultInjectionConfig {
  injectTimeout: boolean;
  injectMalformedFrame: boolean;
  injectEcuError: boolean;
  forceConnectionFailure: boolean;
  /** Optional probability 0..1 when inject* flags are active; defaults to 1.0 for deterministic simulation */
  faultProbability?: number;
  /** Optional Milestone 3A fault flag: fail during protocol initialization step */
  forceInitializationFailure?: boolean;
  /** Optional Milestone 3A fault flag: force protocol identification to remain Unknown */
  forceProtocolUnknown?: boolean;
}

export interface SimulationScenarioDefinition {
  id: SimulationScenarioId;
  label: string;
  description: string;
  defaultDtcs: SimulatedDtcSeed[];
}

export interface SimulatorOptions {
  vehicleProfile: import('@kurumadiag/vehicle-data').VehicleProfile;
  scenario?: SimulationScenarioId;
  latencyMs?: number;
  /**
   * Optional explicit simulated link-layer protocol override (e.g. 'iso_9141_2' or 'Unknown').
   * Used only as simulated negotiation metadata; never treated as physical ECU verification.
   */
  simulatedProtocol?: string;
  faultInjection?: Partial<FaultInjectionConfig>;
  /**
   * Optional override for Mode 02 PID 02 trigger DTC.
   * - undefined: defaults to first stored DTC (if any)
   * - null: simulates ECU storing freeze-frame sensor data without reporting PID 02 trigger DTC (7F 02 12)
   * - string: encodes specified DTC code (e.g. 'P0171')
   */
  freezeFrameTriggerDtc?: string | null;
}
