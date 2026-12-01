import type { ObdServiceMode, PidCode } from '@kurumadiag/diagnostic-core';

export type VehicleMarket = 'JDM' | 'BD_IMPORT' | 'GLOBAL';

export type CompatibilityStatus =
  | 'simulated_example'
  | 'unverified'
  | 'partially_verified'
  | 'verified';

export type EcuIdentifierKind = 'standard_vin' | 'japanese_frame' | 'none';

export type ManufacturerName =
  | 'Toyota'
  | 'Lexus'
  | 'Honda'
  | 'Nissan'
  | 'Mitsubishi'
  | 'Mazda'
  | 'Suzuki'
  | 'Subaru'
  | 'Isuzu';

export type VehicleSystemType =
  | 'powertrain_ecm'
  | 'hybrid_control'
  | 'transmission_tcm'
  | 'abs_vsc'
  | 'srs_airbag'
  | 'bcm'
  | 'eps';

export type EvidenceSourceType =
  | 'iso_sae_standard'
  | 'jdm_specification'
  | 'manufacturer_public_doc'
  | 'internal_simulation_fixture'
  | 'field_observation';

export type CompatibilityEvidenceScope =
  | 'standards_level'
  | 'vehicle_specific'
  | 'simulation_fixture';

export interface ModelYearRange {
  startYear: number;
  endYear: number | null;
  notes?: string | null;
}

export interface ManufacturerRecord {
  id: string;
  name: ManufacturerName;
  country: 'Japan';
  primaryMarkets: VehicleMarket[];
  notes: string;
}

export interface VehicleModelRecord {
  id: string;
  manufacturerId: string;
  name: string;
  bodyCategory: 'sedan' | 'hatchback' | 'suv' | 'wagon' | 'pickup' | 'kei' | 'mpv';
  notes: string | null;
}

export interface VehicleGenerationRecord {
  id: string;
  modelId: string;
  name: string;
  chassisSeries: string;
  modelYearRange: ModelYearRange;
  notes: string | null;
}

export interface EngineConfigurationRecord {
  id: string;
  manufacturerId: string;
  engineCode: string;
  displacementCc: number | null;
  cylinders: number | null;
  aspiration: 'naturally_aspirated' | 'turbocharged' | 'hybrid_na' | 'diesel_turbo' | null;
  fuelType: 'Petrol' | 'Hybrid (Petrol/Electric)' | 'Diesel';
  ignitionType: 'spark' | 'compression';
  emissionsStandard: string | null;
  notes: string | null;
}

export interface TransmissionConfigurationRecord {
  id: string;
  manufacturerId: string;
  code: string | null;
  name: string;
  type: 'cvt' | 'ecvt' | 'automatic' | 'manual' | 'dct' | null;
  gears: number | null;
  compatibleEngineIds?: string[];
  notes: string | null;
}

export interface EcuProfileRecord {
  id: string;
  manufacturerId: string;
  ecuName: string;
  ecuAddress: string;
  systemType: VehicleSystemType;
  calibrationIdPattern: string | null;
  simulatedCalibrationId: string | null;
  reportedIdentifierKind: EcuIdentifierKind;
  simulatedEcuIdentifier: string | null;
  notes: string | null;
}

export interface VehicleSystemSupport {
  system: VehicleSystemType;
  label: string;
  supported: boolean;
  status: CompatibilityStatus;
  notes: string | null;
}

export interface ManufacturerSpecificAvailability {
  status: 'unavailable' | 'planned' | 'partial_read_only';
  protocols: string[];
  notes: string | null;
}

export interface CompatibilityEvidenceRecord {
  id: string;
  sourceName: string;
  sourceUrl: string | null;
  testRecordRef?: string | null;
  sourceType: EvidenceSourceType;
  evidenceScope: CompatibilityEvidenceScope;
  dateChecked: string | null;
  verificationStatus: CompatibilityStatus;
  supportedClaim: string;
  notes: string | null;
}

export interface DiagnosticCapabilityProfileRecord {
  id: string;
  variantId: string;
  supportedProtocols: string[];
  supportedServices: ObdServiceMode[];
  supportedPids: PidCode[];
  ecuAddresses: string[];
  ecuProfileIds: string[];
  ecuSetExceptionNote?: string | null;
  manufacturerSpecificAvailability: ManufacturerSpecificAvailability;
  supportedSystems: VehicleSystemSupport[];
  knownLimitations: string[];
  compatibilityStatus: CompatibilityStatus;
  evidenceIds: string[];
  notes: string | null;
}

export interface IdentifierExpectation {
  standardVinExpected: boolean;
  japaneseFrameExpected: boolean;
  standardVinPatternNote: string | null;
  frameNumberExample: string | null;
}

export interface PowertrainCombination {
  engineId: string;
  transmissionId: string;
}

export interface MarketVariantRecord {
  id: string;
  manufacturerId: string;
  modelId: string;
  generationId: string;
  market: VehicleMarket;
  marketLabel: string;
  variantName: string;
  chassisCode: string;
  modelYearRange: ModelYearRange;
  engineIds: string[];
  transmissionIds: string[];
  defaultEngineId: string;
  defaultTransmissionId: string;
  powertrainCombinations?: PowertrainCombination[];
  ecuProfileIds: string[];
  capabilityProfileId: string;
  identifierExpectation: IdentifierExpectation;
  isSimulatedExample: boolean;
  notes: string | null;
}

export interface VehicleSyncMetadata {
  schemaVersion: number;
  recordOrigin: 'catalog_seed' | 'user_local';
  syncState: 'local_only' | 'pending_sync' | 'synced';
  updatedAt: string;
}

/**
 * Composed vehicle identity (maintains compatibility with Milestone 1.1 simulator/sessions
 * while linking normalized Milestone 2 entity IDs for PostgreSQL synchronization).
 */
export interface VehicleIdentity {
  id: string;
  manufacturerId?: string;
  modelId?: string;
  generationId?: string;
  variantId?: string;
  engineId?: string;
  transmissionId?: string;
  manufacturer: ManufacturerName;
  model: string;
  variant: string;
  generation: string;
  modelYear: number;
  modelYearRange?: ModelYearRange;
  standardVin: string | null;
  japaneseFrameNumber: string | null;
  chassisCode: string;
  ecuReportedIdentifier: string | null;
  market: VehicleMarket;
  marketLabel: string;
  engine: string;
  fuelType: 'Petrol' | 'Hybrid (Petrol/Electric)' | 'Diesel';
  transmission: string;
  isSimulatedExample: boolean;
  disclaimer: string;
  syncMetadata?: VehicleSyncMetadata;
}

/**
 * Separated diagnostic capability view attached to a VehicleProfile.
 */
export interface VehicleDiagnosticCapabilities {
  vehicleId: string;
  capabilityProfileId?: string;
  supportedProtocols: string[];
  supportedServices: ObdServiceMode[];
  supportedPids: PidCode[];
  ecuAddress: string;
  ecuAddresses?: string[];
  ecuName: string;
  ecuProfileIds?: string[];
  simulatedEcuIdentifier: string | null;
  simulatedEcuIdentifierKind: EcuIdentifierKind;
  sampleCalibrationId: string;
  manufacturerSpecificAvailability?: ManufacturerSpecificAvailability;
  supportedSystems?: VehicleSystemSupport[];
  knownLimitations?: string[];
  compatibilityStatus: CompatibilityStatus;
  compatibilityNotes: string;
  evidenceIds?: string[];
}

export interface VehicleProfile {
  identity: VehicleIdentity;
  capabilities: VehicleDiagnosticCapabilities;
}

export interface ResolvedVehicleIntelligence {
  vehicleProfile: VehicleProfile;
  manufacturer: ManufacturerRecord | null;
  model: VehicleModelRecord | null;
  generation: VehicleGenerationRecord | null;
  variant: MarketVariantRecord | null;
  engine: EngineConfigurationRecord | null;
  transmission: TransmissionConfigurationRecord | null;
  ecus: EcuProfileRecord[];
  capabilityProfile: DiagnosticCapabilityProfileRecord | null;
  evidence: CompatibilityEvidenceRecord[];
}
