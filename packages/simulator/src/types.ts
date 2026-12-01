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
  faultInjection?: Partial<FaultInjectionConfig>;
}
