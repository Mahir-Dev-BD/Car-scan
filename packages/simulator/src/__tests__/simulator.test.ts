import { describe, expect, it } from 'vitest';
import {
  AdapterError,
  isPhysicalProtocolVerified,
} from '@kurumadiag/adapter-interface';
import {
  decodeMode02TriggerDtc,
  decodeMode09CalibrationIdResponse,
  decodeMode09SupportedPidsBitmask,
  decodeMode09VinResponse,
  decodePidResponse,
  parseDtcResponse,
} from '@kurumadiag/diagnostic-core';
import { SIMULATED_JAPANESE_VEHICLES } from '@kurumadiag/vehicle-data';
import { SimulatedObdAdapter } from '@kurumadiag/simulator';

describe('SimulatedObdAdapter lifecycle and raw hex decoding', () => {
  const corolla = SIMULATED_JAPANESE_VEHICLES[0]; // BD import JDM frame NZE161-1048219
  const camry = SIMULATED_JAPANESE_VEHICLES[1]; // Global standard VIN JTNBF4HK1L3091842
  const swift = SIMULATED_JAPANESE_VEHICLES[7]; // JDM compact, Mode 09 unsupported

  it('rejects requests when disconnected and handles connect/disconnect lifecycle', async () => {
    const adapter = new SimulatedObdAdapter({
      vehicleProfile: corolla,
      latencyMs: 5,
    });

    expect(adapter.getStatus()).toBe('disconnected');
    await expect(
      adapter.sendRequest({ mode: '01', pid: '0C', rawCommand: '01 0C' })
    ).rejects.toThrow(AdapterError);

    const states: string[] = [];
    const unsubscribe = adapter.onStatusChange((s) => states.push(s));

    await adapter.connect();
    expect(adapter.getStatus()).toBe('connected');
    expect(states).toEqual(['connecting', 'connected']);

    await adapter.disconnect();
    expect(adapter.getStatus()).toBe('disconnected');
    unsubscribe();
  });

  it('returns raw hex frames that decode cleanly via diagnostic-core including PID 01 and zero-DTC padding', async () => {
    const adapter = new SimulatedObdAdapter({
      vehicleProfile: corolla,
      scenario: 'misfire_lean_fault',
      latencyMs: 5,
    });
    await adapter.connect();

    // PID 01 monitor status reflects stored P0301 (MIL ON, 1 stored DTC)
    const pid01Res = await adapter.sendRequest({
      mode: '01',
      pid: '01',
      rawCommand: '01 01',
    });
    const decoded01 = decodePidResponse('01', pid01Res.rawHex);
    expect(decoded01.quality).toBe('valid');
    expect(decoded01.monitorStatus?.milOn).toBe(true);
    expect(decoded01.monitorStatus?.dtcCount).toBe(1);
    expect(decoded01.monitorStatus?.ignitionType).toBe('spark');

    const rpmRes = await adapter.sendRequest({
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
    });
    expect(rpmRes.status).toBe('ok');
    expect(rpmRes.rawHex).toMatch(/^41 0C [0-9A-F]{2} [0-9A-F]{2}$/);

    const decodedRpm = decodePidResponse('0C', rpmRes.rawHex);
    expect(decodedRpm.quality).toBe('valid');
    expect(decodedRpm.value).toBeGreaterThan(500);

    // Unsupported PID 0B on Corolla 1NZ-FE fixture returns 7F 01 12
    const mapRes = await adapter.sendRequest({
      mode: '01',
      pid: '0B',
      rawCommand: '01 0B',
    });
    expect(mapRes.rawHex).toBe('7F 01 12');
    const decodedMap = decodePidResponse('0B', mapRes.rawHex);
    expect(decodedMap.quality).toBe('unsupported');
    expect(decodedMap.value).toBeNull();

    // Stored DTC P0301
    const dtcRes = await adapter.sendRequest({
      mode: '03',
      rawCommand: '03',
    });
    const parsedDtcs = parseDtcResponse(
      '03',
      dtcRes.rawHex,
      '7E8 (Simulated ECM)',
      'iso15765_count'
    );
    expect(parsedDtcs.quality).toBe('valid');
    expect(parsedDtcs.dtcs.map((d) => d.code)).toContain('P0301');

    // Mode 04 simulated clear clears active stored/pending simulated DTCs and returns valid even-length zero padding
    const clearRes = await adapter.sendRequest({ mode: '04', rawCommand: '04' });
    expect(clearRes.rawHex).toBe('44');
    const afterClear = await adapter.sendRequest({ mode: '03', rawCommand: '03' });
    expect(afterClear.rawHex).toBe('43 00 00 00');
    const parsedAfterClear = parseDtcResponse(
      '03',
      afterClear.rawHex,
      '7E8 (Simulated ECM)',
      'iso15765_count'
    );
    expect(parsedAfterClear.quality).toBe('valid');
    expect(parsedAfterClear.dtcs).toEqual([]);

    // PID 01 after Mode 04 clear should report MIL OFF and 0 stored DTCs
    const pid01After = await adapter.sendRequest({ mode: '01', pid: '01', rawCommand: '01 01' });
    const decoded01After = decodePidResponse('01', pid01After.rawHex);
    expect(decoded01After.monitorStatus?.milOn).toBe(false);
    expect(decoded01After.monitorStatus?.dtcCount).toBe(0);
  });

  it('distinguishes standard VINs, Japanese frame numbers, and unsupported Mode 09 responses', async () => {
    const adapter = new SimulatedObdAdapter({
      vehicleProfile: camry,
      latencyMs: 5,
    });
    await adapter.connect();

    const camry09 = await adapter.sendRequest({ mode: '09', pid: '02', rawCommand: '09 02' });
    const camryDecoded = decodeMode09VinResponse(camry09.rawHex);
    expect(camryDecoded.identifierStatus).toBe('valid_standard_vin');
    expect(camryDecoded.standardVin).toBe('JTNBF4HK1L3091842');

    adapter.setVehicleProfile(corolla);
    const corolla09 = await adapter.sendRequest({ mode: '09', pid: '02', rawCommand: '09 02' });
    const corollaDecoded = decodeMode09VinResponse(corolla09.rawHex);
    expect(corollaDecoded.identifierStatus).toBe('non_standard_identifier');
    expect(corollaDecoded.standardVin).toBeNull();
    expect(corollaDecoded.ecuReportedIdentifier).toBe('NZE161-1048219');

    adapter.setVehicleProfile(swift);
    const swift09 = await adapter.sendRequest({ mode: '09', pid: '02', rawCommand: '09 02' });
    expect(swift09.rawHex).toBe('7F 09 11');
    const swiftDecoded = decodeMode09VinResponse(swift09.rawHex);
    expect(swiftDecoded.identifierStatus).toBe('unsupported');
    expect(swiftDecoded.standardVin).toBeNull();
  });

  it('simulates timeouts, malformed responses, and connection failures', async () => {
    const adapter = new SimulatedObdAdapter({
      vehicleProfile: corolla,
      latencyMs: 5,
      faultInjection: { forceConnectionFailure: true },
    });

    await expect(adapter.connect()).rejects.toThrow(/connection failure/i);
    expect(adapter.getStatus()).toBe('error');

    adapter.setFaultInjection({ forceConnectionFailure: false, injectTimeout: true });
    await adapter.connect();
    const timeoutRes = await adapter.sendRequest({
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
      timeoutMs: 100,
    });
    expect(timeoutRes.status).toBe('timeout');
    expect(timeoutRes.errorCode).toBe('TIMEOUT');

    adapter.setFaultInjection({ injectTimeout: false, injectMalformedFrame: true });
    const badRes = await adapter.sendRequest({
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
    });
    expect(badRes.status).toBe('malformed');
    const decodedBad = decodePidResponse('0C', badRes.rawHex);
    expect(decodedBad.quality).toBe('malformed');
    expect(decodedBad.value).toBeNull();
  });

  it('responds to Mode 02 PID 02 trigger DTC and Mode 09 PID 00/04 calibration ID requests', async () => {
    const adapter = new SimulatedObdAdapter({
      vehicleProfile: corolla,
      scenario: 'misfire_lean_fault',
      latencyMs: 5,
    });
    await adapter.connect();

    // Mode 09 PID 00 bitmask & PID 04 calibration ID
    const m0900 = await adapter.sendRequest({ mode: '09', pid: '00', rawCommand: '09 00' });
    const decodedBitmask = decodeMode09SupportedPidsBitmask(m0900.rawHex);
    expect(decodedBitmask.ok).toBe(true);
    expect(decodedBitmask.supportedPids).toContain('04');

    const m0904 = await adapter.sendRequest({ mode: '09', pid: '04', rawCommand: '09 04' });
    // Header (49 04 01) + 16-byte NUL-padded CALID record = 19 bytes total
    expect(m0904.rawHex.split(' ')).toHaveLength(19);
    const decodedCal = decodeMode09CalibrationIdResponse(m0904.rawHex);
    expect(decodedCal.quality).toBe('valid');
    expect(decodedCal.calibrationId).toBe('89663-12J40-SIM');
    expect(decodedCal.calibrationIds).toEqual(['89663-12J40-SIM']);

    // Multi-CALID profile encodes 2 x 16-byte slots = 35 bytes total (49 04 02 + 32 bytes)
    const multiCalProfile = structuredClone(corolla);
    multiCalProfile.capabilities.sampleCalibrationId = '89663-12J40-SIM, 89665-12010-SIM';
    adapter.setVehicleProfile(multiCalProfile);
    const m0904Multi = await adapter.sendRequest({ mode: '09', pid: '04', rawCommand: '09 04' });
    expect(m0904Multi.rawHex.split(' ')).toHaveLength(35);
    const decodedMultiCal = decodeMode09CalibrationIdResponse(m0904Multi.rawHex);
    expect(decodedMultiCal.quality).toBe('valid');
    expect(decodedMultiCal.calibrationIds).toEqual(['89663-12J40-SIM', '89665-12010-SIM']);
    adapter.setVehicleProfile(corolla);

    // Mode 02 PID 02 reflects custom trigger DTC vs unknown trigger (null)
    adapter.setSimulatedDtcs(
      [
        { code: 'P0301', status: 'stored' },
        { code: 'P0171', status: 'stored' },
      ],
      'P0171'
    );
    const triggerRes = await adapter.sendRequest({
      mode: '02',
      pid: '02',
      frameNumber: 0,
      rawCommand: '02 02 00',
    });
    const decodedTrigger = decodeMode02TriggerDtc(triggerRes.rawHex);
    expect(decodedTrigger.quality).toBe('valid');
    expect(decodedTrigger.triggerDtc).toBe('P0171');

    adapter.setFreezeFrameTriggerDtc(null);
    const unknownTriggerRes = await adapter.sendRequest({
      mode: '02',
      pid: '02',
      frameNumber: 0,
      rawCommand: '02 02 00',
    });
    expect(unknownTriggerRes.rawHex).toBe('7F 02 12');
    const decodedUnknown = decodeMode02TriggerDtc(unknownTriggerRes.rawHex);
    expect(decodedUnknown.triggerDtc).toBeNull();
    expect(decodedUnknown.quality).toBe('unsupported');
  });

  it('integrates with TransportBackedAdapter lifecycle, protocol identification, unexpected disconnect, and safety guards', async () => {
    const adapter = new SimulatedObdAdapter({
      vehicleProfile: corolla,
      scenario: 'nominal_idle',
      latencyMs: 5,
    });

    expect(adapter.getLifecycleState()).toBe('disconnected');
    expect(adapter.getInfo().adapterKind).toBe('simulated');
    expect(adapter.getInfo().isSimulated).toBe(true);
    expect(adapter.getProtocolIdentification().status).toBe('unknown');

    const lifecycleHistory: string[] = [];
    const unsub = adapter.onLifecycleChange((state) => lifecycleHistory.push(state));

    await adapter.connect();
    expect(adapter.getLifecycleState()).toBe('ready');
    expect(lifecycleHistory).toEqual(['connecting', 'connected', 'initializing', 'ready']);
    const simProto = adapter.getProtocolIdentification();
    expect(simProto.status).toBe('identified');
    expect(simProto.source).toBe('simulated');
    expect(isPhysicalProtocolVerified(simProto)).toBe(false);
    expect(simProto.protocolId).toBe(
      'iso_15765_4_can_11bit_500kbps'
    );

    // Explicit simulatedProtocol override simulates ISO 9141-2 with 'simulated' provenance
    await adapter.disconnect();
    adapter.setSimulatedProtocol('ISO 9141-2');
    await adapter.connect();
    const klineProto = adapter.getProtocolIdentification();
    expect(klineProto.status).toBe('identified');
    expect(klineProto.source).toBe('simulated');
    expect(klineProto.protocolId).toBe('iso_9141_2');
    expect(isPhysicalProtocolVerified(klineProto)).toBe(false);

    // Profile with no configured protocols and no override preserves unknown (never assumes CAN)
    await adapter.disconnect();
    adapter.setSimulatedProtocol(undefined);
    const noProtoProfile = structuredClone(corolla);
    noProtoProfile.capabilities.supportedProtocols = [];
    adapter.setVehicleProfile(noProtoProfile);
    await adapter.connect();
    expect(adapter.getProtocolIdentification().status).toBe('unknown');
    expect(adapter.getProtocolIdentification().source).toBe('unverified');
    expect(adapter.getProtocolIdentification().protocolId).toBe('unknown');
    adapter.setVehicleProfile(corolla);

    // Unknown protocol fault injection never falls back to CAN
    await adapter.disconnect();
    adapter.setFaultInjection({ forceProtocolUnknown: true });
    await adapter.connect();
    expect(adapter.getLifecycleState()).toBe('ready');
    expect(adapter.getProtocolIdentification().status).toBe('unknown');
    expect(adapter.getProtocolIdentification().source).toBe('unverified');
    expect(adapter.getProtocolIdentification().protocolId).toBe('unknown');

    // Unexpected disconnect moves adapter to error and clears ready status
    adapter.simulateUnexpectedDisconnect('Simulated cable bump');
    expect(adapter.getLifecycleState()).toBe('error');
    await expect(
      adapter.sendRequest({ mode: '01', pid: '0C', rawCommand: '01 0C' })
    ).rejects.toThrow(AdapterError);

    // Initialization failure test
    adapter.setFaultInjection({
      forceProtocolUnknown: false,
      forceInitializationFailure: true,
    });
    await expect(adapter.connect()).rejects.toMatchObject({
      code: 'INITIALIZATION_FAILED',
    });
    expect(adapter.getLifecycleState()).toBe('error');
    unsub();
  });
});
