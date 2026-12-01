import {
  VEHICLE_CATALOG_DATASET,
} from './catalog';
import {
  CompatibilityEvidenceRecordSchema,
  DiagnosticCapabilityProfileRecordSchema,
  EcuProfileRecordSchema,
  EngineConfigurationRecordSchema,
  ManufacturerRecordSchema,
  MarketVariantRecordSchema,
  TransmissionConfigurationRecordSchema,
  VehicleGenerationRecordSchema,
  VehicleModelRecordSchema,
} from './schemas';
import type {
  CompatibilityEvidenceRecord,
  DiagnosticCapabilityProfileRecord,
  EcuProfileRecord,
  EngineConfigurationRecord,
  ManufacturerRecord,
  MarketVariantRecord,
  TransmissionConfigurationRecord,
  VehicleGenerationRecord,
  VehicleModelRecord,
} from './types';

export interface VehicleCatalogDataset {
  manufacturers: readonly ManufacturerRecord[];
  models: readonly VehicleModelRecord[];
  generations: readonly VehicleGenerationRecord[];
  engines: readonly EngineConfigurationRecord[];
  transmissions: readonly TransmissionConfigurationRecord[];
  ecuProfiles: readonly EcuProfileRecord[];
  evidence: readonly CompatibilityEvidenceRecord[];
  capabilityProfiles: readonly DiagnosticCapabilityProfileRecord[];
  marketVariants: readonly MarketVariantRecord[];
}

export interface CatalogIntegrityIssue {
  entity: string;
  recordId: string;
  message: string;
}

export interface CatalogIntegrityResult {
  valid: boolean;
  issues: CatalogIntegrityIssue[];
}

function checkDuplicateIds<T extends { id: string }>(
  records: readonly T[],
  entity: string,
  issues: CatalogIntegrityIssue[]
): Map<string, T> {
  const map = new Map<string, T>();
  for (const record of records) {
    if (map.has(record.id)) {
      issues.push({
        entity,
        recordId: record.id,
        message: `Duplicate ${entity} ID "${record.id}"`,
      });
    } else {
      map.set(record.id, record);
    }
  }
  return map;
}

function checkDuplicateStringEntries(
  values: readonly string[],
  entity: string,
  recordId: string,
  field: string,
  issues: CatalogIntegrityIssue[]
): void {
  const seen = new Set<string>();
  for (const v of values) {
    if (seen.has(v)) {
      issues.push({
        entity,
        recordId,
        message: `Duplicate entry "${v}" in ${field}`,
      });
    }
    seen.add(v);
  }
}

export function validateCatalogIntegrity(
  dataset: VehicleCatalogDataset = VEHICLE_CATALOG_DATASET
): CatalogIntegrityResult {
  const issues: CatalogIntegrityIssue[] = [];

  // 1. Validate Zod schemas for all records
  const validateSchemas = <T extends { id: string }>(
    records: readonly T[],
    entity: string,
    schema: { safeParse: (d: unknown) => { success: boolean; error?: { issues: Array<{ message: string }> } } }
  ) => {
    for (const item of records) {
      const parsed = schema.safeParse(item);
      if (!parsed.success) {
        issues.push({
          entity,
          recordId: item.id,
          message:
            parsed.error?.issues.map((i) => i.message).join('; ') ??
            `Schema validation failed for ${entity}`,
        });
      }
    }
  };

  validateSchemas(dataset.manufacturers, 'manufacturer', ManufacturerRecordSchema);
  validateSchemas(dataset.models, 'model', VehicleModelRecordSchema);
  validateSchemas(dataset.generations, 'generation', VehicleGenerationRecordSchema);
  validateSchemas(dataset.engines, 'engine', EngineConfigurationRecordSchema);
  validateSchemas(dataset.transmissions, 'transmission', TransmissionConfigurationRecordSchema);
  validateSchemas(dataset.ecuProfiles, 'ecuProfile', EcuProfileRecordSchema);
  validateSchemas(dataset.evidence, 'evidence', CompatibilityEvidenceRecordSchema);
  validateSchemas(
    dataset.capabilityProfiles,
    'capabilityProfile',
    DiagnosticCapabilityProfileRecordSchema
  );
  validateSchemas(dataset.marketVariants, 'marketVariant', MarketVariantRecordSchema);

  // 2. Reject duplicate IDs in each table
  const mfgMap = checkDuplicateIds(dataset.manufacturers, 'manufacturer', issues);
  const modelMap = checkDuplicateIds(dataset.models, 'model', issues);
  const genMap = checkDuplicateIds(dataset.generations, 'generation', issues);
  const engineMap = checkDuplicateIds(dataset.engines, 'engine', issues);
  const transMap = checkDuplicateIds(dataset.transmissions, 'transmission', issues);
  const ecuMap = checkDuplicateIds(dataset.ecuProfiles, 'ecuProfile', issues);
  const evMap = checkDuplicateIds(dataset.evidence, 'evidence', issues);
  const capMap = checkDuplicateIds(dataset.capabilityProfiles, 'capabilityProfile', issues);
  const variantMap = checkDuplicateIds(dataset.marketVariants, 'marketVariant', issues);

  // 3. Verify model -> manufacturer
  for (const model of dataset.models) {
    if (!mfgMap.has(model.manufacturerId)) {
      issues.push({
        entity: 'model',
        recordId: model.id,
        message: `Model "${model.id}" references missing manufacturerId "${model.manufacturerId}"`,
      });
    }
  }

  // 4. Verify generation -> model
  for (const gen of dataset.generations) {
    if (!modelMap.has(gen.modelId)) {
      issues.push({
        entity: 'generation',
        recordId: gen.id,
        message: `Generation "${gen.id}" references missing modelId "${gen.modelId}"`,
      });
    }
  }

  // 5. Verify engines, transmissions, ECUs -> manufacturer
  for (const eng of dataset.engines) {
    if (!mfgMap.has(eng.manufacturerId)) {
      issues.push({
        entity: 'engine',
        recordId: eng.id,
        message: `Engine "${eng.id}" references missing manufacturerId "${eng.manufacturerId}"`,
      });
    }
  }
  for (const trans of dataset.transmissions) {
    if (!mfgMap.has(trans.manufacturerId)) {
      issues.push({
        entity: 'transmission',
        recordId: trans.id,
        message: `Transmission "${trans.id}" references missing manufacturerId "${trans.manufacturerId}"`,
      });
    }
  }
  for (const ecu of dataset.ecuProfiles) {
    if (!mfgMap.has(ecu.manufacturerId)) {
      issues.push({
        entity: 'ecuProfile',
        recordId: ecu.id,
        message: `ECU "${ecu.id}" references missing manufacturerId "${ecu.manufacturerId}"`,
      });
    }
  }

  // 6. Verify market variants referential integrity & engine/transmission compatibility
  for (const variant of dataset.marketVariants) {
    if (!mfgMap.has(variant.manufacturerId)) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Variant "${variant.id}" references missing manufacturerId "${variant.manufacturerId}"`,
      });
    }

    const model = modelMap.get(variant.modelId);
    if (!model) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Variant "${variant.id}" references missing modelId "${variant.modelId}"`,
      });
    } else if (model.manufacturerId !== variant.manufacturerId) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Variant "${variant.id}" manufacturerId "${variant.manufacturerId}" mismatches model "${model.id}" manufacturerId "${model.manufacturerId}"`,
      });
    }

    const gen = genMap.get(variant.generationId);
    if (!gen) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Variant "${variant.id}" references missing generationId "${variant.generationId}"`,
      });
    } else {
      if (gen.modelId !== variant.modelId) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" generation "${gen.id}" belongs to model "${gen.modelId}", not "${variant.modelId}"`,
        });
      }
      if (variant.modelYearRange.startYear < gen.modelYearRange.startYear) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" startYear ${variant.modelYearRange.startYear} precedes generation startYear ${gen.modelYearRange.startYear}`,
        });
      }
      if (
        gen.modelYearRange.endYear !== null &&
        (variant.modelYearRange.endYear === null ||
          variant.modelYearRange.endYear > gen.modelYearRange.endYear)
      ) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" endYear exceeds generation endYear ${gen.modelYearRange.endYear}`,
        });
      }
    }

    checkDuplicateStringEntries(
      variant.engineIds,
      'marketVariant',
      variant.id,
      'engineIds',
      issues
    );
    checkDuplicateStringEntries(
      variant.transmissionIds,
      'marketVariant',
      variant.id,
      'transmissionIds',
      issues
    );
    checkDuplicateStringEntries(
      variant.ecuProfileIds,
      'marketVariant',
      variant.id,
      'ecuProfileIds',
      issues
    );

    const variantEngines: EngineConfigurationRecord[] = [];
    for (const engId of variant.engineIds) {
      const eng = engineMap.get(engId);
      if (!eng) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" references missing engineId "${engId}"`,
        });
      } else {
        variantEngines.push(eng);
      }
    }

    const variantTransmissions: TransmissionConfigurationRecord[] = [];
    for (const trId of variant.transmissionIds) {
      const tr = transMap.get(trId);
      if (!tr) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" references missing transmissionId "${trId}"`,
        });
      } else {
        variantTransmissions.push(tr);
      }
    }

    if (!variant.engineIds.includes(variant.defaultEngineId)) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Variant "${variant.id}" defaultEngineId "${variant.defaultEngineId}" is not in variant.engineIds`,
      });
    }
    if (!variant.transmissionIds.includes(variant.defaultTransmissionId)) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Variant "${variant.id}" defaultTransmissionId "${variant.defaultTransmissionId}" is not in variant.transmissionIds`,
      });
    }

    // Powertrain consistency: non-hybrid petrol engines must not pair with hybrid e-CVT transaxles and vice versa
    const hasOnlyHybridEngines =
      variantEngines.length > 0 &&
      variantEngines.every((e) => e.fuelType === 'Hybrid (Petrol/Electric)');
    const hasOnlyNonHybridEngines =
      variantEngines.length > 0 &&
      variantEngines.every((e) => e.fuelType !== 'Hybrid (Petrol/Electric)');

    if (hasOnlyHybridEngines && variantTransmissions.some((t) => t.type !== 'ecvt')) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Hybrid variant "${variant.id}" lists non-eCVT transmission(s)`,
      });
    }
    if (hasOnlyNonHybridEngines && variantTransmissions.some((t) => t.type === 'ecvt')) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Non-hybrid variant "${variant.id}" lists hybrid e-CVT transmission`,
      });
    }

    for (const ecuId of variant.ecuProfileIds) {
      if (!ecuMap.has(ecuId)) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" references missing ecuProfileId "${ecuId}"`,
        });
      }
    }

    const cap = capMap.get(variant.capabilityProfileId);
    if (!cap) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Variant "${variant.id}" references missing capabilityProfileId "${variant.capabilityProfileId}"`,
      });
    } else if (cap.variantId !== variant.id) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Capability profile "${cap.id}" variantId "${cap.variantId}" does not match "${variant.id}"`,
      });
    }
  }

  // 7. Verify capability profiles -> variant, ecus, evidence
  for (const cap of dataset.capabilityProfiles) {
    const variant = variantMap.get(cap.variantId);
    if (!variant) {
      issues.push({
        entity: 'capabilityProfile',
        recordId: cap.id,
        message: `Capability profile "${cap.id}" references missing variantId "${cap.variantId}"`,
      });
    } else if (variant.isSimulatedExample && cap.compatibilityStatus === 'verified') {
      issues.push({
        entity: 'capabilityProfile',
        recordId: cap.id,
        message: `Simulated variant "${variant.id}" capability profile cannot have "verified" status`,
      });
    }

    checkDuplicateStringEntries(
      cap.ecuProfileIds,
      'capabilityProfile',
      cap.id,
      'ecuProfileIds',
      issues
    );
    checkDuplicateStringEntries(
      cap.evidenceIds,
      'capabilityProfile',
      cap.id,
      'evidenceIds',
      issues
    );

    for (const ecuId of cap.ecuProfileIds) {
      const ecu = ecuMap.get(ecuId);
      if (!ecu) {
        issues.push({
          entity: 'capabilityProfile',
          recordId: cap.id,
          message: `Capability profile "${cap.id}" references missing ecuProfileId "${ecuId}"`,
        });
      } else if (!cap.ecuAddresses.includes(ecu.ecuAddress)) {
        issues.push({
          entity: 'capabilityProfile',
          recordId: cap.id,
          message: `Capability profile "${cap.id}" ecuAddresses omits "${ecu.ecuAddress}" from ECU "${ecuId}"`,
        });
      }
    }

    const linkedEvidence: CompatibilityEvidenceRecord[] = [];
    for (const evId of cap.evidenceIds) {
      const ev = evMap.get(evId);
      if (!ev) {
        issues.push({
          entity: 'capabilityProfile',
          recordId: cap.id,
          message: `Capability profile "${cap.id}" references missing evidenceId "${evId}"`,
        });
      } else {
        linkedEvidence.push(ev);
      }
    }

    if (
      cap.compatibilityStatus === 'verified' ||
      cap.compatibilityStatus === 'partially_verified'
    ) {
      const hasVehicleEvidence = linkedEvidence.some(
        (ev) =>
          ev.evidenceScope === 'vehicle_specific' &&
          (ev.verificationStatus === 'verified' ||
            ev.verificationStatus === 'partially_verified')
      );
      if (!hasVehicleEvidence) {
        issues.push({
          entity: 'capabilityProfile',
          recordId: cap.id,
          message: `Capability profile "${cap.id}" claims "${cap.compatibilityStatus}" without vehicle-specific verified/partially_verified evidence`,
        });
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
  };
}

export function assertCatalogIntegrity(
  dataset: VehicleCatalogDataset = VEHICLE_CATALOG_DATASET
): void {
  const result = validateCatalogIntegrity(dataset);
  if (!result.valid) {
    const summary = result.issues
      .map((i) => `[${i.entity}:${i.recordId}] ${i.message}`)
      .join('\n');
    throw new Error(`Vehicle catalog integrity validation failed:\n${summary}`);
  }
}
