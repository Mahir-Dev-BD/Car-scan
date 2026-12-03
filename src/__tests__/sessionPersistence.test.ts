import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type {
  AdapterInfo,
  DiagnosticAdapter,
  DiagnosticRequest,
  DiagnosticResponse,
} from '@kurumadiag/adapter-interface';
import { DiagnosticSessionSchema } from '@kurumadiag/diagnostic-core';
import {
  resolveVehicleProfile,
  SIMULATED_JAPANESE_VEHICLES,
} from '@kurumadiag/vehicle-data';
import { SimulatedObdAdapter } from '@kurumadiag/simulator';
import {
  deleteDiagnosticSession,
  deleteVehicleProfile,
  ensureDatabaseSeeded,
  getAllSessions,
  getSessionById,
  getVehicleById,
  KurumaDiagDatabase,
  saveDiagnosticSession,
  saveVehicleProfile,
  updateSessionNotes,
} from '../db/database';
import { runFullDiagnosticScan } from '../services/diagnosticRunner';
import {
  formatAdapterKindLabel,
  formatSessionAdapterKindLabel,
  resolveSessionAdapterKind,
} from '../utils/adapterPresentation';

describe('Diagnostic session & Milestone 2 vehicle IndexedDB persistence', () => {
  it('seeds vehicles across all 9 manufacturers, manufacturers/evidence tables, saves scans, and manages custom vehicles', async () => {
    const testDb = new KurumaDiagDatabase(`KurumaDiagTest-${Date.now()}`);
    await ensureDatabaseSeeded(testDb);

    const seededVehicles = await testDb.vehicles.toArray();
    expect(seededVehicles.length).toBe(SIMULATED_JAPANESE_VEHICLES.length);
    expect(seededVehicles.length).toBe(13);

    const seededManufacturers = await testDb.manufacturers.toArray();
    expect(seededManufacturers.length).toBe(9);

    const seededEvidence = await testDb.compatibilityEvidence.toArray();
    expect(seededEvidence.length).toBe(3);

    const initialSessions = await getAllSessions(testDb);
    expect(initialSessions.length).toBeGreaterThanOrEqual(2);
    expect(initialSessions.some((s) => s.vehicleSnapshot.japaneseFrameNumber === 'NZE161-1048219')).toBe(
      true
    );

    // Save and reload an unverified user-registered JDM vehicle profile
    const customCorolla = resolveVehicleProfile('toyota-corolla-nze161-bd', {
      id: 'user-nze161-2016-test',
      modelYear: 2016,
      japaneseFrameNumber: 'NZE161-7054321',
      chassisCode: 'NZE161',
      ecuReportedIdentifier: null,
      recordOrigin: 'user_local',
      compatibilityStatus: 'unverified',
      disclaimer: 'User-entered unverified vehicle record stored locally.',
    });
    expect(customCorolla).not.toBeNull();
    if (!customCorolla) throw new Error('Expected custom Corolla profile');
    customCorolla.identity.isSimulatedExample = false;

    await saveVehicleProfile(customCorolla, testDb);
    const loadedVehicle = await getVehicleById('user-nze161-2016-test', testDb);
    expect(loadedVehicle?.identity.japaneseFrameNumber).toBe('NZE161-7054321');
    expect(loadedVehicle?.identity.standardVin).toBeNull();
    expect(loadedVehicle?.capabilities.compatibilityStatus).toBe('unverified');

    // Reject simulated fixture masquerading as verified
    const invalidVerifiedFixture = structuredClone(SIMULATED_JAPANESE_VEHICLES[0]);
    invalidVerifiedFixture.capabilities.compatibilityStatus = 'verified';
    await expect(saveVehicleProfile(invalidVerifiedFixture, testDb)).rejects.toThrow();

    await deleteVehicleProfile('user-nze161-2016-test', testDb);
    expect(await getVehicleById('user-nze161-2016-test', testDb)).toBeUndefined();

    // Run a live scan on a Global VIN vehicle (Civic FC1)
    const civic = SIMULATED_JAPANESE_VEHICLES[2];
    const adapter = new SimulatedObdAdapter({
      vehicleProfile: civic,
      scenario: 'thermostat_catalyst_fault',
      latencyMs: 2,
    });
    await adapter.connect();
    const { session } = await runFullDiagnosticScan(
      adapter,
      civic,
      'Thermostat & Catalyst Fault'
    );

    expect(session.vehicleSnapshot.standardVin).toBe('SHHFK7860KU004512');
    expect(session.vehicleSnapshot.japaneseFrameNumber).toBeNull();
    expect(session.vehicleInfo?.identifierStatus).toBe('valid_standard_vin');
    const pid01 = session.pidReadings.find((r) => r.pid === '01');
    expect(pid01?.monitorStatus?.milOn).toBe(true);
    expect(pid01?.monitorStatus?.incompleteMonitorCount).toBe(1);

    const saved = await saveDiagnosticSession(session, testDb);
    expect(saved.id).toBe(session.id);

    const fetched = await getSessionById(session.id, testDb);
    expect(fetched).toBeDefined();
    expect(fetched?.dtcs.map((d) => d.code)).toEqual(
      expect.arrayContaining(['P0128', 'P0420'])
    );
    expect(fetched?.freezeFrames.length).toBe(1);

    // Run a live scan on a BD-import JDM frame vehicle (Corolla NZE161)
    const corolla = SIMULATED_JAPANESE_VEHICLES[0];
    adapter.setVehicleProfile(corolla);
    adapter.setScenario('misfire_lean_fault');
    const { session: jdmSession } = await runFullDiagnosticScan(
      adapter,
      corolla,
      'Misfire & Lean Trim Fault'
    );
    expect(jdmSession.vehicleSnapshot.standardVin).toBeNull();
    expect(jdmSession.vehicleSnapshot.japaneseFrameNumber).toBe('NZE161-1048219');
    expect(jdmSession.vehicleInfo?.standardVin).toBeNull();
    expect(jdmSession.vehicleInfo?.ecuReportedIdentifier).toBe('NZE161-1048219');
    expect(jdmSession.vehicleInfo?.identifierStatus).toBe('non_standard_identifier');
    expect(jdmSession.status).toBe('completed');
    const jdmMode09Exchange = jdmSession.rawExchanges.find(
      (ex) => ex.mode === '09' && ex.pidOrSubfunction === '02'
    );
    expect(jdmMode09Exchange?.quality).toBe('valid');

    await saveDiagnosticSession(jdmSession, testDb);
    await updateSessionNotes(session.id, 'Verified thermostat inspection note', testDb);
    const updated = await getSessionById(session.id, testDb);
    expect(updated?.notes).toBe('Verified thermostat inspection note');

    await deleteDiagnosticSession(session.id, testDb);
    const afterDelete = await getSessionById(session.id, testDb);
    expect(afterDelete).toBeUndefined();
  });

  it('attributes freeze-frames strictly to Mode 02 PID 02 trigger DTC and leaves unknown triggers unattached', async () => {
    const corolla = SIMULATED_JAPANESE_VEHICLES[0];
    const adapter = new SimulatedObdAdapter({
      vehicleProfile: corolla,
      scenario: 'misfire_lean_fault',
      latencyMs: 1,
    });
    await adapter.connect();

    // Multiple stored DTCs where Mode 02 PID 02 specifically identifies P0171 (second stored DTC)
    adapter.setSimulatedDtcs(
      [
        { code: 'P0301', status: 'stored' },
        { code: 'P0171', status: 'stored' },
      ],
      'P0171'
    );
    const { session: multiDtcScan } = await runFullDiagnosticScan(
      adapter,
      corolla,
      'Multi-DTC Attribution Test'
    );
    const p0301 = multiDtcScan.dtcs.find((d) => d.code === 'P0301');
    const p0171 = multiDtcScan.dtcs.find((d) => d.code === 'P0171');
    expect(p0301).toBeDefined();
    expect(p0171).toBeDefined();
    expect(p0301?.freezeFrame).toBeUndefined();
    expect(p0171?.freezeFrame).toBeDefined();
    expect(p0171?.freezeFrame?.triggerDtc).toBe('P0171');
    expect(multiDtcScan.freezeFrames[0]?.triggerDtc).toBe('P0171');

    // Unknown trigger DTC (7F 02 12) preserves snapshot with triggerDtc: null and does not attach to any DTC
    adapter.setFreezeFrameTriggerDtc(null);
    const { session: unknownTriggerScan } = await runFullDiagnosticScan(
      adapter,
      corolla,
      'Unknown Trigger DTC Test'
    );
    expect(unknownTriggerScan.freezeFrames.length).toBe(1);
    expect(unknownTriggerScan.freezeFrames[0].triggerDtc).toBeNull();
    expect(unknownTriggerScan.dtcs.every((d) => d.freezeFrame === undefined)).toBe(true);
  });

  it('populates calibrationId strictly from Mode 09 PID 04 and marks unsupported protocols explicitly', async () => {
    const corolla = SIMULATED_JAPANESE_VEHICLES[0];

    function makeMockAdapter(
      protocol: string,
      responder: (req: DiagnosticRequest) => string
    ): DiagnosticAdapter {
      const info: AdapterInfo = {
        id: 'mock-adapter',
        name: 'Mock Test Adapter',
        adapterKind: 'simulated',
        transport: 'simulated',
        protocol,
        firmwareVersion: 'MOCK-v1.0',
        isSimulated: true,
      };
      return {
        getInfo: () => info,
        getStatus: () => 'connected',
        connect: async () => {},
        disconnect: async () => {},
        onStatusChange: () => () => {},
        sendRequest: async (req): Promise<DiagnosticResponse> => ({
          requestHex: req.rawCommand,
          rawHex: responder(req),
          receivedAt: '2026-12-01T10:00:00.000Z',
          durationMs: 2,
          status: 'ok',
        }),
      };
    }

    const encodeCalId16 = (cal: string) =>
      Array.from({ length: 16 }, (_, idx) =>
        (idx < cal.length ? cal.charCodeAt(idx) : 0x00)
          .toString(16)
          .toUpperCase()
          .padStart(2, '0')
      ).join(' ');

    // Adapter returns custom multi-CALID ("CUSTOM-CAL-999", "TCU-CAL-888") distinct from vehicle.capabilities.sampleCalibrationId
    const customCalHex = `49 04 02 ${encodeCalId16('CUSTOM-CAL-999')} ${encodeCalId16('TCU-CAL-888')}`;

    const customCalAdapter = makeMockAdapter('ISO 15765-4 CAN (11-bit, 500 kbps)', (req) => {
      if (req.mode === '09' && req.pid === '02') {
        return '49 02 01 4E 5A 45 31 36 31 2D 31 30 34 38 32 31 39';
      }
      if (req.mode === '09' && req.pid === '00') return '49 00 01 50 00 00 00';
      if (req.mode === '09' && req.pid === '04') return customCalHex;
      if (req.mode === '01' && req.pid === '00') return '41 00 80 00 00 00';
      if (req.mode === '01' && req.pid === '01') return '41 01 00 07 E5 00';
      if (req.mode === '01') return '7F 01 12';
      if (req.mode === '03') return '43 00 00 00';
      if (req.mode === '07') return '47 00 00 00';
      if (req.mode === '0A') return '4A 00 00 00';
      return 'NO DATA';
    });

    const { session: customCalSession } = await runFullDiagnosticScan(
      customCalAdapter,
      corolla,
      'Custom CALID Verification'
    );
    expect(customCalSession.vehicleInfo?.calibrationId).toBe('CUSTOM-CAL-999, TCU-CAL-888');
    expect(customCalSession.vehicleInfo?.calibrationIds).toEqual(['CUSTOM-CAL-999', 'TCU-CAL-888']);
    expect(customCalSession.vehicleInfo?.calibrationId).not.toBe(
      corolla.capabilities.sampleCalibrationId
    );
    expect(customCalSession.vehicleInfo?.calibrationIdStatus).toBe('valid');

    // Mode 09 PID 00 returning 7F 09 11 (unsupported service) skips PID 02 & 04 completely
    const m09UnsupportedRequests: string[] = [];
    const mode09UnsupportedAdapter = makeMockAdapter('ISO 9141-2', (req) => {
      if (req.mode === '09') {
        m09UnsupportedRequests.push(req.pid ?? '');
        return '7F 09 11';
      }
      if (req.mode === '01' && req.pid === '00') return '41 00 80 00 00 00';
      if (req.mode === '01' && req.pid === '01') return '41 01 00 07 E5 00';
      if (req.mode === '01') return '7F 01 12';
      if (req.mode === '03') return '43 03 01 01 71';
      if (req.mode === '07') return '47 00 00';
      if (req.mode === '0A') return '4A 00 00';
      return 'NO DATA';
    });

    const { session: iso9141Session } = await runFullDiagnosticScan(
      mode09UnsupportedAdapter,
      corolla,
      'Mode 09 Unsupported Service + ISO 9141-2 DTC Format'
    );
    expect(m09UnsupportedRequests).toEqual(['00']); // Did not query 09 02 or 09 04
    expect(iso9141Session.vehicleInfo?.identifierStatus).toBe('unsupported');
    expect(iso9141Session.vehicleInfo?.calibrationIdStatus).toBe('unsupported');
    expect(iso9141Session.status).toBe('completed');
    expect(iso9141Session.dtcs.map((d) => d.code)).toEqual(['P0301', 'P0171']);

    // Mode 09 PID 00 returning 7F 09 12 (unsupported PID) also skips PID 02 & 04
    const m09Pid12Requests: string[] = [];
    const mode09Pid12Adapter = makeMockAdapter('ISO 15765-4 CAN (11-bit, 500 kbps)', (req) => {
      if (req.mode === '09') {
        m09Pid12Requests.push(req.pid ?? '');
        return '7F 09 12';
      }
      if (req.mode === '01' && req.pid === '00') return '41 00 80 00 00 00';
      if (req.mode === '01' && req.pid === '01') return '41 01 00 07 E5 00';
      if (req.mode === '01') return '7F 01 12';
      if (req.mode === '03') return '43 00 00 00';
      if (req.mode === '07') return '47 00 00 00';
      if (req.mode === '0A') return '4A 00 00 00';
      return 'NO DATA';
    });
    const { session: m09Pid12Session } = await runFullDiagnosticScan(
      mode09Pid12Adapter,
      corolla,
      'Mode 09 PID 00 Unsupported PID'
    );
    expect(m09Pid12Requests).toEqual(['00']);
    expect(m09Pid12Session.vehicleInfo?.identifierStatus).toBe('unsupported');
    expect(m09Pid12Session.vehicleInfo?.calibrationIdStatus).toBe('unsupported');
    expect(m09Pid12Session.status).toBe('completed');

    // Mode 09 PID 00 returning 7F 09 22 (conditions not correct / unavailable) preserves error status and skips PID 02/04
    const m09UnavailableRequests: string[] = [];
    const mode09UnavailableAdapter = makeMockAdapter('ISO 15765-4 CAN (11-bit, 500 kbps)', (req) => {
      if (req.mode === '09') {
        m09UnavailableRequests.push(req.pid ?? '');
        return '7F 09 22';
      }
      if (req.mode === '01' && req.pid === '00') return '41 00 80 00 00 00';
      if (req.mode === '01' && req.pid === '01') return '41 01 00 07 E5 00';
      if (req.mode === '01') return '7F 01 12';
      if (req.mode === '03') return '43 00 00 00';
      if (req.mode === '07') return '47 00 00 00';
      if (req.mode === '0A') return '4A 00 00 00';
      return 'NO DATA';
    });
    const { session: m09UnavailableSession } = await runFullDiagnosticScan(
      mode09UnavailableAdapter,
      corolla,
      'Mode 09 PID 00 Unavailable'
    );
    expect(m09UnavailableRequests).toEqual(['00']);
    expect(m09UnavailableSession.vehicleInfo?.identifierStatus).toBe('error');
    expect(m09UnavailableSession.vehicleInfo?.calibrationIdStatus).toBe('unavailable');
    expect(m09UnavailableSession.status).toBe('partial_errors');

    // Mode 09 PID 00 returning NO DATA (unavailable without ECU error) also skips PID 02/04
    const m09NoDataRequests: string[] = [];
    const mode09NoDataAdapter = makeMockAdapter('ISO 15765-4 CAN (11-bit, 500 kbps)', (req) => {
      if (req.mode === '09') {
        m09NoDataRequests.push(req.pid ?? '');
        return 'NO DATA';
      }
      if (req.mode === '01' && req.pid === '00') return '41 00 80 00 00 00';
      if (req.mode === '01' && req.pid === '01') return '41 01 00 07 E5 00';
      if (req.mode === '01') return '7F 01 12';
      if (req.mode === '03') return '43 00 00 00';
      if (req.mode === '07') return '47 00 00 00';
      if (req.mode === '0A') return '4A 00 00 00';
      return 'NO DATA';
    });
    const { session: m09NoDataSession } = await runFullDiagnosticScan(
      mode09NoDataAdapter,
      corolla,
      'Mode 09 PID 00 NO DATA'
    );
    expect(m09NoDataRequests).toEqual(['00']);
    expect(m09NoDataSession.vehicleInfo?.identifierStatus).toBe('error');
    expect(m09NoDataSession.vehicleInfo?.calibrationIdStatus).toBe('unavailable');
    expect(m09NoDataSession.status).toBe('completed');

    // Partial Mode 09 bitmask (PID 02 only) + unsupported DTC protocol ('JOBD-Proprietary')
    const partialRequests: string[] = [];
    const unsupportedAdapter = makeMockAdapter('JOBD-Proprietary', (req) => {
      if (req.mode === '09') {
        partialRequests.push(req.pid ?? '');
        if (req.pid === '00') return '49 00 01 40 00 00 00'; // only PID 02 supported
        if (req.pid === '02') return '7F 09 12';
      }
      if (req.mode === '01' && req.pid === '00') return '41 00 80 00 00 00';
      if (req.mode === '01' && req.pid === '01') return '41 01 00 07 E5 00';
      if (req.mode === '01') return '7F 01 12';
      if (req.mode === '03') return '43 01 03 01';
      if (req.mode === '07') return '47 00';
      if (req.mode === '0A') return '4A 00';
      return 'NO DATA';
    });

    const { session: unsupportedSession } = await runFullDiagnosticScan(
      unsupportedAdapter,
      corolla,
      'Unsupported Protocol Verification'
    );
    expect(partialRequests).toEqual(['00', '02']); // Never requested 09 04
    expect(unsupportedSession.vehicleInfo?.calibrationId).toBeNull();
    expect(unsupportedSession.vehicleInfo?.calibrationIds).toEqual([]);
    expect(unsupportedSession.vehicleInfo?.calibrationIdStatus).toBe('unsupported');
    expect(unsupportedSession.dtcs).toEqual([]);
    const dtcExchanges = unsupportedSession.rawExchanges.filter(
      (ex) => ex.mode === '03' || ex.mode === '07' || ex.mode === '0A'
    );
    expect(dtcExchanges.length).toBe(3);
    expect(dtcExchanges.every((ex) => ex.quality === 'unsupported')).toBe(true);

    // Runner enforces ready lifecycle and preserves Unknown protocol without CAN fallback
    const simAdapter = new SimulatedObdAdapter({
      vehicleProfile: corolla,
      scenario: 'misfire_lean_fault',
      latencyMs: 2,
      faultInjection: { forceProtocolUnknown: true },
    });
    await expect(
      runFullDiagnosticScan(simAdapter, corolla, 'Disconnected Runner Reject')
    ).rejects.toThrow(/disconnected/i);

    await simAdapter.connect();
    const { session: unknownProtoSession } = await runFullDiagnosticScan(
      simAdapter,
      corolla,
      'Unknown Protocol Runner Verification'
    );
    expect(unknownProtoSession.adapterInfo.adapterKind).toBe('simulated');
    expect(unknownProtoSession.adapterInfo.isSimulated).toBe(true);
    expect(unknownProtoSession.isSimulated).toBe(true);
    expect(unknownProtoSession.adapterInfo.protocol).toBe('Unknown');
    expect(unknownProtoSession.adapterInfo.protocolIdentificationStatus).toBe('unknown');
    expect(unknownProtoSession.dtcs).toEqual([]);
    const unknownDtcExchanges = unknownProtoSession.rawExchanges.filter(
      (ex) => ex.mode === '03' || ex.mode === '07' || ex.mode === '0A'
    );
    expect(unknownDtcExchanges.every((ex) => ex.quality === 'unsupported')).toBe(true);
  });

  it('derives session.isSimulated from adapter metadata without confusing simulated vehicle fixtures with physical connections', async () => {
    const corollaFixture = SIMULATED_JAPANESE_VEHICLES[0]; // isSimulatedExample: true
    const userLocalCorolla = resolveVehicleProfile('toyota-corolla-nze161-bd', {
      id: 'user-local-nze161-phys-test',
      modelYear: 2016,
      japaneseFrameNumber: 'NZE161-7099999',
      chassisCode: 'NZE161',
      ecuReportedIdentifier: null,
      recordOrigin: 'user_local',
      compatibilityStatus: 'unverified',
      disclaimer: 'User-entered local vehicle.',
    });
    if (!userLocalCorolla) throw new Error('Expected user local Corolla profile');
    userLocalCorolla.identity.isSimulatedExample = false;

    const makePhysicalMockAdapter = (isSimulatedFlag: boolean): DiagnosticAdapter => {
      const info: AdapterInfo = {
        id: 'phys-usb-01',
        name: 'Mock Physical USB Adapter',
        adapterKind: 'physical',
        transport: 'web_serial',
        protocol: 'ISO 15765-4 CAN (11-bit, 500 kbps)',
        firmwareVersion: 'FW-1.0',
        isSimulated: isSimulatedFlag,
      };
      return {
        getInfo: () => info,
        getStatus: () => 'connected',
        getLifecycleState: () => 'ready',
        connect: async () => {},
        disconnect: async () => {},
        onStatusChange: () => () => {},
        sendRequest: async (req): Promise<DiagnosticResponse> => ({
          requestHex: req.rawCommand,
          rawHex:
            req.mode === '09' && req.pid === '00'
              ? '7F 09 11'
              : req.mode === '01' && req.pid === '00'
              ? '41 00 80 00 00 00'
              : req.mode === '01' && req.pid === '01'
              ? '41 01 00 07 E5 00'
              : req.mode === '01'
              ? '7F 01 12'
              : req.mode === '03'
              ? '43 00 00 00'
              : req.mode === '07'
              ? '47 00 00 00'
              : req.mode === '0A'
              ? '4A 00 00 00'
              : 'NO DATA',
          receivedAt: '2026-12-01T10:00:00.000Z',
          durationMs: 2,
          status: 'ok',
        }),
      };
    };

    // Physical adapter scanning a simulated vehicle fixture must STILL mark session as physical (isSimulated: false)
    // while preserving vehicleSnapshot.isSimulatedExample: true
    const physicalAdapter = makePhysicalMockAdapter(false);
    const { session: physicalWithFixture } = await runFullDiagnosticScan(
      physicalAdapter,
      corollaFixture,
      'Physical Adapter + Fixture Profile'
    );
    expect(physicalWithFixture.isSimulated).toBe(false);
    expect(physicalWithFixture.adapterInfo.adapterKind).toBe('physical');
    expect(physicalWithFixture.adapterInfo.isSimulated).toBe(false);
    expect(physicalWithFixture.vehicleSnapshot.isSimulatedExample).toBe(true);
    expect(physicalWithFixture.id.startsWith('diag-session-')).toBe(true);

    // Physical adapter scanning a user-local vehicle persists with both flags false
    const testDb = new KurumaDiagDatabase(`KurumaDiagPhysicalTest-${Date.now()}`);
    const { session: physicalWithUserVehicle } = await runFullDiagnosticScan(
      physicalAdapter,
      userLocalCorolla,
      'Physical Adapter + Local Vehicle'
    );
    expect(physicalWithUserVehicle.isSimulated).toBe(false);
    expect(physicalWithUserVehicle.vehicleSnapshot.isSimulatedExample).toBe(false);
    await saveDiagnosticSession(physicalWithUserVehicle, testDb);
    const reloaded = await getSessionById(physicalWithUserVehicle.id, testDb);
    expect(reloaded?.isSimulated).toBe(false);
    expect(reloaded?.adapterKind).toBe('physical');
    expect(reloaded?.adapterInfo.adapterKind).toBe('physical');

    // Inconsistent adapter metadata (adapterKind: 'physical', isSimulated: true) must be rejected
    const inconsistentAdapter = makePhysicalMockAdapter(true);
    await expect(
      runFullDiagnosticScan(inconsistentAdapter, corollaFixture, 'Inconsistent Metadata')
    ).rejects.toThrow(/Inconsistent adapter metadata/i);
  });

  it('preserves and displays all three adapter kinds (simulated, physical, unknown) without inferring physical from isSimulated === false', async () => {
    const corolla = SIMULATED_JAPANESE_VEHICLES[0];
    const testDb = new KurumaDiagDatabase(`KurumaDiagAdapterKinds-${Date.now()}`);

    const makeMockAdapter = (
      adapterKind: AdapterInfo['adapterKind'],
      isSimulated: boolean
    ): DiagnosticAdapter => {
      const info: AdapterInfo = {
        id: `mock-${adapterKind}`,
        name: `Mock ${adapterKind} adapter`,
        adapterKind,
        transport:
          adapterKind === 'simulated'
            ? 'simulated'
            : adapterKind === 'physical'
            ? 'web_serial'
            : 'unknown',
        protocol: 'Unknown',
        firmwareVersion: 'MOCK-1.0',
        isSimulated,
      };
      return {
        getInfo: () => info,
        getStatus: () => 'connected',
        getLifecycleState: () => 'ready',
        connect: async () => {},
        disconnect: async () => {},
        onStatusChange: () => () => {},
        sendRequest: async (req): Promise<DiagnosticResponse> => ({
          requestHex: req.rawCommand,
          rawHex:
            req.mode === '09' && req.pid === '00'
              ? '7F 09 11'
              : req.mode === '01' && req.pid === '00'
              ? '41 00 80 00 00 00'
              : req.mode === '01' && req.pid === '01'
              ? '41 01 00 07 E5 00'
              : req.mode === '01'
              ? '7F 01 12'
              : 'NO DATA',
          receivedAt: '2026-12-02T12:00:00.000Z',
          durationMs: 2,
          status: 'ok',
        }),
      };
    };

    // 1. Simulated adapter
    const simAdapter = new SimulatedObdAdapter({
      vehicleProfile: corolla,
      scenario: 'nominal_idle',
      latencyMs: 1,
    });
    await simAdapter.connect();
    const { session: simSession } = await runFullDiagnosticScan(
      simAdapter,
      corolla,
      'Simulated Kind Test'
    );
    expect(simSession.adapterKind).toBe('simulated');
    expect(simSession.adapterInfo.adapterKind).toBe('simulated');
    expect(simSession.isSimulated).toBe(true);
    await saveDiagnosticSession(simSession, testDb);

    // 2. Physical adapter
    const physicalAdapter = makeMockAdapter('physical', false);
    const { session: physicalSession } = await runFullDiagnosticScan(
      physicalAdapter,
      corolla,
      'Physical Kind Test'
    );
    expect(physicalSession.adapterKind).toBe('physical');
    expect(physicalSession.adapterInfo.adapterKind).toBe('physical');
    expect(physicalSession.isSimulated).toBe(false);
    await saveDiagnosticSession(physicalSession, testDb);

    // 3. Unknown adapter (isSimulated is false, MUST NOT be labeled physical)
    const unknownAdapter = makeMockAdapter('unknown', false);
    const { session: unknownSession } = await runFullDiagnosticScan(
      unknownAdapter,
      corolla,
      'Unknown Kind Test'
    );
    expect(unknownSession.adapterKind).toBe('unknown');
    expect(unknownSession.adapterInfo.adapterKind).toBe('unknown');
    expect(unknownSession.isSimulated).toBe(false);
    await saveDiagnosticSession(unknownSession, testDb);

    // Verify persisted round-trip retains all 3 adapterKind values
    const reloadedSim = await getSessionById(simSession.id, testDb);
    const reloadedPhysical = await getSessionById(physicalSession.id, testDb);
    const reloadedUnknown = await getSessionById(unknownSession.id, testDb);

    expect(reloadedSim?.adapterKind).toBe('simulated');
    expect(reloadedSim?.adapterInfo.adapterKind).toBe('simulated');
    expect(reloadedSim?.isSimulated).toBe(true);

    expect(reloadedPhysical?.adapterKind).toBe('physical');
    expect(reloadedPhysical?.adapterInfo.adapterKind).toBe('physical');
    expect(reloadedPhysical?.isSimulated).toBe(false);

    expect(reloadedUnknown?.adapterKind).toBe('unknown');
    expect(reloadedUnknown?.adapterInfo.adapterKind).toBe('unknown');
    expect(reloadedUnknown?.isSimulated).toBe(false);

    // Verify presentation labels for Dashboard, History, and Session Details
    expect(formatAdapterKindLabel('simulated')).toBe('Simulated adapter');
    expect(formatAdapterKindLabel('physical')).toBe('Physical adapter');
    expect(formatAdapterKindLabel('unknown')).toBe('Unknown adapter');

    expect(formatSessionAdapterKindLabel(reloadedSim!)).toBe('Simulated adapter');
    expect(formatSessionAdapterKindLabel(reloadedPhysical!)).toBe('Physical adapter');
    expect(formatSessionAdapterKindLabel(reloadedUnknown!)).toBe('Unknown adapter');

    // Never infer 'physical' from isSimulated === false when adapterKind is absent
    expect(resolveSessionAdapterKind({ isSimulated: false })).toBe('unknown');
    expect(formatSessionAdapterKindLabel({ isSimulated: false })).toBe('Unknown adapter');
    expect(
      resolveSessionAdapterKind({ isSimulated: false, adapterInfo: { isSimulated: false } })
    ).toBe('unknown');
    expect(resolveSessionAdapterKind({ isSimulated: true })).toBe('simulated');

    // Schema retains adapterKind and rejects contradictory adapterKind / isSimulated combinations
    const parsedUnknown = DiagnosticSessionSchema.parse(unknownSession);
    expect(parsedUnknown.adapterKind).toBe('unknown');
    expect(parsedUnknown.adapterInfo.adapterKind).toBe('unknown');

    expect(() =>
      DiagnosticSessionSchema.parse({
        ...unknownSession,
        isSimulated: true,
      })
    ).toThrow();
    expect(() =>
      DiagnosticSessionSchema.parse({
        ...unknownSession,
        adapterKind: 'physical',
      })
    ).toThrow();
  });

  it('excludes generated VitePWA dev-dist artifacts from version control', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const repoRoot = path.resolve(process.cwd());
    const gitignoreLines = fs
      .readFileSync(path.join(repoRoot, '.gitignore'), 'utf8')
      .split(/\r?\n/);
    expect(gitignoreLines).toContain('dev-dist/');
    expect(gitignoreLines).toContain('dist/');
  });
});
