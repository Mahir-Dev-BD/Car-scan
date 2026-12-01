import { isValidIso3779Vin } from '@kurumadiag/diagnostic-core';
import {
  COMPATIBILITY_EVIDENCE,
  DIAGNOSTIC_CAPABILITY_PROFILES,
  ECU_PROFILES,
  ENGINE_CONFIGURATIONS,
  MANUFACTURERS,
  MARKET_VARIANTS,
  TRANSMISSION_CONFIGURATIONS,
  VEHICLE_GENERATIONS,
  VEHICLE_MODELS,
} from './catalog';
import { validateIndividualPowertrainCombination } from './integrity';
import { isValidJapaneseFrameNumber } from './schemas';
import type {
  CompatibilityEvidenceRecord,
  CompatibilityStatus,
  DiagnosticCapabilityProfileRecord,
  EcuProfileRecord,
  EngineConfigurationRecord,
  ManufacturerRecord,
  MarketVariantRecord,
  ModelYearRange,
  ResolvedVehicleIntelligence,
  TransmissionConfigurationRecord,
  VehicleGenerationRecord,
  VehicleMarket,
  VehicleModelRecord,
  VehicleProfile,
} from './types';

export const MILESTONE_2_SIMULATED_DISCLAIMER =
  'Simulated development fixture for Milestone 2.1 only. All identifiers and diagnostic responses are simulated examples and not verified manufacturer compatibility claims.';

export type ClassifiedIdentifierKind =
  | 'standard_vin'
  | 'recognized_japanese_frame'
  | 'recognized_chassis_code'
  | 'unknown_identifier'
  | 'empty'
  | 'invalid';

export interface IdentifierClassificationResult {
  kind: ClassifiedIdentifierKind;
  rawInput: string;
  normalized: string;
  standardVin: string | null;
  japaneseFrameNumber: string | null;
  extractedChassisPrefix: string | null;
  matchedVariantIds: string[];
  isCatalogMatch: boolean;
  isSyntacticJapaneseFrame: boolean;
  validationMessage: string;
}

export type VehicleResolutionErrorCode =
  | 'VARIANT_NOT_FOUND'
  | 'INCOMPATIBLE_ENGINE'
  | 'INCOMPATIBLE_TRANSMISSION'
  | 'INVALID_MODEL_YEAR'
  | 'MISSING_CATALOG_REFERENCE';

export class VehicleConfigurationError extends Error {
  readonly code: VehicleResolutionErrorCode;

  constructor(code: VehicleResolutionErrorCode, message: string) {
    super(message);
    this.name = 'VehicleConfigurationError';
    this.code = code;
  }
}

export type VehicleProfileResolutionResult =
  | { ok: true; profile: VehicleProfile }
  | { ok: false; code: VehicleResolutionErrorCode; error: string };

const DEFAULT_MODEL_YEARS: Record<string, number> = {
  'toyota-corolla-nze161-bd': 2017,
  'toyota-camry-xv70-global': 2020,
  'honda-civic-fc1-global': 2019,
  'honda-accord-cr6-jdm': 2016,
  'nissan-xtrail-t32-bd': 2018,
  'mitsubishi-outlander-gf7w-global': 2018,
  'mazda-3-bp-global': 2020,
  'suzuki-swift-zc83s-jdm': 2018,
  'subaru-forester-sk9-jdm': 2019,
  'lexus-ct200h-zwa10-bd': 2016,
  'toyota-corolla-zwe211-global': 2021,
  'isuzu-dmax-rg01-global': 2022,
  'toyota-corolla-nke165-bd': 2017,
};

const STANDARD_SIMULATED_VINS: Record<string, string> = {
  'toyota-camry-xv70-global': 'JTNBF4HK1L3091842',
  'honda-civic-fc1-global': 'SHHFK7860KU004512',
  'mitsubishi-outlander-gf7w-global': 'JA4AD2A31JZ018432',
  'mazda-3-bp-global': 'JM1BPABL8L1164208',
  'toyota-corolla-zwe211-global': 'SB1Z93BE10E042819',
  'isuzu-dmax-rg01-global': 'MPATFS87JLT005412',
};

export function classifyVehicleIdentifier(rawInput: string): IdentifierClassificationResult {
  const normalized = rawInput.trim().toUpperCase().replace(/\s+/g, '');
  if (!normalized) {
    return {
      kind: 'empty',
      rawInput,
      normalized: '',
      standardVin: null,
      japaneseFrameNumber: null,
      extractedChassisPrefix: null,
      matchedVariantIds: [],
      isCatalogMatch: false,
      isSyntacticJapaneseFrame: false,
      validationMessage:
        'No identifier entered; vehicle identity will rely on model and market variant selection.',
    };
  }

  if (/[^A-Z0-9-]/.test(normalized)) {
    return {
      kind: 'invalid',
      rawInput,
      normalized,
      standardVin: null,
      japaneseFrameNumber: null,
      extractedChassisPrefix: null,
      matchedVariantIds: [],
      isCatalogMatch: false,
      isSyntacticJapaneseFrame: false,
      validationMessage:
        'Invalid identifier: only alphanumeric characters (A–Z, 0–9) and a frame hyphen (-) are allowed.',
    };
  }

  if (normalized.includes('-')) {
    if (isValidJapaneseFrameNumber(normalized)) {
      const [prefix] = normalized.split('-');
      const matchedVariantIds = MARKET_VARIANTS.filter(
        (v) =>
          v.chassisCode.toUpperCase() === prefix &&
          v.identifierExpectation.japaneseFrameExpected
      ).map((v) => v.id);

      if (matchedVariantIds.length > 0) {
        return {
          kind: 'recognized_japanese_frame',
          rawInput,
          normalized,
          standardVin: null,
          japaneseFrameNumber: normalized,
          extractedChassisPrefix: prefix ?? null,
          matchedVariantIds,
          isCatalogMatch: true,
          isSyntacticJapaneseFrame: true,
          validationMessage: `Recognized Japanese chassis frame number (prefix ${prefix} matches ${matchedVariantIds.join(', ')}); not a 17-character VIN.`,
        };
      }

      return {
        kind: 'unknown_identifier',
        rawInput,
        normalized,
        standardVin: null,
        japaneseFrameNumber: normalized,
        extractedChassisPrefix: prefix ?? null,
        matchedVariantIds: [],
        isCatalogMatch: false,
        isSyntacticJapaneseFrame: true,
        validationMessage: `Unknown identifier: "${normalized}" matches Japanese frame-number syntax (prefix ${prefix}), but no matching catalog variant exists.`,
      };
    }

    return {
      kind: 'invalid',
      rawInput,
      normalized,
      standardVin: null,
      japaneseFrameNumber: null,
      extractedChassisPrefix: null,
      matchedVariantIds: [],
      isCatalogMatch: false,
      isSyntacticJapaneseFrame: false,
      validationMessage:
        'Invalid hyphenated identifier: Japanese frame numbers require a chassis prefix with letters + digits followed by 5–8 serial digits (e.g. NZE161-1048219).',
    };
  }

  if (normalized.length === 17) {
    if (isValidIso3779Vin(normalized)) {
      const matchedVariantIds = Object.entries(STANDARD_SIMULATED_VINS)
        .filter(([, vin]) => vin === normalized)
        .map(([variantId]) => variantId);

      return {
        kind: 'standard_vin',
        rawInput,
        normalized,
        standardVin: normalized,
        japaneseFrameNumber: null,
        extractedChassisPrefix: null,
        matchedVariantIds,
        isCatalogMatch: matchedVariantIds.length > 0,
        isSyntacticJapaneseFrame: false,
        validationMessage:
          matchedVariantIds.length > 0
            ? `Valid 17-character ISO 3779 VIN matching simulated catalog fixture (${matchedVariantIds.join(', ')}).`
            : 'Valid 17-character ISO 3779 standard VIN format; no matching catalog record exists.',
      };
    }

    return {
      kind: 'invalid',
      rawInput,
      normalized,
      standardVin: null,
      japaneseFrameNumber: null,
      extractedChassisPrefix: null,
      matchedVariantIds: [],
      isCatalogMatch: false,
      isSyntacticJapaneseFrame: false,
      validationMessage:
        '17-character string failed ISO 3779 VIN validation (I, O, Q, or non-alphanumeric characters are disallowed).',
    };
  }

  if (normalized.length > 17) {
    return {
      kind: 'invalid',
      rawInput,
      normalized,
      standardVin: null,
      japaneseFrameNumber: null,
      extractedChassisPrefix: null,
      matchedVariantIds: [],
      isCatalogMatch: false,
      isSyntacticJapaneseFrame: false,
      validationMessage: 'Invalid identifier: exceeds 17-character standard VIN length.',
    };
  }

  if (normalized.length < 2) {
    return {
      kind: 'invalid',
      rawInput,
      normalized,
      standardVin: null,
      japaneseFrameNumber: null,
      extractedChassisPrefix: null,
      matchedVariantIds: [],
      isCatalogMatch: false,
      isSyntacticJapaneseFrame: false,
      validationMessage: 'Invalid identifier: minimum 2 characters required.',
    };
  }

  const matchedChassisVariants = MARKET_VARIANTS.filter(
    (v) => v.chassisCode.toUpperCase() === normalized
  ).map((v) => v.id);

  if (matchedChassisVariants.length > 0) {
    return {
      kind: 'recognized_chassis_code',
      rawInput,
      normalized,
      standardVin: null,
      japaneseFrameNumber: null,
      extractedChassisPrefix: normalized,
      matchedVariantIds: matchedChassisVariants,
      isCatalogMatch: true,
      isSyntacticJapaneseFrame: false,
      validationMessage: `Recognized catalog chassis code (${normalized} matches ${matchedChassisVariants.join(', ')}); enter full frame serial or VIN if available.`,
    };
  }

  return {
    kind: 'unknown_identifier',
    rawInput,
    normalized,
    standardVin: null,
    japaneseFrameNumber: null,
    extractedChassisPrefix: null,
    matchedVariantIds: [],
    isCatalogMatch: false,
    isSyntacticJapaneseFrame: false,
    validationMessage: `Unknown identifier "${normalized}": not a 17-character ISO 3779 VIN and does not match any catalog chassis code or Japanese frame number.`,
  };
}

export function validateModelYearForRange(
  modelYear: number,
  range: ModelYearRange,
  maxOpenEndedYear = Math.max(2027, new Date().getFullYear() + 1)
): { valid: true } | { valid: false; reason: string } {
  if (!Number.isInteger(modelYear)) {
    return {
      valid: false,
      reason: `Model year must be an integer (received ${modelYear}).`,
    };
  }
  if (modelYear < range.startYear) {
    return {
      valid: false,
      reason: `Model year ${modelYear} precedes variant production start year ${range.startYear}.`,
    };
  }
  if (range.endYear !== null && modelYear > range.endYear) {
    return {
      valid: false,
      reason: `Model year ${modelYear} exceeds final production year ${range.endYear}.`,
    };
  }
  if (range.endYear === null && modelYear > maxOpenEndedYear) {
    return {
      valid: false,
      reason: `Model year ${modelYear} exceeds open-ended production horizon (${range.startYear}–${maxOpenEndedYear}).`,
    };
  }
  return { valid: true };
}

export interface ResolveVehicleOptions {
  id?: string;
  modelYear?: number;
  engineId?: string;
  transmissionId?: string;
  standardVin?: string | null;
  japaneseFrameNumber?: string | null;
  chassisCode?: string;
  ecuReportedIdentifier?: string | null;
  recordOrigin?: 'catalog_seed' | 'user_local';
  compatibilityStatus?: CompatibilityStatus;
  disclaimer?: string;
}

export function validateAndResolveVehicleProfile(
  variantId: string,
  options?: ResolveVehicleOptions
): VehicleProfileResolutionResult {
  const variant = MARKET_VARIANTS.find((v) => v.id === variantId);
  if (!variant) {
    return {
      ok: false,
      code: 'VARIANT_NOT_FOUND',
      error: `Unknown market variant "${variantId}".`,
    };
  }

  if (options?.engineId !== undefined && !variant.engineIds.includes(options.engineId)) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_ENGINE',
      error: `Engine "${options.engineId}" is not compatible with variant "${variant.id}" (${variant.chassisCode}). Allowed: ${variant.engineIds.join(', ')}.`,
    };
  }

  if (
    options?.transmissionId !== undefined &&
    !variant.transmissionIds.includes(options.transmissionId)
  ) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_TRANSMISSION',
      error: `Transmission "${options.transmissionId}" is not compatible with variant "${variant.id}" (${variant.chassisCode}). Allowed: ${variant.transmissionIds.join(', ')}.`,
    };
  }

  const chosenEngineId = options?.engineId ?? variant.defaultEngineId;
  const chosenTransmissionId = options?.transmissionId ?? variant.defaultTransmissionId;

  if (
    variant.powertrainCombinations !== undefined &&
    !variant.powertrainCombinations.some(
      (c) => c.engineId === chosenEngineId && c.transmissionId === chosenTransmissionId
    )
  ) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_TRANSMISSION',
      error: `Engine "${chosenEngineId}" and transmission "${chosenTransmissionId}" combination is not valid for variant "${variant.id}".`,
    };
  }

  const modelYear =
    options?.modelYear !== undefined
      ? options.modelYear
      : DEFAULT_MODEL_YEARS[variant.id] ?? variant.modelYearRange.startYear;

  const yearCheck = validateModelYearForRange(modelYear, variant.modelYearRange);
  if (!yearCheck.valid) {
    return {
      ok: false,
      code: 'INVALID_MODEL_YEAR',
      error: `${yearCheck.reason} Allowed range for ${variant.chassisCode}: ${variant.modelYearRange.startYear}–${variant.modelYearRange.endYear ?? 'Present'}.`,
    };
  }

  const manufacturer = MANUFACTURERS.find((m) => m.id === variant.manufacturerId);
  const model = VEHICLE_MODELS.find((m) => m.id === variant.modelId);
  const generation = VEHICLE_GENERATIONS.find((g) => g.id === variant.generationId);
  const capability = DIAGNOSTIC_CAPABILITY_PROFILES.find(
    (c) => c.id === variant.capabilityProfileId
  );

  const engine = ENGINE_CONFIGURATIONS.find((e) => e.id === chosenEngineId);
  const transmission = TRANSMISSION_CONFIGURATIONS.find(
    (t) => t.id === chosenTransmissionId
  );

  const primaryEcu = ECU_PROFILES.find((e) => e.id === variant.ecuProfileIds[0]);

  if (
    !manufacturer ||
    !model ||
    !generation ||
    !capability ||
    !engine ||
    !transmission ||
    !primaryEcu
  ) {
    return {
      ok: false,
      code: 'MISSING_CATALOG_REFERENCE',
      error: `Catalog reference missing while resolving variant "${variant.id}".`,
    };
  }

  const comboError = validateIndividualPowertrainCombination(
    engine,
    transmission,
    variant.manufacturerId
  );
  if (comboError) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_TRANSMISSION',
      error: comboError,
    };
  }

  const profileId = options?.id ?? variant.id;

  const defaultStandardVin =
    options?.standardVin !== undefined
      ? options.standardVin
      : variant.identifierExpectation.standardVinExpected
      ? STANDARD_SIMULATED_VINS[variant.id] ?? null
      : null;

  const defaultJdmFrame =
    options?.japaneseFrameNumber !== undefined
      ? options.japaneseFrameNumber
      : variant.identifierExpectation.japaneseFrameExpected
      ? variant.identifierExpectation.frameNumberExample
      : null;

  const ecuReportedIdentifier =
    options?.ecuReportedIdentifier !== undefined
      ? options.ecuReportedIdentifier
      : primaryEcu.simulatedEcuIdentifier;

  const compatibilityStatus =
    variant.isSimulatedExample && options?.compatibilityStatus === 'verified'
      ? 'simulated_example'
      : options?.compatibilityStatus ?? capability.compatibilityStatus;

  const engineDisplay = engine.displacementCc
    ? `${engine.engineCode} ${(engine.displacementCc / 1000).toFixed(1)}L`
    : engine.engineCode;

  return {
    ok: true,
    profile: {
      identity: {
        id: profileId,
        manufacturerId: manufacturer.id,
        modelId: model.id,
        generationId: generation.id,
        variantId: variant.id,
        engineId: engine.id,
        transmissionId: transmission.id,
        manufacturer: manufacturer.name,
        model: model.name,
        variant: variant.variantName,
        generation: generation.name,
        modelYear,
        modelYearRange: variant.modelYearRange,
        standardVin: defaultStandardVin,
        japaneseFrameNumber: defaultJdmFrame,
        chassisCode: options?.chassisCode ?? variant.chassisCode,
        ecuReportedIdentifier,
        market: variant.market,
        marketLabel: variant.marketLabel,
        engine: engineDisplay,
        fuelType: engine.fuelType,
        transmission: transmission.name,
        isSimulatedExample: variant.isSimulatedExample,
        disclaimer: options?.disclaimer ?? MILESTONE_2_SIMULATED_DISCLAIMER,
        syncMetadata: {
          schemaVersion: 2,
          recordOrigin: options?.recordOrigin ?? 'catalog_seed',
          syncState: 'local_only',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      },
      capabilities: {
        vehicleId: profileId,
        capabilityProfileId: capability.id,
        supportedProtocols: [...capability.supportedProtocols],
        supportedServices: [...capability.supportedServices],
        supportedPids: [...capability.supportedPids],
        ecuAddress: primaryEcu.ecuAddress,
        ecuAddresses: [...capability.ecuAddresses],
        ecuName: primaryEcu.ecuName,
        ecuProfileIds: [...capability.ecuProfileIds],
        simulatedEcuIdentifier: ecuReportedIdentifier,
        simulatedEcuIdentifierKind: primaryEcu.reportedIdentifierKind,
        sampleCalibrationId: primaryEcu.simulatedCalibrationId ?? 'UNKNOWN-SIM',
        manufacturerSpecificAvailability: capability.manufacturerSpecificAvailability,
        supportedSystems: capability.supportedSystems,
        knownLimitations: capability.knownLimitations,
        compatibilityStatus,
        compatibilityNotes:
          capability.knownLimitations[0] ??
          variant.notes ??
          'Simulated compatibility profile.',
        evidenceIds: [...capability.evidenceIds],
      },
    },
  };
}

export function resolveVehicleProfile(
  variantId: string,
  options?: ResolveVehicleOptions
): VehicleProfile | null {
  const result = validateAndResolveVehicleProfile(variantId, options);
  if (result.ok) {
    return result.profile;
  }
  if (result.code === 'VARIANT_NOT_FOUND') {
    return null;
  }
  throw new VehicleConfigurationError(result.code, result.error);
}

export interface VehicleDiscoveryFilter {
  manufacturerId?: string;
  modelId?: string;
  market?: VehicleMarket | 'ALL';
  modelYear?: number | null;
  compatibilityStatus?: CompatibilityStatus | 'ALL';
  searchQuery?: string;
}

export function discoverVehicleVariants(
  filter: VehicleDiscoveryFilter
): MarketVariantRecord[] {
  const q = (filter.searchQuery ?? '').trim().toLowerCase();

  return MARKET_VARIANTS.filter((variant) => {
    if (
      filter.manufacturerId &&
      filter.manufacturerId !== 'ALL' &&
      variant.manufacturerId !== filter.manufacturerId
    ) {
      return false;
    }
    if (filter.modelId && filter.modelId !== 'ALL' && variant.modelId !== filter.modelId) {
      return false;
    }
    if (filter.market && filter.market !== 'ALL' && variant.market !== filter.market) {
      return false;
    }
    if (filter.modelYear) {
      const start = variant.modelYearRange.startYear;
      const end = variant.modelYearRange.endYear ?? 2035;
      if (filter.modelYear < start || filter.modelYear > end) {
        return false;
      }
    }
    if (filter.compatibilityStatus && filter.compatibilityStatus !== 'ALL') {
      const cap = DIAGNOSTIC_CAPABILITY_PROFILES.find(
        (c) => c.id === variant.capabilityProfileId
      );
      if (!cap || cap.compatibilityStatus !== filter.compatibilityStatus) {
        return false;
      }
    }
    if (!q) return true;

    const manufacturer = MANUFACTURERS.find((m) => m.id === variant.manufacturerId);
    const model = VEHICLE_MODELS.find((m) => m.id === variant.modelId);
    const engines = ENGINE_CONFIGURATIONS.filter((e) => variant.engineIds.includes(e.id));
    const standardVin = STANDARD_SIMULATED_VINS[variant.id] ?? '';

    const haystack = [
      manufacturer?.name ?? '',
      model?.name ?? '',
      variant.variantName,
      variant.chassisCode,
      variant.identifierExpectation.frameNumberExample ?? '',
      standardVin,
      ...engines.map((e) => e.engineCode),
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(q);
  });
}

export function getVehicleIntelligenceById(
  id: string,
  persistedProfiles?: VehicleProfile[]
): ResolvedVehicleIntelligence | null {
  const persistedMatch = persistedProfiles?.find((p) => p.identity.id === id) ?? null;
  const variantId = persistedMatch?.identity.variantId ?? id;

  const variant: MarketVariantRecord | null =
    MARKET_VARIANTS.find((v) => v.id === variantId) ?? null;

  const fallbackProfile =
    persistedMatch ?? (variant ? resolveVehicleProfile(variant.id) : null);
  if (!fallbackProfile) return null;

  const manufacturer: ManufacturerRecord | null =
    MANUFACTURERS.find(
      (m) =>
        m.id === (fallbackProfile.identity.manufacturerId ?? variant?.manufacturerId) ||
        m.name === fallbackProfile.identity.manufacturer
    ) ?? null;

  const model: VehicleModelRecord | null =
    VEHICLE_MODELS.find(
      (m) => m.id === (fallbackProfile.identity.modelId ?? variant?.modelId)
    ) ?? null;

  const generation: VehicleGenerationRecord | null =
    VEHICLE_GENERATIONS.find(
      (g) => g.id === (fallbackProfile.identity.generationId ?? variant?.generationId)
    ) ?? null;

  const engine: EngineConfigurationRecord | null =
    ENGINE_CONFIGURATIONS.find(
      (e) => e.id === (fallbackProfile.identity.engineId ?? variant?.defaultEngineId)
    ) ?? null;

  const transmission: TransmissionConfigurationRecord | null =
    TRANSMISSION_CONFIGURATIONS.find(
      (t) =>
        t.id === (fallbackProfile.identity.transmissionId ?? variant?.defaultTransmissionId)
    ) ?? null;

  const capabilityProfile: DiagnosticCapabilityProfileRecord | null =
    DIAGNOSTIC_CAPABILITY_PROFILES.find(
      (c) =>
        c.id ===
        (fallbackProfile.capabilities.capabilityProfileId ?? variant?.capabilityProfileId)
    ) ?? null;

  const ecuIds =
    fallbackProfile.capabilities.ecuProfileIds ?? variant?.ecuProfileIds ?? [];
  const ecus: EcuProfileRecord[] = ECU_PROFILES.filter((e) => ecuIds.includes(e.id));

  const evidenceIds =
    fallbackProfile.capabilities.evidenceIds ?? capabilityProfile?.evidenceIds ?? [];
  const evidence: CompatibilityEvidenceRecord[] = COMPATIBILITY_EVIDENCE.filter((ev) =>
    evidenceIds.includes(ev.id)
  );

  return {
    vehicleProfile: fallbackProfile,
    manufacturer,
    model,
    generation,
    variant,
    engine,
    transmission,
    ecus,
    capabilityProfile,
    evidence,
  };
}

export function getCompatibilityStatusLabel(status: CompatibilityStatus): string {
  switch (status) {
    case 'simulated_example':
      return 'Simulated Example';
    case 'unverified':
      return 'Unverified';
    case 'partially_verified':
      return 'Partially Verified';
    case 'verified':
      return 'Verified';
  }
}

export function getModelsForManufacturer(manufacturerId: string): VehicleModelRecord[] {
  return VEHICLE_MODELS.filter((m) => m.manufacturerId === manufacturerId);
}

export function getVariantsForModel(
  modelId: string,
  market?: VehicleMarket | 'ALL'
): MarketVariantRecord[] {
  return MARKET_VARIANTS.filter(
    (v) => v.modelId === modelId && (!market || market === 'ALL' || v.market === market)
  );
}

export function getEnginesForVariant(variantId: string): EngineConfigurationRecord[] {
  const variant = MARKET_VARIANTS.find((v) => v.id === variantId);
  if (!variant) return [];
  return ENGINE_CONFIGURATIONS.filter((e) => variant.engineIds.includes(e.id));
}

export function getTransmissionsForVariant(
  variantId: string
): TransmissionConfigurationRecord[] {
  const variant = MARKET_VARIANTS.find((v) => v.id === variantId);
  if (!variant) return [];
  return TRANSMISSION_CONFIGURATIONS.filter((t) => variant.transmissionIds.includes(t.id));
}
