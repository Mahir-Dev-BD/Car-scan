import { describe, expect, it } from 'vitest';
import {
  assertCatalogIntegrity,
  classifyVehicleIdentifier,
  COMPATIBILITY_EVIDENCE,
  CompatibilityEvidenceRecordSchema,
  DIAGNOSTIC_CAPABILITY_PROFILES,
  DiagnosticCapabilityProfileRecordSchema,
  discoverVehicleVariants,
  ECU_PROFILES,
  EcuProfileRecordSchema,
  ENGINE_CONFIGURATIONS,
  EngineConfigurationRecordSchema,
  findVehicleById,
  getCompatibilityStatusLabel,
  getEnginesForVariant,
  getModelsForManufacturer,
  getTransmissionsForVariant,
  getVariantsForModel,
  getVehicleIntelligenceById,
  isValidJapaneseFrameNumber,
  MANUFACTURERS,
  ManufacturerRecordSchema,
  MARKET_VARIANTS,
  MarketVariantRecordSchema,
  ModelYearRangeSchema,
  resolveVehicleProfile,
  SIMULATED_JAPANESE_VEHICLES,
  TRANSMISSION_CONFIGURATIONS,
  TransmissionConfigurationRecordSchema,
  validateAndResolveVehicleProfile,
  validateCatalogIntegrity,
  VEHICLE_CATALOG_DATASET,
  VEHICLE_GENERATIONS,
  VEHICLE_MODELS,
  VehicleConfigurationError,
  VehicleGenerationRecordSchema,
  VehicleIdentitySchema,
  VehicleModelRecordSchema,
  VehicleProfileSchema,
} from '../index';

describe('Milestone 2.1: Vehicle Intelligence & Data Integrity', () => {
  describe('1. Normalized catalog & schema validation', () => {
    it('validates all 9 Japanese manufacturers and normalized entity tables against Zod schemas', () => {
      expect(MANUFACTURERS.length).toBe(9);
      const names = MANUFACTURERS.map((m) => m.name);
      expect(names).toEqual(
        expect.arrayContaining([
          'Toyota',
          'Lexus',
          'Honda',
          'Nissan',
          'Mitsubishi',
          'Mazda',
          'Suzuki',
          'Subaru',
          'Isuzu',
        ])
      );

      for (const m of MANUFACTURERS) {
        expect(() => ManufacturerRecordSchema.parse(m)).not.toThrow();
      }
      for (const model of VEHICLE_MODELS) {
        expect(() => VehicleModelRecordSchema.parse(model)).not.toThrow();
      }
      for (const gen of VEHICLE_GENERATIONS) {
        expect(() => VehicleGenerationRecordSchema.parse(gen)).not.toThrow();
      }
      for (const eng of ENGINE_CONFIGURATIONS) {
        expect(() => EngineConfigurationRecordSchema.parse(eng)).not.toThrow();
      }
      for (const trans of TRANSMISSION_CONFIGURATIONS) {
        expect(() => TransmissionConfigurationRecordSchema.parse(trans)).not.toThrow();
      }
      for (const ecu of ECU_PROFILES) {
        expect(() => EcuProfileRecordSchema.parse(ecu)).not.toThrow();
      }
      for (const ev of COMPATIBILITY_EVIDENCE) {
        expect(() => CompatibilityEvidenceRecordSchema.parse(ev)).not.toThrow();
      }
      for (const cap of DIAGNOSTIC_CAPABILITY_PROFILES) {
        expect(() => DiagnosticCapabilityProfileRecordSchema.parse(cap)).not.toThrow();
      }
      for (const variant of MARKET_VARIANTS) {
        expect(() => MarketVariantRecordSchema.parse(variant)).not.toThrow();
      }
      for (const profile of SIMULATED_JAPANESE_VEHICLES) {
        expect(() => VehicleProfileSchema.parse(profile)).not.toThrow();
      }
    });

    it('rejects invalid VehicleIdentity VINs, invalid frame numbers, and identity/capability ID mismatches', () => {
      const base = SIMULATED_JAPANESE_VEHICLES[0];

      expect(() =>
        VehicleIdentitySchema.parse({
          ...base.identity,
          standardVin: 'JTNBF4HK1I309184O',
        })
      ).toThrow();

      expect(() =>
        VehicleIdentitySchema.parse({
          ...base.identity,
          japaneseFrameNumber: 'INVALIDFRAME',
        })
      ).toThrow();

      expect(() =>
        VehicleProfileSchema.parse({
          identity: base.identity,
          capabilities: {
            ...base.capabilities,
            vehicleId: 'mismatched-id',
          },
        })
      ).toThrow();
    });
  });

  describe('2. Engine & transmission compatibility enforcement', () => {
    it('separates Corolla NZE161 petrol from NKE165 hybrid and forbids mixing engines/transmissions', () => {
      const nzeEngines = getEnginesForVariant('toyota-corolla-nze161-bd');
      const nzeTransmissions = getTransmissionsForVariant('toyota-corolla-nze161-bd');
      expect(nzeEngines.map((e) => e.id)).toEqual(['toyota-1nz-fe']);
      expect(nzeTransmissions.map((t) => t.id)).toEqual(['toyota-super-cvti', 'toyota-5mt']);

      const nkeEngines = getEnginesForVariant('toyota-corolla-nke165-bd');
      const nkeTransmissions = getTransmissionsForVariant('toyota-corolla-nke165-bd');
      expect(nkeEngines.map((e) => e.id)).toEqual(['toyota-1nz-fxe']);
      expect(nkeTransmissions.map((t) => t.id)).toEqual(['toyota-ecvt']);

      // Incompatible engine on NZE161 must throw / return error, never silently fall back
      expect(() =>
        resolveVehicleProfile('toyota-corolla-nze161-bd', {
          engineId: 'toyota-1nz-fxe',
        })
      ).toThrow(VehicleConfigurationError);

      const badEngineResult = validateAndResolveVehicleProfile('toyota-corolla-nze161-bd', {
        engineId: 'toyota-1nz-fxe',
      });
      expect(badEngineResult.ok).toBe(false);
      if (!badEngineResult.ok) {
        expect(badEngineResult.code).toBe('INCOMPATIBLE_ENGINE');
      }

      // Incompatible e-CVT transmission on NZE161 must be rejected
      const badTransResult = validateAndResolveVehicleProfile('toyota-corolla-nze161-bd', {
        transmissionId: 'toyota-ecvt',
      });
      expect(badTransResult.ok).toBe(false);
      if (!badTransResult.ok) {
        expect(badTransResult.code).toBe('INCOMPATIBLE_TRANSMISSION');
      }

      // Incompatible petrol engine / CVT on NKE165 hybrid must be rejected
      expect(() =>
        resolveVehicleProfile('toyota-corolla-nke165-bd', {
          engineId: 'toyota-1nz-fe',
        })
      ).toThrow(VehicleConfigurationError);
      expect(() =>
        resolveVehicleProfile('toyota-corolla-nke165-bd', {
          transmissionId: 'toyota-super-cvti',
        })
      ).toThrow(VehicleConfigurationError);

      // Valid combinations resolve cleanly
      const manualNze = resolveVehicleProfile('toyota-corolla-nze161-bd', {
        transmissionId: 'toyota-5mt',
        modelYear: 2015,
      });
      expect(manualNze?.identity.transmission).toBe('5-Speed Manual');
      expect(manualNze?.identity.engine).toContain('1NZ-FE');

      const hybridNke = resolveVehicleProfile('toyota-corolla-nke165-bd', {
        engineId: 'toyota-1nz-fxe',
        transmissionId: 'toyota-ecvt',
        modelYear: 2016,
      });
      expect(hybridNke?.identity.chassisCode).toBe('NKE165');
      expect(hybridNke?.identity.engine).toContain('1NZ-FXE');
    });
  });

  describe('3. Model-year range enforcement', () => {
    it('accepts valid boundary years and rejects out-of-range years without silent substitution', () => {
      // NZE161 production range: 2012..2019
      const firstYear = resolveVehicleProfile('toyota-corolla-nze161-bd', {
        modelYear: 2012,
      });
      expect(firstYear?.identity.modelYear).toBe(2012);

      const finalYear = resolveVehicleProfile('toyota-corolla-nze161-bd', {
        modelYear: 2019,
      });
      expect(finalYear?.identity.modelYear).toBe(2019);

      // Invalid year before production
      const beforeStart = validateAndResolveVehicleProfile('toyota-corolla-nze161-bd', {
        modelYear: 2011,
      });
      expect(beforeStart.ok).toBe(false);
      if (!beforeStart.ok) {
        expect(beforeStart.code).toBe('INVALID_MODEL_YEAR');
      }
      expect(() =>
        resolveVehicleProfile('toyota-corolla-nze161-bd', { modelYear: 2011 })
      ).toThrow(VehicleConfigurationError);

      // Invalid year after production
      const afterEnd = validateAndResolveVehicleProfile('toyota-corolla-nze161-bd', {
        modelYear: 2020,
      });
      expect(afterEnd.ok).toBe(false);
      if (!afterEnd.ok) {
        expect(afterEnd.code).toBe('INVALID_MODEL_YEAR');
      }

      // Open-ended production range: mazda-3-bp-global (2019..null)
      const openStart = resolveVehicleProfile('mazda-3-bp-global', { modelYear: 2019 });
      expect(openStart?.identity.modelYear).toBe(2019);
      const openCurrent = resolveVehicleProfile('mazda-3-bp-global', { modelYear: 2026 });
      expect(openCurrent?.identity.modelYear).toBe(2026);

      expect(() =>
        resolveVehicleProfile('mazda-3-bp-global', { modelYear: 2018 })
      ).toThrow(VehicleConfigurationError);
      expect(() =>
        resolveVehicleProfile('mazda-3-bp-global', { modelYear: 2040 })
      ).toThrow(VehicleConfigurationError);
      expect(() =>
        resolveVehicleProfile('mazda-3-bp-global', { modelYear: 2020.5 })
      ).toThrow(VehicleConfigurationError);
    });
  });

  describe('4. Conservative identifier classification', () => {
    it('preserves rawInput & normalized value and distinguishes VIN, recognized JDM frame, recognized chassis, unknown, and invalid', () => {
      // Valid ISO VIN (not in catalog)
      const uncatalogedVin = classifyVehicleIdentifier('  1hgcm82633a004352 ');
      expect(uncatalogedVin.kind).toBe('standard_vin');
      expect(uncatalogedVin.rawInput).toBe('  1hgcm82633a004352 ');
      expect(uncatalogedVin.normalized).toBe('1HGCM82633A004352');
      expect(uncatalogedVin.standardVin).toBe('1HGCM82633A004352');
      expect(uncatalogedVin.isCatalogMatch).toBe(false);
      expect(uncatalogedVin.matchedVariantIds).toEqual([]);

      // Valid ISO VIN matching a simulated catalog fixture
      const catalogVin = classifyVehicleIdentifier('jtnbf4hk1l3091842');
      expect(catalogVin.kind).toBe('standard_vin');
      expect(catalogVin.isCatalogMatch).toBe(true);
      expect(catalogVin.matchedVariantIds).toEqual(['toyota-camry-xv70-global']);

      // Recognized Japanese frame number
      const frame = classifyVehicleIdentifier(' nze161-1048219 ');
      expect(frame.kind).toBe('recognized_japanese_frame');
      expect(frame.rawInput).toBe(' nze161-1048219 ');
      expect(frame.normalized).toBe('NZE161-1048219');
      expect(frame.standardVin).toBeNull();
      expect(frame.japaneseFrameNumber).toBe('NZE161-1048219');
      expect(frame.extractedChassisPrefix).toBe('NZE161');
      expect(frame.isCatalogMatch).toBe(true);
      expect(frame.matchedVariantIds).toEqual(['toyota-corolla-nze161-bd']);

      // Recognized catalog chassis code
      const chassis = classifyVehicleIdentifier('nke165');
      expect(chassis.kind).toBe('recognized_chassis_code');
      expect(chassis.extractedChassisPrefix).toBe('NKE165');
      expect(chassis.isCatalogMatch).toBe(true);
      expect(chassis.matchedVariantIds).toEqual(['toyota-corolla-nke165-bd']);

      // Arbitrary 2-8 char strings must NOT be classified as recognized chassis codes
      const arbitraryWord = classifyVehicleIdentifier('FOOBAR1');
      expect(arbitraryWord.kind).toBe('unknown_identifier');
      expect(arbitraryWord.isCatalogMatch).toBe(false);
      expect(arbitraryWord.extractedChassisPrefix).toBeNull();

      const numericOnly = classifyVehicleIdentifier('123456');
      expect(numericOnly.kind).toBe('unknown_identifier');
      expect(numericOnly.isCatalogMatch).toBe(false);

      // Uncataloged syntactic JDM frame stays unknown_identifier without claiming a catalog match
      const uncatalogedFrame = classifyVehicleIdentifier('NHP10-6142890');
      expect(uncatalogedFrame.kind).toBe('unknown_identifier');
      expect(uncatalogedFrame.isCatalogMatch).toBe(false);
      expect(uncatalogedFrame.isSyntacticJapaneseFrame).toBe(true);
      expect(uncatalogedFrame.matchedVariantIds).toEqual([]);

      // Invalid identifiers
      expect(classifyVehicleIdentifier('JTNBF4HK1I309184Q').kind).toBe('invalid');
      expect(classifyVehicleIdentifier('XYZ-999999').kind).toBe('invalid');
      expect(classifyVehicleIdentifier('NZE161-').kind).toBe('invalid');
      expect(classifyVehicleIdentifier('NZE161-ABC').kind).toBe('invalid');
      expect(classifyVehicleIdentifier('A').kind).toBe('invalid');
      expect(classifyVehicleIdentifier('NZE161@123').kind).toBe('invalid');

      expect(isValidJapaneseFrameNumber('SK9-041902')).toBe(true);
      expect(isValidJapaneseFrameNumber('XYZ-999999')).toBe(false);
      expect(isValidJapaneseFrameNumber('JTNBF4HK1L3091842')).toBe(false);
    });

    it('never coerces JDM/BD-import frame numbers into standardVin fields', () => {
      const corollaBd = findVehicleById('toyota-corolla-nze161-bd');
      const nke165Bd = findVehicleById('toyota-corolla-nke165-bd');
      const swiftJdm = findVehicleById('suzuki-swift-zc83s-jdm');

      expect(corollaBd?.identity.standardVin).toBeNull();
      expect(corollaBd?.identity.japaneseFrameNumber).toBe('NZE161-1048219');

      expect(nke165Bd?.identity.standardVin).toBeNull();
      expect(nke165Bd?.identity.japaneseFrameNumber).toBe('NKE165-7041289');

      expect(swiftJdm?.identity.standardVin).toBeNull();
      expect(swiftJdm?.identity.japaneseFrameNumber).toBe('ZC83S-182745');
      expect(swiftJdm?.identity.ecuReportedIdentifier).toBeNull();
    });
  });

  describe('5. Market-specific variant separation & cascading discovery', () => {
    it('keeps E160 NZE161 petrol, E160 NKE165 hybrid, and Global E210 Corolla distinct', () => {
      const corollaVariants = getVariantsForModel('toyota-corolla');
      expect(corollaVariants.map((v) => v.id)).toEqual(
        expect.arrayContaining([
          'toyota-corolla-nze161-bd',
          'toyota-corolla-nke165-bd',
          'toyota-corolla-zwe211-global',
        ])
      );

      const bdVariants = discoverVehicleVariants({ market: 'BD_IMPORT' });
      const globalVariants = discoverVehicleVariants({ market: 'GLOBAL' });
      expect(bdVariants.every((v) => v.market === 'BD_IMPORT')).toBe(true);
      expect(globalVariants.every((v) => v.market === 'GLOBAL')).toBe(true);
    });

    it('supports cascading lookup across manufacturer, model, year, and full intelligence resolution', () => {
      const toyotaModels = getModelsForManufacturer('toyota');
      expect(toyotaModels.map((m) => m.name)).toEqual(
        expect.arrayContaining(['Corolla', 'Camry'])
      );

      const resolved = getVehicleIntelligenceById('isuzu-dmax-rg01-global');
      expect(resolved?.manufacturer?.name).toBe('Isuzu');
      expect(resolved?.engine?.ignitionType).toBe('compression');

      const customHybrid = resolveVehicleProfile('toyota-corolla-nke165-bd', {
        id: 'user-nke165-custom',
        modelYear: 2018,
        engineId: 'toyota-1nz-fxe',
        transmissionId: 'toyota-ecvt',
        japaneseFrameNumber: 'NKE165-7012345',
        chassisCode: 'NKE165',
        ecuReportedIdentifier: null,
        recordOrigin: 'user_local',
        compatibilityStatus: 'unverified',
      });
      expect(customHybrid).not.toBeNull();
      const resolvedCustom = getVehicleIntelligenceById(
        'user-nke165-custom',
        customHybrid ? [customHybrid] : []
      );
      expect(resolvedCustom?.engine?.engineCode).toBe('1NZ-FXE');
      expect(resolvedCustom?.transmission?.type).toBe('ecvt');
      expect(resolvedCustom?.vehicleProfile.capabilities.compatibilityStatus).toBe('unverified');
    });
  });

  describe('6. Compatibility status, unsupported capabilities & nullable specs', () => {
    it('forbids simulated fixtures from carrying verified status and preserves unsupported systems', () => {
      const base = SIMULATED_JAPANESE_VEHICLES[0];
      expect(() =>
        VehicleProfileSchema.parse({
          ...base,
          capabilities: {
            ...base.capabilities,
            compatibilityStatus: 'verified',
          },
        })
      ).toThrow();

      expect(getCompatibilityStatusLabel('simulated_example')).toBe('Simulated Example');
      expect(getCompatibilityStatusLabel('unverified')).toBe('Unverified');

      const swift = findVehicleById('suzuki-swift-zc83s-jdm');
      expect(swift?.capabilities.supportedServices).not.toContain('09');
      expect(swift?.capabilities.supportedSystems?.find((s) => s.system === 'abs_vsc')?.supported).toBe(
        false
      );
      expect(swift?.capabilities.manufacturerSpecificAvailability?.status).toBe('unavailable');
    });

    it('validates nullable unknown specifications cleanly', () => {
      expect(
        ModelYearRangeSchema.parse({ startYear: 2019, endYear: null, notes: null }).endYear
      ).toBeNull();
      expect(() => ModelYearRangeSchema.parse({ startYear: 2022, endYear: 2019 })).toThrow();

      const unknownEngine = EngineConfigurationRecordSchema.parse({
        id: 'eng-unknown-test',
        manufacturerId: 'suzuki',
        engineCode: 'R06A',
        displacementCc: null,
        cylinders: null,
        aspiration: null,
        fuelType: 'Petrol',
        ignitionType: 'spark',
        emissionsStandard: null,
        notes: null,
      });
      expect(unknownEngine.emissionsStandard).toBeNull();
    });
  });

  describe('7. Evidence provenance & distinction from vehicle compatibility', () => {
    it('separates simulation fixtures from unchecked standards-level evidence and forbids unverified URLs claiming verification', () => {
      const corollaIntel = getVehicleIntelligenceById('toyota-corolla-nze161-bd');
      const evidence = corollaIntel?.evidence ?? [];
      expect(evidence.length).toBeGreaterThanOrEqual(2);

      const simEv = evidence.find((e) => e.id === 'ev-internal-sim-fixture');
      expect(simEv?.evidenceScope).toBe('simulation_fixture');
      expect(simEv?.verificationStatus).toBe('simulated_example');

      const jdmEv = evidence.find((e) => e.id === 'ev-jdm-frame-convention');
      expect(jdmEv?.evidenceScope).toBe('standards_level');
      expect(jdmEv?.sourceUrl).toBeNull();
      expect(jdmEv?.dateChecked).toBeNull();
      expect(jdmEv?.verificationStatus).toBe('unverified');
      expect(jdmEv?.supportedClaim.length).toBeGreaterThan(10);

      // Standards-level or missing-URL external evidence cannot claim verified / partially_verified
      expect(() =>
        CompatibilityEvidenceRecordSchema.parse({
          id: 'ev-invalid-claim',
          sourceName: 'Unchecked External Claim',
          sourceUrl: null,
          sourceType: 'iso_sae_standard',
          evidenceScope: 'standards_level',
          dateChecked: null,
          verificationStatus: 'partially_verified',
          supportedClaim: 'Claim without external check',
          notes: null,
        })
      ).toThrow();
    });
  });

  describe('8. Automated catalog referential integrity validation', () => {
    it('passes referential integrity across the entire production catalog dataset', () => {
      const result = validateCatalogIntegrity(VEHICLE_CATALOG_DATASET);
      expect(result.issues).toEqual([]);
      expect(result.valid).toBe(true);
      expect(() => assertCatalogIntegrity()).not.toThrow();
    });

    it('detects missing references, duplicate IDs, and invalid engine/transmission/evidence combinations', () => {
      // Missing model manufacturer
      const missingMfg = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        models: [
          ...VEHICLE_CATALOG_DATASET.models,
          {
            id: 'bad-model',
            manufacturerId: 'nonexistent-mfg',
            name: 'Ghost',
            bodyCategory: 'sedan',
            notes: null,
          },
        ],
      });
      expect(missingMfg.valid).toBe(false);
      expect(missingMfg.issues.some((i) => i.message.includes('nonexistent-mfg'))).toBe(true);

      // Duplicate variant ID + incompatible engine/transmission pairing
      const duplicatedAndMixed = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        marketVariants: [
          ...VEHICLE_CATALOG_DATASET.marketVariants,
          {
            ...VEHICLE_CATALOG_DATASET.marketVariants[0],
            engineIds: ['toyota-1nz-fe'],
            transmissionIds: ['toyota-ecvt'],
            defaultTransmissionId: 'toyota-ecvt',
          },
        ],
      });
      expect(duplicatedAndMixed.valid).toBe(false);
      expect(duplicatedAndMixed.issues.some((i) => i.message.includes('Duplicate'))).toBe(true);
      expect(
        duplicatedAndMixed.issues.some((i) => i.message.includes('hybrid e-CVT transmission'))
      ).toBe(true);

      // Missing capability, ECU, and evidence references + invalid defaultEngineId
      const missingRefs = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        marketVariants: [
          {
            ...VEHICLE_CATALOG_DATASET.marketVariants[0],
            engineIds: ['missing-engine'],
            defaultEngineId: 'toyota-1nz-fe',
            ecuProfileIds: ['missing-ecu'],
            capabilityProfileId: 'missing-cap',
          },
          ...VEHICLE_CATALOG_DATASET.marketVariants.slice(1),
        ],
        capabilityProfiles: [
          {
            ...VEHICLE_CATALOG_DATASET.capabilityProfiles[0],
            evidenceIds: ['missing-evidence'],
          },
          ...VEHICLE_CATALOG_DATASET.capabilityProfiles.slice(1),
        ],
      });
      expect(missingRefs.valid).toBe(false);
      expect(missingRefs.issues.some((i) => i.message.includes('missing-engine'))).toBe(true);
      expect(missingRefs.issues.some((i) => i.message.includes('missing-ecu'))).toBe(true);
      expect(missingRefs.issues.some((i) => i.message.includes('missing-cap'))).toBe(true);
      expect(missingRefs.issues.some((i) => i.message.includes('missing-evidence'))).toBe(true);
      expect(
        missingRefs.issues.some((i) => i.message.includes('not in variant.engineIds'))
      ).toBe(true);
    });
  });
});
