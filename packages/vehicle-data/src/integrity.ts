import { VEHICLE_CATALOG_DATASET } from './catalog';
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
  PowertrainCombination,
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

export function validateIndividualPowertrainCombination(
  engine: EngineConfigurationRecord,
  transmission: TransmissionConfigurationRecord,
  variantManufacturerId: string
): string | null {
  if (engine.manufacturerId !== variantManufacturerId) {
    return `Engine "${engine.id}" belongs to manufacturer "${engine.manufacturerId}", not variant manufacturer "${variantManufacturerId}"`;
  }
  if (transmission.manufacturerId !== variantManufacturerId) {
    return `Transmission "${transmission.id}" belongs to manufacturer "${transmission.manufacturerId}", not variant manufacturer "${variantManufacturerId}"`;
  }
  if (engine.manufacturerId !== transmission.manufacturerId) {
    return `Engine "${engine.id}" (${engine.manufacturerId}) and transmission "${transmission.id}" (${transmission.manufacturerId}) belong to different manufacturers`;
  }
  if (
    transmission.compatibleEngineIds !== undefined &&
    !transmission.compatibleEngineIds.includes(engine.id)
  ) {
    return `Transmission "${transmission.id}" (${transmission.name}) is not compatible with individual engine "${engine.id}" (${engine.engineCode})`;
  }
  if (
    engine.fuelType === 'Hybrid (Petrol/Electric)' &&
    transmission.type !== 'ecvt'
  ) {
    return `Hybrid engine "${engine.id}" (${engine.engineCode}) cannot pair with non-eCVT transmission "${transmission.id}" (${transmission.name})`;
  }
  if (
    engine.fuelType !== 'Hybrid (Petrol/Electric)' &&
    transmission.type === 'ecvt'
  ) {
    return `Non-hybrid engine "${engine.id}" (${engine.engineCode}) cannot pair with hybrid e-CVT transmission "${transmission.id}"`;
  }
  if (
    engine.ignitionType === 'compression' &&
    (transmission.type === 'cvt' || transmission.type === 'ecvt')
  ) {
    return `Compression-ignition diesel engine "${engine.id}" (${engine.engineCode}) cannot pair with CVT/e-CVT transmission "${transmission.id}"`;
  }
  return null;
}

export function validateCatalogIntegrity(
  dataset: VehicleCatalogDataset = VEHICLE_CATALOG_DATASET
): CatalogIntegrityResult {
  const issues: CatalogIntegrityIssue[] = [];

  // 1. Validate Zod schemas for all records
  const validateSchemas = <T extends { id: string }>(
    records: readonly T[],
    entity: string,
    schema: {
      safeParse: (d: unknown) => {
        success: boolean;
        error?: { issues: Array<{ message: string }> };
      };
    }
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

  // 5. Verify engines, transmissions, ECUs -> manufacturer and transmission.compatibleEngineIds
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
    if (trans.compatibleEngineIds) {
      checkDuplicateStringEntries(
        trans.compatibleEngineIds,
        'transmission',
        trans.id,
        'compatibleEngineIds',
        issues
      );
      for (const engId of trans.compatibleEngineIds) {
        const eng = engineMap.get(engId);
        if (!eng) {
          issues.push({
            entity: 'transmission',
            recordId: trans.id,
            message: `Transmission "${trans.id}" compatibleEngineIds references missing engine "${engId}"`,
          });
        } else if (eng.manufacturerId !== trans.manufacturerId) {
          issues.push({
            entity: 'transmission',
            recordId: trans.id,
            message: `Transmission "${trans.id}" (${trans.manufacturerId}) compatibleEngineIds references cross-manufacturer engine "${engId}" (${eng.manufacturerId})`,
          });
        }
      }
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

  // Track vehicle identity + powertrain signatures to detect duplicate market variants
  const seenIdentityPowertrainKeys = new Map<string, string>();
  const seenVariantSignatures = new Map<string, string>();

  // 6. Verify market variants referential integrity, manufacturer ownership, powertrain pairings & duplicates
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

    // Check every engine belongs to the variant's manufacturer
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
        if (eng.manufacturerId !== variant.manufacturerId) {
          issues.push({
            entity: 'marketVariant',
            recordId: variant.id,
            message: `Variant "${variant.id}" (${variant.manufacturerId}) references engine "${eng.id}" belonging to "${eng.manufacturerId}"`,
          });
        }
        variantEngines.push(eng);
      }
    }

    // Check every transmission belongs to the variant's manufacturer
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
        if (tr.manufacturerId !== variant.manufacturerId) {
          issues.push({
            entity: 'marketVariant',
            recordId: variant.id,
            message: `Variant "${variant.id}" (${variant.manufacturerId}) references transmission "${tr.id}" belonging to "${tr.manufacturerId}"`,
          });
        }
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

    // Validate individual engine/transmission combinations
    const combinationsToValidate: PowertrainCombination[] =
      variant.powertrainCombinations !== undefined
        ? variant.powertrainCombinations
        : variant.engineIds.flatMap((engineId) =>
            variant.transmissionIds.map((transmissionId) => ({
              engineId,
              transmissionId,
            }))
          );

    if (variant.powertrainCombinations !== undefined) {
      if (variant.powertrainCombinations.length === 0) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" defines empty powertrainCombinations`,
        });
      }
      const pairSeen = new Set<string>();
      for (const combo of variant.powertrainCombinations) {
        const pairKey = `${combo.engineId}|${combo.transmissionId}`;
        if (pairSeen.has(pairKey)) {
          issues.push({
            entity: 'marketVariant',
            recordId: variant.id,
            message: `Variant "${variant.id}" has duplicate powertrainCombination (${combo.engineId}, ${combo.transmissionId})`,
          });
        }
        pairSeen.add(pairKey);

        if (!variant.engineIds.includes(combo.engineId)) {
          issues.push({
            entity: 'marketVariant',
            recordId: variant.id,
            message: `Variant "${variant.id}" powertrainCombination references engine "${combo.engineId}" not in variant.engineIds`,
          });
        }
        if (!variant.transmissionIds.includes(combo.transmissionId)) {
          issues.push({
            entity: 'marketVariant',
            recordId: variant.id,
            message: `Variant "${variant.id}" powertrainCombination references transmission "${combo.transmissionId}" not in variant.transmissionIds`,
          });
        }
      }

      const defaultSupported = variant.powertrainCombinations.some(
        (c) =>
          c.engineId === variant.defaultEngineId &&
          c.transmissionId === variant.defaultTransmissionId
      );
      if (!defaultSupported) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" default powertrain (${variant.defaultEngineId}, ${variant.defaultTransmissionId}) is missing from powertrainCombinations`,
        });
      }

      for (const engId of variant.engineIds) {
        if (!variant.powertrainCombinations.some((c) => c.engineId === engId)) {
          issues.push({
            entity: 'marketVariant',
            recordId: variant.id,
            message: `Variant "${variant.id}" engine "${engId}" has no entry in powertrainCombinations`,
          });
        }
      }
      for (const trId of variant.transmissionIds) {
        if (!variant.powertrainCombinations.some((c) => c.transmissionId === trId)) {
          issues.push({
            entity: 'marketVariant',
            recordId: variant.id,
            message: `Variant "${variant.id}" transmission "${trId}" has no entry in powertrainCombinations`,
          });
        }
      }
    }

    for (const combo of combinationsToValidate) {
      const eng = engineMap.get(combo.engineId);
      const tr = transMap.get(combo.transmissionId);
      if (eng && tr) {
        const comboError = validateIndividualPowertrainCombination(
          eng,
          tr,
          variant.manufacturerId
        );
        if (comboError) {
          issues.push({
            entity: 'marketVariant',
            recordId: variant.id,
            message: comboError,
          });
        }
      }
    }

    // Duplicate vehicle identity + powertrain configuration detection
    const normalizedChassis = variant.chassisCode.trim().toUpperCase();
    const sortedEngines = [...variant.engineIds].sort().join(',');
    const sortedTransmissions = [...variant.transmissionIds].sort().join(',');
    const fullSignature = `${variant.market}|${variant.generationId}|${normalizedChassis}|${sortedEngines}|${sortedTransmissions}`;
    const existingVariant = seenVariantSignatures.get(fullSignature);
    if (existingVariant && existingVariant !== variant.id) {
      issues.push({
        entity: 'marketVariant',
        recordId: variant.id,
        message: `Duplicate vehicle identity/powertrain configuration: "${variant.id}" duplicates "${existingVariant}" (${variant.market}, ${variant.generationId}, ${normalizedChassis})`,
      });
    } else {
      seenVariantSignatures.set(fullSignature, variant.id);
    }

    for (const combo of combinationsToValidate) {
      const comboKey = `${variant.market}|${variant.generationId}|${normalizedChassis}|${combo.engineId}|${combo.transmissionId}`;
      const existingComboOwner = seenIdentityPowertrainKeys.get(comboKey);
      if (existingComboOwner && existingComboOwner !== variant.id) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Duplicate market/generation/chassis/powertrain combination (${variant.market}, ${variant.generationId}, ${normalizedChassis}, ${combo.engineId}, ${combo.transmissionId}) already defined by "${existingComboOwner}"`,
        });
      } else {
        seenIdentityPowertrainKeys.set(comboKey, variant.id);
      }
    }

    // Check every ECU belongs to the variant's manufacturer
    for (const ecuId of variant.ecuProfileIds) {
      const ecu = ecuMap.get(ecuId);
      if (!ecu) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" references missing ecuProfileId "${ecuId}"`,
        });
      } else if (ecu.manufacturerId !== variant.manufacturerId) {
        issues.push({
          entity: 'marketVariant',
          recordId: variant.id,
          message: `Variant "${variant.id}" (${variant.manufacturerId}) references ECU "${ecu.id}" belonging to "${ecu.manufacturerId}"`,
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

  // 7. Verify capability profiles -> variant, ECU association/set equality, and evidence separation
  for (const cap of dataset.capabilityProfiles) {
    const variant = variantMap.get(cap.variantId);
    if (!variant) {
      issues.push({
        entity: 'capabilityProfile',
        recordId: cap.id,
        message: `Capability profile "${cap.id}" references missing variantId "${cap.variantId}"`,
      });
    } else {
      if (variant.isSimulatedExample && cap.compatibilityStatus === 'verified') {
        issues.push({
          entity: 'capabilityProfile',
          recordId: cap.id,
          message: `Simulated variant "${variant.id}" capability profile cannot have "verified" status`,
        });
      }

      // Check 4: Every ECU referenced by capability profile must be associated with parent variant
      for (const ecuId of cap.ecuProfileIds) {
        if (!variant.ecuProfileIds.includes(ecuId)) {
          issues.push({
            entity: 'capabilityProfile',
            recordId: cap.id,
            message: `Capability profile "${cap.id}" references ECU "${ecuId}" which is not associated with parent variant "${variant.id}"`,
          });
        }
      }

      // Check 5: Capability profile ECU set must match parent variant ECU set unless explicitly documented exception exists
      const missingFromCap = variant.ecuProfileIds.filter(
        (ecuId) => !cap.ecuProfileIds.includes(ecuId)
      );
      if (missingFromCap.length > 0) {
        const hasException = Boolean(
          cap.ecuSetExceptionNote && cap.ecuSetExceptionNote.trim().length > 0
        );
        if (!hasException) {
          issues.push({
            entity: 'capabilityProfile',
            recordId: cap.id,
            message: `Capability profile "${cap.id}" ECU set differs from parent variant "${variant.id}" (missing: ${missingFromCap.join(', ')}) without an ecuSetExceptionNote`,
          });
        }
      }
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
      } else {
        if (variant && ecu.manufacturerId !== variant.manufacturerId) {
          issues.push({
            entity: 'capabilityProfile',
            recordId: cap.id,
            message: `Capability profile "${cap.id}" references ECU "${ecuId}" belonging to "${ecu.manufacturerId}", not "${variant.manufacturerId}"`,
          });
        }
        if (!cap.ecuAddresses.includes(ecu.ecuAddress)) {
          issues.push({
            entity: 'capabilityProfile',
            recordId: cap.id,
            message: `Capability profile "${cap.id}" ecuAddresses omits "${ecu.ecuAddress}" from ECU "${ecuId}"`,
          });
        }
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

    const hasInspectableSupport = (ev: CompatibilityEvidenceRecord): boolean =>
      ev.evidenceScope === 'vehicle_specific' &&
      ev.dateChecked !== null &&
      (ev.sourceUrl !== null ||
        Boolean(ev.testRecordRef && ev.testRecordRef.trim().length > 0)) &&
      (ev.sourceType !== 'field_observation' ||
        ev.evidenceScope === 'vehicle_specific');

    const hasVerifiedVehicleEvidence = linkedEvidence.some(
      (ev) => hasInspectableSupport(ev) && ev.verificationStatus === 'verified'
    );
    const hasPartiallyOrVerifiedVehicleEvidence = linkedEvidence.some(
      (ev) =>
        hasInspectableSupport(ev) &&
        (ev.verificationStatus === 'partially_verified' ||
          ev.verificationStatus === 'verified')
    );

    if (cap.compatibilityStatus === 'verified' && !hasVerifiedVehicleEvidence) {
      issues.push({
        entity: 'capabilityProfile',
        recordId: cap.id,
        message: `Capability profile "${cap.id}" claims "verified" without verified vehicle-specific evidence`,
      });
    }
    if (
      cap.compatibilityStatus === 'partially_verified' &&
      !hasPartiallyOrVerifiedVehicleEvidence
    ) {
      issues.push({
        entity: 'capabilityProfile',
        recordId: cap.id,
        message: `Capability profile "${cap.id}" claims "partially_verified" without vehicle-specific evidence (standards-level references are insufficient)`,
      });
    }

    for (const sys of cap.supportedSystems) {
      if (sys.status === 'verified' && !hasVerifiedVehicleEvidence) {
        issues.push({
          entity: 'capabilityProfile',
          recordId: cap.id,
          message: `Capability profile "${cap.id}" system "${sys.system}" claims "verified" without verified vehicle-specific evidence`,
        });
      }
      if (
        sys.status === 'partially_verified' &&
        !hasPartiallyOrVerifiedVehicleEvidence
      ) {
        issues.push({
          entity: 'capabilityProfile',
          recordId: cap.id,
          message: `Capability profile "${cap.id}" system "${sys.system}" claims "partially_verified" without vehicle-specific evidence`,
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
