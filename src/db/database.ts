import Dexie, { type Table } from 'dexie';
import {
  decodeMode09CalibrationIdResponse,
  decodeMode09VinResponse,
  decodePidResponse,
  DiagnosticSessionSchema,
  type DiagnosticSession,
  type SessionAdapterKind,
  parseDtcResponse,
  parseFreezeFrameEntries,
} from '@kurumadiag/diagnostic-core';
import {
  COMPATIBILITY_EVIDENCE,
  type CompatibilityEvidenceRecord,
  MANUFACTURERS,
  type ManufacturerRecord,
  SIMULATED_JAPANESE_VEHICLES,
  type VehicleProfile,
  VehicleProfileSchema,
} from '@kurumadiag/vehicle-data';

export interface AppSettingsRecord {
  id: 'default';
  theme: 'light' | 'dark';
  unitSystem: 'metric' | 'imperial';
  pollingIntervalMs: number;
  selectedVehicleId: string;
  defaultMarketFilter: 'ALL' | 'JDM' | 'BD_IMPORT' | 'GLOBAL';
}

export const DEFAULT_SETTINGS: AppSettingsRecord = {
  id: 'default',
  theme: 'light',
  unitSystem: 'metric',
  pollingIntervalMs: 1000,
  selectedVehicleId: 'toyota-corolla-nze161-bd',
  defaultMarketFilter: 'ALL',
};

export class KurumaDiagDatabase extends Dexie {
  vehicles!: Table<VehicleProfile, string>;
  manufacturers!: Table<ManufacturerRecord, string>;
  compatibilityEvidence!: Table<CompatibilityEvidenceRecord, string>;
  sessions!: Table<DiagnosticSession, string>;
  settings!: Table<AppSettingsRecord, string>;

  constructor(dbName = 'KurumaDiagDB') {
    super(dbName);
    this.version(1).stores({
      vehicles: 'identity.id, identity.manufacturer, identity.market',
      sessions: 'id, vehicleId, startedAt, completedAt, status',
      settings: 'id',
    });

    this.version(2)
      .stores({
        vehicles: 'identity.id, identity.manufacturer, identity.market',
        sessions: 'id, vehicleId, startedAt, completedAt, status',
        settings: 'id',
      })
      .upgrade(async (tx) => {
        await tx.table('vehicles').clear();
        await tx.table('vehicles').bulkPut(SIMULATED_JAPANESE_VEHICLES);
        await tx
          .table('sessions')
          .toCollection()
          .modify((session: Record<string, unknown>) => {
            const snap = session.vehicleSnapshot as Record<string, unknown> | undefined;
            if (snap && !('standardVin' in snap)) {
              snap.standardVin = null;
              snap.japaneseFrameNumber = null;
              snap.ecuReportedIdentifier = null;
            }
            const info = session.vehicleInfo as Record<string, unknown> | null | undefined;
            if (info && 'vin' in info && !('standardVin' in info)) {
              const legacyVin = typeof info.vin === 'string' ? info.vin : null;
              info.standardVin = null;
              info.ecuReportedIdentifier = legacyVin;
              info.identifierStatus = legacyVin ? 'non_standard_identifier' : 'unsupported';
              delete info.vin;
            }
          });
      });

    this.version(3)
      .stores({
        vehicles:
          'identity.id, identity.manufacturer, identity.market, identity.variantId, capabilities.compatibilityStatus',
        manufacturers: 'id, name',
        compatibilityEvidence: 'id, sourceType, verificationStatus',
        sessions: 'id, vehicleId, startedAt, completedAt, status',
        settings: 'id',
      })
      .upgrade(async (tx) => {
        await tx.table('vehicles').bulkPut(SIMULATED_JAPANESE_VEHICLES);
        await tx.table('manufacturers').bulkPut(MANUFACTURERS);
        await tx.table('compatibilityEvidence').bulkPut(COMPATIBILITY_EVIDENCE);
      });

    this.version(4)
      .stores({
        vehicles:
          'identity.id, identity.manufacturer, identity.market, identity.variantId, capabilities.compatibilityStatus',
        manufacturers: 'id, name',
        compatibilityEvidence: 'id, sourceType, verificationStatus',
        sessions: 'id, vehicleId, startedAt, completedAt, status',
        settings: 'id',
      })
      .upgrade(async (tx) => {
        await tx.table('vehicles').bulkPut(SIMULATED_JAPANESE_VEHICLES);
        await tx.table('manufacturers').bulkPut(MANUFACTURERS);
        await tx.table('compatibilityEvidence').bulkPut(COMPATIBILITY_EVIDENCE);
      });

    this.version(5)
      .stores({
        vehicles:
          'identity.id, identity.manufacturer, identity.market, identity.variantId, capabilities.compatibilityStatus',
        manufacturers: 'id, name',
        compatibilityEvidence: 'id, sourceType, verificationStatus',
        sessions: 'id, vehicleId, startedAt, completedAt, status',
        settings: 'id',
      })
      .upgrade(async (tx) => {
        await tx.table('vehicles').bulkPut(SIMULATED_JAPANESE_VEHICLES);
        await tx.table('manufacturers').bulkPut(MANUFACTURERS);
        await tx.table('compatibilityEvidence').bulkPut(COMPATIBILITY_EVIDENCE);
      });

    this.version(6)
      .stores({
        vehicles:
          'identity.id, identity.manufacturer, identity.market, identity.variantId, capabilities.compatibilityStatus',
        manufacturers: 'id, name',
        compatibilityEvidence: 'id, sourceType, verificationStatus',
        sessions: 'id, vehicleId, startedAt, completedAt, status',
        settings: 'id',
      })
      .upgrade(async (tx) => {
        await tx
          .table('sessions')
          .toCollection()
          .modify((session: Record<string, unknown>) => {
            const info = session.adapterInfo as Record<string, unknown> | undefined;
            const rawKind =
              (typeof session.adapterKind === 'string' ? session.adapterKind : undefined) ??
              (info && typeof info.adapterKind === 'string' ? info.adapterKind : undefined);
            const resolvedKind: SessionAdapterKind =
              rawKind === 'simulated' || rawKind === 'physical' || rawKind === 'unknown'
                ? rawKind
                : session.isSimulated === true || info?.isSimulated === true
                ? 'simulated'
                : 'unknown';

            session.adapterKind = resolvedKind;
            if (info) {
              info.adapterKind = resolvedKind;
            }
          });
      });
  }
}

export const db = new KurumaDiagDatabase();

function createSeededSessions(): DiagnosticSession[] {
  const corolla = SIMULATED_JAPANESE_VEHICLES[0];
  const swift = SIMULATED_JAPANESE_VEHICLES[7];

  const t1 = '2026-11-28T09:14:22.000Z';
  const t2 = '2026-11-29T14:40:10.000Z';

  // Decode actual raw hex frames so even seeded history uses diagnostic-core decoders
  const corollaDtcs = [
    ...parseDtcResponse('03', '43 01 03 01', '7E8 (ECM-1NZFE-SIM)', 'iso15765_count').dtcs,
    ...parseDtcResponse('07', '47 01 01 71', '7E8 (ECM-1NZFE-SIM)', 'iso15765_count').dtcs,
  ];
  const corollaFreeze = parseFreezeFrameEntries(
    [
      { pid: '0C', rawHex: '42 0C 00 19 50' },
      { pid: '0D', rawHex: '42 0D 00 2A' },
      { pid: '05', rawHex: '42 05 00 7E' },
      { pid: '11', rawHex: '42 11 00 32' },
      { pid: '0F', rawHex: '42 0F 00 4A' },
      { pid: '04', rawHex: '42 04 00 62' },
    ],
    0,
    'P0301',
    t1
  );
  if (corollaDtcs[0]) {
    corollaDtcs[0].freezeFrame = corollaFreeze;
  }

  // Simulated Mode 09 response containing JDM frame number NZE161-1048219 (non-standard VIN)
  const corollaMode09Raw = '49 02 01 4E 5A 45 31 36 31 2D 31 30 34 38 32 31 39';
  const corollaMode09 = decodeMode09VinResponse(corollaMode09Raw);
  // Simulated Mode 09 PID 04 response containing 16-byte 0x00-padded 89663-12J40-SIM
  const corollaCalIdRaw = '49 04 01 38 39 36 36 33 2D 31 32 4A 34 30 2D 53 49 4D 00';
  const corollaCalId = decodeMode09CalibrationIdResponse(corollaCalIdRaw);

  const corollaSession: DiagnosticSession = {
    id: 'sim-session-seed-001',
    vehicleId: corolla.identity.id,
    vehicleSnapshot: {
      id: corolla.identity.id,
      manufacturer: corolla.identity.manufacturer,
      model: corolla.identity.model,
      generation: corolla.identity.generation,
      modelYear: corolla.identity.modelYear,
      standardVin: corolla.identity.standardVin,
      japaneseFrameNumber: corolla.identity.japaneseFrameNumber,
      chassisCode: corolla.identity.chassisCode,
      ecuReportedIdentifier: corollaMode09.ecuReportedIdentifier,
      market: corolla.identity.marketLabel,
      engine: corolla.identity.engine,
      fuelType: corolla.identity.fuelType,
      transmission: corolla.identity.transmission,
      isSimulatedExample: true,
    },
    adapterInfo: {
      id: 'sim-elm327-iso15765',
      name: 'KurumaDiag Simulated OBD-II Interface',
      adapterKind: 'simulated',
      transport: 'simulated',
      protocol: corolla.capabilities.supportedProtocols[0],
      isSimulated: true,
    },
    adapterKind: 'simulated',
    isSimulated: true,
    scenarioLabel: 'Misfire & Lean Trim Fault (P0301 / P0171)',
    startedAt: t1,
    completedAt: '2026-11-28T09:14:28.000Z',
    status: 'completed',
    vehicleInfo: {
      standardVin: corollaMode09.standardVin,
      ecuReportedIdentifier: corollaMode09.ecuReportedIdentifier,
      identifierStatus: corollaMode09.identifierStatus,
      identifierValidationError: corollaMode09.classificationNote ?? corollaMode09.errorReason,
      calibrationId: corollaCalId.calibrationId,
      calibrationIds: corollaCalId.calibrationIds,
      calibrationIdStatus: corollaCalId.calibrationIdStatus,
      ecuName: corolla.capabilities.ecuName,
      rawResponses: [corollaMode09Raw, corollaCalIdRaw],
      rawResponseDetails: [
        {
          pid: '02',
          requestHex: '09 02',
          responseHex: corollaMode09Raw,
          quality: corollaMode09.quality,
          source: 'ecu_response',
        },
        {
          pid: '04',
          requestHex: '09 04',
          responseHex: corollaCalIdRaw,
          quality: corollaCalId.quality,
          source: 'ecu_response',
        },
      ],
    },
    pidReadings: [
      decodePidResponse('01', '41 01 81 07 E5 00', { timestamp: t1 }),
      decodePidResponse('0C', '41 0C 0B B8', { timestamp: t1 }),
      decodePidResponse('0D', '41 0D 00', { timestamp: t1 }),
      decodePidResponse('05', '41 05 7F', { timestamp: t1 }),
      decodePidResponse('11', '41 11 27', { timestamp: t1 }),
      decodePidResponse('0F', '41 0F 4B', { timestamp: t1 }),
      decodePidResponse('04', '41 04 50', { timestamp: t1 }),
      decodePidResponse('0B', '7F 01 12', { timestamp: t1, supportStatus: 'unsupported' }),
    ],
    telemetrySeries: [
      { timestamp: '2026-11-28T09:14:22.000Z', pid: '0C', value: 742, unit: 'rpm' },
      { timestamp: '2026-11-28T09:14:24.000Z', pid: '0C', value: 785, unit: 'rpm' },
      { timestamp: '2026-11-28T09:14:26.000Z', pid: '0C', value: 718, unit: 'rpm' },
      { timestamp: '2026-11-28T09:14:28.000Z', pid: '0C', value: 750, unit: 'rpm' },
    ],
    dtcs: corollaDtcs,
    freezeFrames: [corollaFreeze],
    rawExchanges: [
      {
        id: 'ex-seed-0',
        timestamp: t1,
        mode: '09',
        pidOrSubfunction: '02',
        requestHex: '09 02',
        responseHex: corollaMode09Raw,
        quality: corollaMode09.quality,
        durationMs: 30,
        note: corollaMode09.classificationNote ?? corollaMode09.errorReason,
      },
      {
        id: 'ex-seed-0b',
        timestamp: t1,
        mode: '09',
        pidOrSubfunction: '04',
        requestHex: '09 04',
        responseHex: corollaCalIdRaw,
        quality: corollaCalId.quality,
        durationMs: 28,
      },
      {
        id: 'ex-seed-1',
        timestamp: t1,
        mode: '01',
        pidOrSubfunction: '0C',
        requestHex: '01 0C',
        responseHex: '41 0C 0B B8',
        quality: 'valid',
        durationMs: 32,
      },
      {
        id: 'ex-seed-2',
        timestamp: t1,
        mode: '03',
        pidOrSubfunction: '00',
        requestHex: '03',
        responseHex: '43 01 03 01',
        quality: 'valid',
        durationMs: 38,
      },
      {
        id: 'ex-seed-3',
        timestamp: t1,
        mode: '01',
        pidOrSubfunction: '0B',
        requestHex: '01 0B',
        responseHex: '7F 01 12',
        quality: 'unsupported',
        durationMs: 29,
        note: 'MAP PID unsupported on simulated 1NZ-FE fixture',
      },
    ],
    notes:
      'Simulated baseline example session demonstrating P0301 freeze-frame, JDM frame number preservation, and unsupported PID handling.',
  };

  const swiftDtcs = parseDtcResponse(
    '03',
    '43 01 01 28',
    '7E8 (ECM-K12C-SIM)',
    'iso15765_count'
  ).dtcs;
  const swiftFreeze = parseFreezeFrameEntries(
    [
      { pid: '0C', rawHex: '42 0C 00 1C E8' },
      { pid: '0D', rawHex: '42 0D 00 3A' },
      { pid: '05', rawHex: '42 05 00 6A' },
      { pid: '11', rawHex: '42 11 00 3E' },
      { pid: '0F', rawHex: '42 0F 00 43' },
      { pid: '04', rawHex: '42 04 00 6B' },
    ],
    0,
    'P0128',
    t2
  );
  if (swiftDtcs[0]) {
    swiftDtcs[0].freezeFrame = swiftFreeze;
  }

  const swiftMode09 = decodeMode09VinResponse('7F 09 11');

  const swiftSession: DiagnosticSession = {
    id: 'sim-session-seed-002',
    vehicleId: swift.identity.id,
    vehicleSnapshot: {
      id: swift.identity.id,
      manufacturer: swift.identity.manufacturer,
      model: swift.identity.model,
      generation: swift.identity.generation,
      modelYear: swift.identity.modelYear,
      standardVin: swift.identity.standardVin,
      japaneseFrameNumber: swift.identity.japaneseFrameNumber,
      chassisCode: swift.identity.chassisCode,
      ecuReportedIdentifier: null,
      market: swift.identity.marketLabel,
      engine: swift.identity.engine,
      fuelType: swift.identity.fuelType,
      transmission: swift.identity.transmission,
      isSimulatedExample: true,
    },
    adapterInfo: {
      id: 'sim-elm327-iso15765',
      name: 'KurumaDiag Simulated OBD-II Interface',
      adapterKind: 'simulated',
      transport: 'simulated',
      protocol: swift.capabilities.supportedProtocols[0],
      isSimulated: true,
    },
    adapterKind: 'simulated',
    isSimulated: true,
    scenarioLabel: 'Thermostat & Catalyst Fault (P0128 / P0420)',
    startedAt: t2,
    completedAt: '2026-11-29T14:40:15.000Z',
    status: 'completed',
    vehicleInfo: {
      standardVin: null,
      ecuReportedIdentifier: null,
      identifierStatus: swiftMode09.identifierStatus,
      identifierValidationError: swiftMode09.errorReason,
      calibrationId: null,
      calibrationIdStatus: 'unavailable',
      calibrationIdNote: 'Calibration ID unavailable (Mode 09 service unsupported on simulated JDM ZC83S fixture)',
      ecuName: swift.capabilities.ecuName,
      rawResponses: ['7F 09 11'],
      rawResponseDetails: [
        {
          pid: '02',
          requestHex: '09 02',
          responseHex: '7F 09 11',
          quality: swiftMode09.quality,
          source: 'ecu_response',
        },
      ],
    },
    pidReadings: [
      decodePidResponse('01', '41 01 81 07 E5 01', { timestamp: t2 }),
      decodePidResponse('0C', '41 0C 16 30', { timestamp: t2 }),
      decodePidResponse('0D', '41 0D 2C', { timestamp: t2 }),
      decodePidResponse('05', '41 05 6B', { timestamp: t2 }),
      decodePidResponse('11', '41 11 36', { timestamp: t2 }),
      decodePidResponse('0F', '41 0F 47', { timestamp: t2 }),
      decodePidResponse('04', '41 04 61', { timestamp: t2 }),
      decodePidResponse('10', '7F 01 12', { timestamp: t2, supportStatus: 'unsupported' }),
    ],
    telemetrySeries: [
      { timestamp: '2026-11-29T14:40:10.000Z', pid: '0C', value: 1410, unit: 'rpm' },
      { timestamp: '2026-11-29T14:40:12.000Z', pid: '0C', value: 1435, unit: 'rpm' },
      { timestamp: '2026-11-29T14:40:15.000Z', pid: '0C', value: 1420, unit: 'rpm' },
    ],
    dtcs: swiftDtcs,
    freezeFrames: [swiftFreeze],
    rawExchanges: [
      {
        id: 'ex-seed-4',
        timestamp: t2,
        mode: '09',
        pidOrSubfunction: '02',
        requestHex: '09 02',
        responseHex: '7F 09 11',
        quality: 'unsupported',
        durationMs: 28,
        note: 'Mode 09 unsupported on simulated JDM ZC83S fixture',
      },
      {
        id: 'ex-seed-5',
        timestamp: t2,
        mode: '03',
        pidOrSubfunction: '00',
        requestHex: '03',
        responseHex: '43 01 01 28',
        quality: 'valid',
        durationMs: 36,
      },
    ],
    notes:
      'Simulated JDM compact scan showing Mode 09 service unsupported and P0128 low coolant temp.',
  };

  return [corollaSession, swiftSession];
}

let initPromise: Promise<void> | null = null;

export async function ensureDatabaseSeeded(targetDb: KurumaDiagDatabase = db): Promise<void> {
  if (targetDb === db && initPromise) {
    return initPromise;
  }

  const run = async () => {
    const mfgCount = await targetDb.manufacturers.count();
    if (mfgCount === 0) {
      await targetDb.manufacturers.bulkPut(MANUFACTURERS);
    }

    const evCount = await targetDb.compatibilityEvidence.count();
    if (evCount === 0) {
      await targetDb.compatibilityEvidence.bulkPut(COMPATIBILITY_EVIDENCE);
    }

    const vehicleCount = await targetDb.vehicles.count();
    if (vehicleCount === 0) {
      for (const v of SIMULATED_JAPANESE_VEHICLES) {
        VehicleProfileSchema.parse(v);
      }
      await targetDb.vehicles.bulkPut(SIMULATED_JAPANESE_VEHICLES);
    }

    const settingsExisting = await targetDb.settings.get('default');
    if (!settingsExisting) {
      await targetDb.settings.put(DEFAULT_SETTINGS);
    }

    const sessionCount = await targetDb.sessions.count();
    if (sessionCount === 0) {
      const seeded = createSeededSessions();
      for (const s of seeded) {
        DiagnosticSessionSchema.parse(s);
      }
      await targetDb.sessions.bulkPut(seeded);
    }
  };

  if (targetDb === db) {
    initPromise = run();
    return initPromise;
  }
  return run();
}

export async function saveVehicleProfile(
  profile: VehicleProfile,
  targetDb: KurumaDiagDatabase = db
): Promise<VehicleProfile> {
  const validated = VehicleProfileSchema.parse(profile);
  await targetDb.vehicles.put(validated);
  return validated;
}

export async function getVehicleById(
  id: string,
  targetDb: KurumaDiagDatabase = db
): Promise<VehicleProfile | undefined> {
  await ensureDatabaseSeeded(targetDb);
  return targetDb.vehicles.get(id);
}

export async function deleteVehicleProfile(
  id: string,
  targetDb: KurumaDiagDatabase = db
): Promise<void> {
  await targetDb.vehicles.delete(id);
}

function normalizePersistedSession(session: DiagnosticSession): DiagnosticSession {
  const rawKind = session.adapterKind ?? session.adapterInfo?.adapterKind;
  const resolvedKind: SessionAdapterKind =
    rawKind === 'simulated' || rawKind === 'physical' || rawKind === 'unknown'
      ? rawKind
      : session.isSimulated === true || session.adapterInfo?.isSimulated === true
      ? 'simulated'
      : 'unknown';

  if (
    session.adapterKind === resolvedKind &&
    session.adapterInfo?.adapterKind === resolvedKind
  ) {
    return session;
  }

  return {
    ...session,
    adapterKind: resolvedKind,
    adapterInfo: {
      ...session.adapterInfo,
      adapterKind: resolvedKind,
    },
  };
}

export async function saveDiagnosticSession(
  session: DiagnosticSession,
  targetDb: KurumaDiagDatabase = db
): Promise<DiagnosticSession> {
  const validated = DiagnosticSessionSchema.parse(session);
  await targetDb.sessions.put(validated);
  return validated;
}

export async function getAllSessions(
  targetDb: KurumaDiagDatabase = db
): Promise<DiagnosticSession[]> {
  await ensureDatabaseSeeded(targetDb);
  const rows = await targetDb.sessions.orderBy('startedAt').reverse().toArray();
  return rows.map(normalizePersistedSession);
}

export async function getSessionById(
  id: string,
  targetDb: KurumaDiagDatabase = db
): Promise<DiagnosticSession | undefined> {
  await ensureDatabaseSeeded(targetDb);
  const row = await targetDb.sessions.get(id);
  return row ? normalizePersistedSession(row) : undefined;
}

export async function updateSessionNotes(
  id: string,
  notes: string,
  targetDb: KurumaDiagDatabase = db
): Promise<void> {
  await targetDb.sessions.update(id, { notes });
}

export async function deleteDiagnosticSession(
  id: string,
  targetDb: KurumaDiagDatabase = db
): Promise<void> {
  await targetDb.sessions.delete(id);
}

export async function resetSeededDatabase(
  targetDb: KurumaDiagDatabase = db
): Promise<void> {
  await targetDb.vehicles.clear();
  await targetDb.manufacturers.clear();
  await targetDb.compatibilityEvidence.clear();
  await targetDb.sessions.clear();
  await targetDb.settings.clear();
  initPromise = null;
  await ensureDatabaseSeeded(targetDb);
}
