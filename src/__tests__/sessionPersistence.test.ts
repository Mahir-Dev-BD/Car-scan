import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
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

    await saveDiagnosticSession(jdmSession, testDb);
    await updateSessionNotes(session.id, 'Verified thermostat inspection note', testDb);
    const updated = await getSessionById(session.id, testDb);
    expect(updated?.notes).toBe('Verified thermostat inspection note');

    await deleteDiagnosticSession(session.id, testDb);
    const afterDelete = await getSessionById(session.id, testDb);
    expect(afterDelete).toBeUndefined();
  });
});
