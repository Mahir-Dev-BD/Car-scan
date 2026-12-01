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
            powertrainCombinations: [
              { engineId: 'toyota-1nz-fe', transmissionId: 'toyota-ecvt' },
            ],
          },
        ],
      });
      expect(duplicatedAndMixed.valid).toBe(false);
      expect(duplicatedAndMixed.issues.some((i) => i.message.includes('Duplicate'))).toBe(true);
      expect(
        duplicatedAndMixed.issues.some((i) =>
          i.message.includes('not compatible with individual engine')
        )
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

  describe('9. Milestone 2.2: Catalog integrity hardening negative tests', () => {
    it('rejects a Toyota variant referencing a Honda engine', () => {
      const result = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        marketVariants: VEHICLE_CATALOG_DATASET.marketVariants.map((v) =>
          v.id === 'toyota-corolla-nze161-bd'
            ? {
                ...v,
                engineIds: ['honda-l15b7'],
                defaultEngineId: 'honda-l15b7',
                powertrainCombinations: [
                  { engineId: 'honda-l15b7', transmissionId: 'toyota-super-cvti' },
                  { engineId: 'honda-l15b7', transmissionId: 'toyota-5mt' },
                ],
              }
            : v
        ),
      });
      expect(result.valid).toBe(false);
      expect(
        result.issues.some(
          (i) =>
            i.recordId === 'toyota-corolla-nze161-bd' &&
            i.message.includes('honda-l15b7') &&
            i.message.includes('honda')
        )
      ).toBe(true);
    });

    it('rejects a Toyota variant referencing a Honda transmission', () => {
      const result = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        marketVariants: VEHICLE_CATALOG_DATASET.marketVariants.map((v) =>
          v.id === 'toyota-corolla-nze161-bd'
            ? {
                ...v,
                transmissionIds: ['honda-cvt'],
                defaultTransmissionId: 'honda-cvt',
                powertrainCombinations: [
                  { engineId: 'toyota-1nz-fe', transmissionId: 'honda-cvt' },
                ],
              }
            : v
        ),
      });
      expect(result.valid).toBe(false);
      expect(
        result.issues.some(
          (i) =>
            i.recordId === 'toyota-corolla-nze161-bd' &&
            i.message.includes('honda-cvt') &&
            i.message.includes('honda')
        )
      ).toBe(true);
    });

    it('rejects a Toyota variant referencing a Honda ECU', () => {
      const result = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        marketVariants: VEHICLE_CATALOG_DATASET.marketVariants.map((v) =>
          v.id === 'toyota-corolla-nze161-bd'
            ? {
                ...v,
                ecuProfileIds: ['ecu-civic-fc1'],
              }
            : v
        ),
      });
      expect(result.valid).toBe(false);
      expect(
        result.issues.some(
          (i) =>
            i.recordId === 'toyota-corolla-nze161-bd' &&
            i.message.includes('ecu-civic-fc1') &&
            i.message.includes('honda')
        )
      ).toBe(true);
    });

    it("rejects a capability profile referencing another variant's ECU and enforces ECU set parity unless documented", () => {
      const otherVariantEcu = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        capabilityProfiles: VEHICLE_CATALOG_DATASET.capabilityProfiles.map((c) =>
          c.id === 'cap-corolla-nze161-bd'
            ? {
                ...c,
                ecuProfileIds: ['ecu-corolla-nze161', 'ecu-camry-xv70'],
              }
            : c
        ),
      });
      expect(otherVariantEcu.valid).toBe(false);
      expect(
        otherVariantEcu.issues.some(
          (i) =>
            i.recordId === 'cap-corolla-nze161-bd' &&
            i.message.includes('ecu-camry-xv70') &&
            i.message.includes('not associated with parent variant')
        )
      ).toBe(true);

      // Variant has two ECUs, capability profile omits one without an exception note -> rejected
      const mismatchedSetWithoutException = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        marketVariants: VEHICLE_CATALOG_DATASET.marketVariants.map((v) =>
          v.id === 'toyota-corolla-nze161-bd'
            ? {
                ...v,
                ecuProfileIds: ['ecu-corolla-nze161', 'ecu-corolla-nke165'],
              }
            : v
        ),
      });
      expect(mismatchedSetWithoutException.valid).toBe(false);
      expect(
        mismatchedSetWithoutException.issues.some(
          (i) =>
            i.recordId === 'cap-corolla-nze161-bd' &&
            i.message.includes('without an ecuSetExceptionNote')
        )
      ).toBe(true);

      // Same subset mismatch with explicit ecuSetExceptionNote -> accepted
      const mismatchedSetWithException = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        marketVariants: VEHICLE_CATALOG_DATASET.marketVariants.map((v) =>
          v.id === 'toyota-corolla-nze161-bd'
            ? {
                ...v,
                ecuProfileIds: ['ecu-corolla-nze161', 'ecu-corolla-nke165'],
              }
            : v
        ),
        capabilityProfiles: VEHICLE_CATALOG_DATASET.capabilityProfiles.map((c) =>
          c.id === 'cap-corolla-nze161-bd'
            ? {
                ...c,
                ecuSetExceptionNote: 'Secondary ECU omitted in generic Mode 01-09 scan scope.',
              }
            : c
        ),
      });
      expect(mismatchedSetWithException.valid).toBe(true);
    });

    it('validates individual engine/transmission combinations beyond hybrid vs non-hybrid', () => {
      // Same manufacturer (Toyota), both non-hybrid petrol engines, but Super CVT-i compatibleEngineIds excludes 1TR-FE-style separate engine
      const extraToyotaEngine = {
        id: 'toyota-2zr-fe-test',
        manufacturerId: 'toyota',
        engineCode: '2ZR-FE',
        displacementCc: 1798,
        cylinders: 4,
        aspiration: 'naturally_aspirated' as const,
        fuelType: 'Petrol' as const,
        ignitionType: 'spark' as const,
        emissionsStandard: null,
        notes: 'Test non-hybrid engine excluded from 1NZ-FE 5MT.',
      };

      const badIndividualCombo = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        engines: [...VEHICLE_CATALOG_DATASET.engines, extraToyotaEngine],
        marketVariants: VEHICLE_CATALOG_DATASET.marketVariants.map((v) =>
          v.id === 'toyota-corolla-nze161-bd'
            ? {
                ...v,
                engineIds: ['toyota-1nz-fe', 'toyota-2zr-fe-test'],
                powertrainCombinations: [
                  { engineId: 'toyota-1nz-fe', transmissionId: 'toyota-super-cvti' },
                  { engineId: 'toyota-1nz-fe', transmissionId: 'toyota-5mt' },
                  { engineId: 'toyota-2zr-fe-test', transmissionId: 'toyota-5mt' },
                ],
              }
            : v
        ),
      });
      expect(badIndividualCombo.valid).toBe(false);
      expect(
        badIndividualCombo.issues.some((i) =>
          i.message.includes('not compatible with individual engine "toyota-2zr-fe-test"')
        )
      ).toBe(true);

      // Also reject incompatible hybrid/non-hybrid pairing even if transmission.compatibleEngineIds were omitted
      const badHybridClassification = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        transmissions: VEHICLE_CATALOG_DATASET.transmissions.map((t) =>
          t.id === 'toyota-ecvt' ? { ...t, compatibleEngineIds: undefined } : t
        ),
        marketVariants: VEHICLE_CATALOG_DATASET.marketVariants.map((v) =>
          v.id === 'toyota-corolla-nze161-bd'
            ? {
                ...v,
                transmissionIds: ['toyota-ecvt'],
                defaultTransmissionId: 'toyota-ecvt',
                powertrainCombinations: [
                  { engineId: 'toyota-1nz-fe', transmissionId: 'toyota-ecvt' },
                ],
              }
            : v
        ),
      });
      expect(badHybridClassification.valid).toBe(false);
      expect(
        badHybridClassification.issues.some((i) =>
          i.message.includes('cannot pair with hybrid e-CVT transmission')
        )
      ).toBe(true);
    });

    it('rejects duplicate market variant records sharing market, generation, chassis, and powertrain even with distinct IDs', () => {
      const originalVariant = VEHICLE_CATALOG_DATASET.marketVariants[0];
      const originalCap = VEHICLE_CATALOG_DATASET.capabilityProfiles.find(
        (c) => c.id === originalVariant.capabilityProfileId
      )!;

      const duplicateIdentityResult = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        capabilityProfiles: [
          ...VEHICLE_CATALOG_DATASET.capabilityProfiles,
          {
            ...originalCap,
            id: 'cap-corolla-nze161-bd-copy',
            variantId: 'toyota-corolla-nze161-bd-copy',
          },
        ],
        marketVariants: [
          ...VEHICLE_CATALOG_DATASET.marketVariants,
          {
            ...originalVariant,
            id: 'toyota-corolla-nze161-bd-copy',
            capabilityProfileId: 'cap-corolla-nze161-bd-copy',
          },
        ],
      });
      expect(duplicateIdentityResult.valid).toBe(false);
      expect(
        duplicateIdentityResult.issues.some((i) =>
          i.message.includes('Duplicate vehicle identity/powertrain configuration')
        )
      ).toBe(true);
    });

    it('rejects partially_verified claims without vehicle_specific evidence and separates standards_level evidence', () => {
      // 1. Standards-level evidence cannot claim vehicle_specific source or partially_verified status
      expect(() =>
        CompatibilityEvidenceRecordSchema.parse({
          id: 'ev-bad-standards-as-vehicle',
          sourceName: 'ISO 15031-5 Standard',
          sourceUrl: 'https://example.org/iso15031',
          sourceType: 'iso_sae_standard',
          evidenceScope: 'vehicle_specific',
          dateChecked: '2026-12-01',
          verificationStatus: 'partially_verified',
          supportedClaim: 'Improperly marks ISO standard as vehicle-specific.',
          notes: null,
        })
      ).toThrow();

      expect(() =>
        CompatibilityEvidenceRecordSchema.parse({
          id: 'ev-bad-field-as-standards',
          sourceName: 'Bench Log',
          sourceUrl: null,
          sourceType: 'field_observation',
          evidenceScope: 'standards_level',
          dateChecked: '2026-12-01',
          verificationStatus: 'unverified',
          supportedClaim: 'Field observation misplaced under standards_level.',
          notes: null,
        })
      ).toThrow();

      // 2. Capability profile claiming partially_verified backed only by standards_level / simulation evidence must fail
      const unbackedPartial = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        capabilityProfiles: VEHICLE_CATALOG_DATASET.capabilityProfiles.map((c) =>
          c.id === 'cap-corolla-nze161-bd'
            ? {
                ...c,
                compatibilityStatus: 'partially_verified',
                evidenceIds: ['ev-internal-sim-fixture', 'ev-sae-j1979-baseline'],
              }
            : c
        ),
      });
      expect(unbackedPartial.valid).toBe(false);
      expect(
        unbackedPartial.issues.some((i) =>
          i.message.includes('claims "partially_verified" without vehicle-specific evidence')
        )
      ).toBe(true);

      // 3. Individual system claiming partially_verified without vehicle-specific evidence also fails
      const unbackedSystemPartial = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        capabilityProfiles: VEHICLE_CATALOG_DATASET.capabilityProfiles.map((c) =>
          c.id === 'cap-corolla-nze161-bd'
            ? {
                ...c,
                supportedSystems: c.supportedSystems.map((s) =>
                  s.system === 'powertrain_ecm' ? { ...s, status: 'partially_verified' } : s
                ),
              }
            : c
        ),
      });
      expect(unbackedSystemPartial.valid).toBe(false);
      expect(
        unbackedSystemPartial.issues.some((i) =>
          i.message.includes('system "powertrain_ecm" claims "partially_verified"')
        )
      ).toBe(true);

      // 4. Proper vehicle_specific evidence with traceable testRecordRef backs partially_verified cleanly
      const properlyBackedPartial = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        evidence: [
          ...VEHICLE_CATALOG_DATASET.evidence,
          {
            id: 'ev-nze161-bench-check',
            sourceName: 'NZE161 Bench ECU Capture',
            sourceUrl: null,
            testRecordRef: 'LOG-NZE161-20261201-01',
            sourceType: 'field_observation',
            evidenceScope: 'vehicle_specific',
            dateChecked: '2026-12-01',
            verificationStatus: 'partially_verified',
            supportedClaim: 'Confirmed Mode 01/03 on one NZE161-1048219 ECM.',
            notes: null,
          },
        ],
        capabilityProfiles: VEHICLE_CATALOG_DATASET.capabilityProfiles.map((c) =>
          c.id === 'cap-corolla-nze161-bd'
            ? {
                ...c,
                compatibilityStatus: 'partially_verified',
                evidenceIds: ['ev-nze161-bench-check', 'ev-jdm-frame-convention'],
              }
            : c
        ),
      });
      expect(properlyBackedPartial.valid).toBe(true);

      // 5. Field observation without traceable testRecordRef/sourceUrl is rejected
      expect(() =>
        CompatibilityEvidenceRecordSchema.parse({
          id: 'ev-missing-traceable-ref',
          sourceName: 'Unreferenced Field Claim',
          sourceUrl: null,
          testRecordRef: null,
          sourceType: 'field_observation',
          evidenceScope: 'vehicle_specific',
          dateChecked: '2026-12-01',
          verificationStatus: 'partially_verified',
          supportedClaim: 'Unreferenced observation without test log ID or URL.',
          notes: null,
        })
      ).toThrow();

      // 6. Partially verified claim backed by field observation missing dateChecked or testRecordRef fails catalog integrity
      const unreferencedFieldPartial = validateCatalogIntegrity({
        ...VEHICLE_CATALOG_DATASET,
        evidence: [
          ...VEHICLE_CATALOG_DATASET.evidence,
          {
            id: 'ev-nze161-unreferenced',
            sourceName: 'NZE161 Unreferenced Observation',
            sourceUrl: null,
            sourceType: 'field_observation',
            evidenceScope: 'vehicle_specific',
            dateChecked: null,
            verificationStatus: 'partially_verified',
            supportedClaim: 'Missing dateChecked and testRecordRef.',
            notes: null,
          },
        ],
        capabilityProfiles: VEHICLE_CATALOG_DATASET.capabilityProfiles.map((c) =>
          c.id === 'cap-corolla-nze161-bd'
            ? {
                ...c,
                compatibilityStatus: 'partially_verified',
                evidenceIds: ['ev-nze161-unreferenced'],
              }
            : c
        ),
      });
      expect(unreferencedFieldPartial.valid).toBe(false);
    });
  });
});
