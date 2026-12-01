import { z } from 'zod';
import {
  isValidIso3779Vin,
  ObdServiceModeSchema,
  PidCodeSchema,
} from '@kurumadiag/diagnostic-core';

export const JAPANESE_FRAME_REGEX =
  /^[A-Z]{1,4}[0-9]{1,3}[A-Z]{0,2}-[0-9]{5,8}$/;

export function isValidJapaneseFrameNumber(candidate: string): boolean {
  return JAPANESE_FRAME_REGEX.test(candidate.trim().toUpperCase());
}

export const VehicleMarketSchema = z.enum(['JDM', 'BD_IMPORT', 'GLOBAL']);

export const CompatibilityStatusSchema = z.enum([
  'simulated_example',
  'unverified',
  'partially_verified',
  'verified',
]);

export const EcuIdentifierKindSchema = z.enum(['standard_vin', 'japanese_frame', 'none']);

export const ManufacturerNameSchema = z.enum([
  'Toyota',
  'Lexus',
  'Honda',
  'Nissan',
  'Mitsubishi',
  'Mazda',
  'Suzuki',
  'Subaru',
  'Isuzu',
]);

export const VehicleSystemTypeSchema = z.enum([
  'powertrain_ecm',
  'hybrid_control',
  'transmission_tcm',
  'abs_vsc',
  'srs_airbag',
  'bcm',
  'eps',
]);

export const EvidenceSourceTypeSchema = z.enum([
  'iso_sae_standard',
  'jdm_specification',
  'manufacturer_public_doc',
  'internal_simulation_fixture',
  'field_observation',
]);

export const CompatibilityEvidenceScopeSchema = z.enum([
  'standards_level',
  'vehicle_specific',
  'simulation_fixture',
]);

export const ModelYearRangeSchema = z
  .object({
    startYear: z.number().int().min(1985).max(2035),
    endYear: z.number().int().min(1985).max(2035).nullable(),
    notes: z.string().nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.endYear !== null && val.endYear < val.startYear) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Model year range endYear cannot be earlier than startYear',
        path: ['endYear'],
      });
    }
  });

export const ManufacturerRecordSchema = z.object({
  id: z.string().min(1),
  name: ManufacturerNameSchema,
  country: z.literal('Japan'),
  primaryMarkets: z.array(VehicleMarketSchema).min(1),
  notes: z.string(),
});

export const VehicleModelRecordSchema = z.object({
  id: z.string().min(1),
  manufacturerId: z.string().min(1),
  name: z.string().min(1),
  bodyCategory: z.enum(['sedan', 'hatchback', 'suv', 'wagon', 'pickup', 'kei', 'mpv']),
  notes: z.string().nullable(),
});

export const VehicleGenerationRecordSchema = z.object({
  id: z.string().min(1),
  modelId: z.string().min(1),
  name: z.string().min(1),
  chassisSeries: z.string().min(1),
  modelYearRange: ModelYearRangeSchema,
  notes: z.string().nullable(),
});

export const EngineConfigurationRecordSchema = z.object({
  id: z.string().min(1),
  manufacturerId: z.string().min(1),
  engineCode: z.string().min(1),
  displacementCc: z.number().int().positive().nullable(),
  cylinders: z.number().int().positive().nullable(),
  aspiration: z
    .enum(['naturally_aspirated', 'turbocharged', 'hybrid_na', 'diesel_turbo'])
    .nullable(),
  fuelType: z.enum(['Petrol', 'Hybrid (Petrol/Electric)', 'Diesel']),
  ignitionType: z.enum(['spark', 'compression']),
  emissionsStandard: z.string().nullable(),
  notes: z.string().nullable(),
});

export const TransmissionConfigurationRecordSchema = z.object({
  id: z.string().min(1),
  manufacturerId: z.string().min(1),
  code: z.string().nullable(),
  name: z.string().min(1),
  type: z.enum(['cvt', 'ecvt', 'automatic', 'manual', 'dct']).nullable(),
  gears: z.number().int().positive().nullable(),
  compatibleEngineIds: z.array(z.string().min(1)).optional(),
  notes: z.string().nullable(),
});

export const EcuProfileRecordSchema = z.object({
  id: z.string().min(1),
  manufacturerId: z.string().min(1),
  ecuName: z.string().min(1),
  ecuAddress: z.string().min(1),
  systemType: VehicleSystemTypeSchema,
  calibrationIdPattern: z.string().nullable(),
  simulatedCalibrationId: z.string().nullable(),
  reportedIdentifierKind: EcuIdentifierKindSchema,
  simulatedEcuIdentifier: z.string().nullable(),
  notes: z.string().nullable(),
});

export const CompatibilityEvidenceRecordSchema = z
  .object({
    id: z.string().min(1),
    sourceName: z.string().min(1),
    sourceUrl: z.string().url().nullable(),
    testRecordRef: z.string().min(1).nullable().optional(),
    sourceType: EvidenceSourceTypeSchema,
    evidenceScope: CompatibilityEvidenceScopeSchema,
    dateChecked: z.string().min(1).nullable(),
    verificationStatus: CompatibilityStatusSchema,
    supportedClaim: z.string().min(1),
    notes: z.string().nullable(),
  })
  .superRefine((ev, ctx) => {
    const hasTestRecordRef =
      typeof ev.testRecordRef === 'string' && ev.testRecordRef.trim().length > 0;
    const hasInspectableSupport = ev.sourceUrl !== null || hasTestRecordRef;

    if (
      (ev.evidenceScope === 'simulation_fixture' &&
        (ev.sourceType !== 'internal_simulation_fixture' ||
          ev.verificationStatus !== 'simulated_example')) ||
      (ev.sourceType === 'internal_simulation_fixture' &&
        ev.evidenceScope !== 'simulation_fixture')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Simulation fixture evidence must use sourceType "internal_simulation_fixture", evidenceScope "simulation_fixture", and status "simulated_example"',
        path: ['evidenceScope'],
      });
    }

    if (
      ev.evidenceScope === 'standards_level' &&
      (ev.sourceType === 'field_observation' ||
        ev.sourceType === 'internal_simulation_fixture')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Standards-level evidence must be kept separate from field observations and simulation fixtures',
        path: ['evidenceScope'],
      });
    }

    if (
      ev.evidenceScope === 'vehicle_specific' &&
      ev.sourceType === 'iso_sae_standard'
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Generic ISO/SAE standards cannot be classified as vehicle-specific compatibility evidence',
        path: ['evidenceScope'],
      });
    }

    if (ev.sourceType === 'field_observation') {
      if (ev.evidenceScope !== 'vehicle_specific') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'Field observation evidence must carry evidenceScope "vehicle_specific"',
          path: ['evidenceScope'],
        });
      }
      if (!hasInspectableSupport) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'Field observation evidence requires a traceable testRecordRef or sourceUrl',
          path: ['testRecordRef'],
        });
      }
      if (ev.dateChecked === null && ev.verificationStatus !== 'unverified') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'Field observation evidence without a dateChecked must be marked "unverified"',
          path: ['verificationStatus'],
        });
      }
    }

    if (
      ev.sourceType !== 'internal_simulation_fixture' &&
      ev.sourceType !== 'field_observation' &&
      (ev.sourceUrl === null || ev.dateChecked === null) &&
      ev.verificationStatus !== 'unverified'
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'External documentary evidence without a checked URL and dateChecked must be marked "unverified"',
        path: ['verificationStatus'],
      });
    }

    if (
      ev.verificationStatus === 'verified' ||
      ev.verificationStatus === 'partially_verified'
    ) {
      if (ev.evidenceScope !== 'vehicle_specific') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'Standards-level or simulation-fixture evidence alone cannot carry vehicle verification status',
          path: ['verificationStatus'],
        });
      } else if (ev.dateChecked === null || !hasInspectableSupport) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'Partially verified or verified claims require dateChecked and inspectable supporting evidence (sourceUrl or testRecordRef)',
          path: ['verificationStatus'],
        });
      }
    }
  });

export const VehicleSystemSupportSchema = z.object({
  system: VehicleSystemTypeSchema,
  label: z.string().min(1),
  supported: z.boolean(),
  status: CompatibilityStatusSchema,
  notes: z.string().nullable(),
});

export const ManufacturerSpecificAvailabilitySchema = z.object({
  status: z.enum(['unavailable', 'planned', 'partial_read_only']),
  protocols: z.array(z.string()),
  notes: z.string().nullable(),
});

export const DiagnosticCapabilityProfileRecordSchema = z.object({
  id: z.string().min(1),
  variantId: z.string().min(1),
  supportedProtocols: z.array(z.string()).min(1),
  supportedServices: z.array(ObdServiceModeSchema).min(1),
  supportedPids: z.array(PidCodeSchema).min(1),
  ecuAddresses: z.array(z.string()).min(1),
  ecuProfileIds: z.array(z.string()).min(1),
  ecuSetExceptionNote: z.string().nullable().optional(),
  manufacturerSpecificAvailability: ManufacturerSpecificAvailabilitySchema,
  supportedSystems: z.array(VehicleSystemSupportSchema).min(1),
  knownLimitations: z.array(z.string()),
  compatibilityStatus: CompatibilityStatusSchema,
  evidenceIds: z.array(z.string()),
  notes: z.string().nullable(),
});

export const MarketVariantRecordSchema = z.object({
  id: z.string().min(1),
  manufacturerId: z.string().min(1),
  modelId: z.string().min(1),
  generationId: z.string().min(1),
  market: VehicleMarketSchema,
  marketLabel: z.string().min(1),
  variantName: z.string().min(1),
  chassisCode: z.string().min(1),
  modelYearRange: ModelYearRangeSchema,
  engineIds: z.array(z.string()).min(1),
  transmissionIds: z.array(z.string()).min(1),
  defaultEngineId: z.string().min(1),
  defaultTransmissionId: z.string().min(1),
  powertrainCombinations: z
    .array(
      z.object({
        engineId: z.string().min(1),
        transmissionId: z.string().min(1),
      })
    )
    .optional(),
  ecuProfileIds: z.array(z.string()).min(1),
  capabilityProfileId: z.string().min(1),
  identifierExpectation: z.object({
    standardVinExpected: z.boolean(),
    japaneseFrameExpected: z.boolean(),
    standardVinPatternNote: z.string().nullable(),
    frameNumberExample: z.string().nullable(),
  }),
  isSimulatedExample: z.boolean(),
  notes: z.string().nullable(),
});

export const VehicleIdentitySchema = z
  .object({
    id: z.string().min(1),
    manufacturerId: z.string().optional(),
    modelId: z.string().optional(),
    generationId: z.string().optional(),
    variantId: z.string().optional(),
    engineId: z.string().optional(),
    transmissionId: z.string().optional(),
    manufacturer: ManufacturerNameSchema,
    model: z.string().min(1),
    variant: z.string().min(1),
    generation: z.string().min(1),
    modelYear: z.number().int().min(1985).max(2035),
    modelYearRange: ModelYearRangeSchema.optional(),
    standardVin: z.string().nullable(),
    japaneseFrameNumber: z.string().nullable(),
    chassisCode: z.string().min(1),
    ecuReportedIdentifier: z.string().nullable(),
    market: VehicleMarketSchema,
    marketLabel: z.string().min(1),
    engine: z.string().min(1),
    fuelType: z.enum(['Petrol', 'Hybrid (Petrol/Electric)', 'Diesel']),
    transmission: z.string().min(1),
    isSimulatedExample: z.boolean(),
    disclaimer: z.string().min(1),
    syncMetadata: z
      .object({
        schemaVersion: z.number().int().positive(),
        recordOrigin: z.enum(['catalog_seed', 'user_local']),
        syncState: z.enum(['local_only', 'pending_sync', 'synced']),
        updatedAt: z.string(),
      })
      .optional(),
  })
  .superRefine((identity, ctx) => {
    if (identity.standardVin !== null && !isValidIso3779Vin(identity.standardVin)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `standardVin "${identity.standardVin}" is not a valid 17-character ISO 3779 VIN`,
        path: ['standardVin'],
      });
    }
    if (
      identity.japaneseFrameNumber !== null &&
      !isValidJapaneseFrameNumber(identity.japaneseFrameNumber)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `japaneseFrameNumber "${identity.japaneseFrameNumber}" does not match expected chassis frame format (e.g. NZE161-1048219)`,
        path: ['japaneseFrameNumber'],
      });
    }
  });

export const VehicleDiagnosticCapabilitiesSchema = z.object({
  vehicleId: z.string().min(1),
  capabilityProfileId: z.string().optional(),
  supportedProtocols: z.array(z.string()).min(1),
  supportedServices: z.array(ObdServiceModeSchema).min(1),
  supportedPids: z.array(PidCodeSchema).min(1),
  ecuAddress: z.string().min(1),
  ecuAddresses: z.array(z.string()).optional(),
  ecuName: z.string().min(1),
  ecuProfileIds: z.array(z.string()).optional(),
  simulatedEcuIdentifier: z.string().nullable(),
  simulatedEcuIdentifierKind: EcuIdentifierKindSchema,
  sampleCalibrationId: z.string(),
  manufacturerSpecificAvailability: ManufacturerSpecificAvailabilitySchema.optional(),
  supportedSystems: z.array(VehicleSystemSupportSchema).optional(),
  knownLimitations: z.array(z.string()).optional(),
  compatibilityStatus: CompatibilityStatusSchema,
  compatibilityNotes: z.string(),
  evidenceIds: z.array(z.string()).optional(),
});

export const VehicleProfileSchema = z
  .object({
    identity: VehicleIdentitySchema,
    capabilities: VehicleDiagnosticCapabilitiesSchema,
  })
  .superRefine((profile, ctx) => {
    if (profile.identity.id !== profile.capabilities.vehicleId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'VehicleIdentity.id must match VehicleDiagnosticCapabilities.vehicleId',
        path: ['capabilities', 'vehicleId'],
      });
    }
    if (
      profile.identity.isSimulatedExample &&
      profile.capabilities.compatibilityStatus === 'verified'
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Simulated example fixtures must never carry "verified" compatibilityStatus',
        path: ['capabilities', 'compatibilityStatus'],
      });
    }
  });
