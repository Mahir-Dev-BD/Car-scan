import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AdapterError,
  isEsp32ProtocolPhysicallyVerified,
  isPhysicalProtocolVerified,
  validateIncomingEsp32DiagnosticRequest,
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
import {
  MockEsp32Adapter,
  MockEsp32Transport,
  type MockEsp32ConnectionStage,
} from '@kurumadiag/simulator';
import {
  getSessionById,
  KurumaDiagDatabase,
  saveDiagnosticSession,
} from '../../../../src/db/database';
import { runFullDiagnosticScan } from '../../../../src/services/diagnosticRunner';
import { useAppStore } from '../../../../src/store/useAppStore';
import {
  formatLifecycleLabel,
  formatSessionAdapterKindLabel,
} from '../../../../src/utils/adapterPresentation';

describe('MockEsp32Transport & MockEsp32Adapter (Milestone 3B.2)', () => {
  const corolla = SIMULATED_JAPANESE_VEHICLES[0];
  const camry = SIMULATED_JAPANESE_VEHICLES[1];

  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects, executes full ESP32 protocol flow, disconnects, reconnects, and cleans up on dispose()', async () => {
    const transport = new MockEsp32Transport({
      vehicleProfile: corolla,
      scenario: 'misfire_lean_fault',
      latencyMs: 5,
      expirationCheckIntervalMs: 25,
    });

    const stages: MockEsp32ConnectionStage[] = [];
    transport.onDetailedStageChange((s) => stages.push(s));

    expect(transport.getStatus()).toBe('disconnected');
    expect(transport.hasActiveExpirationScheduler()).toBe(false);

    const meta1 = await transport.connect();
    expect(meta1.adapterKind).toBe('simulated');
    expect(meta1.isSimulated).toBe(true);
    expect(meta1.connectionEpoch).toBe(1);
    expect(transport.getStatus()).toBe('connected');
    expect(transport.hasActiveExpirationScheduler()).toBe(true);
    expect(stages).toEqual([
      'connecting',
      'handshaking',
      'discovering_capabilities',
    ]);

    const identification = await transport.identifyProtocol();
    expect(identification.status).toBe('identified');
    expect(identification.source).toBe('simulated');
    expect(isPhysicalProtocolVerified(identification)).toBe(false);
    expect(
      isEsp32ProtocolPhysicallyVerified(transport.getProtocolSession().getProtocolState())
    ).toBe(false);

    // Status & heartbeat round-trip through ESP32 JSON protocol
    const statusUpdate = await transport.sendStatusRequest();
    expect(statusUpdate.type).toBe('status_update');
    expect(statusUpdate.payload.connectionEpoch).toBe(1);

    const hbAck = await transport.sendHeartbeat(7);
    expect(hbAck.type).toBe('heartbeat_ack');
    expect(hbAck.payload.sequence).toBe(7);

    // Verify wire trace contains full handshake -> info -> capabilities -> connect -> status -> probe -> heartbeat
    const traceTypes = transport.getWireTrace().map((e) => e.parsedType);
    expect(traceTypes).toEqual(
      expect.arrayContaining([
        'hello',
        'hello_ack',
        'protocol_version_supported',
        'get_adapter_info',
        'adapter_info',
        'get_capabilities',
        'capabilities',
        'connect',
        'connected',
        'status_request',
        'status_update',
        'diagnostic_request',
        'diagnostic_response',
        'heartbeat',
        'heartbeat_ack',
      ])
    );
    expect(transport.getWireTrace().every((e) => e.accepted)).toBe(true);

    await transport.disconnect();
    expect(transport.getStatus()).toBe('disconnected');
    expect(transport.hasActiveExpirationScheduler()).toBe(false);

    // Clean reconnection increments epoch and keeps only a single scheduler
    const meta2 = await transport.connect();
    expect(meta2.connectionEpoch).toBe(2);
    expect(transport.hasActiveExpirationScheduler()).toBe(true);

    transport.dispose();
    expect(transport.isDisposed()).toBe(true);
    expect(transport.hasActiveExpirationScheduler()).toBe(false);
    expect(transport.getStatus()).toBe('disconnected');

    await expect(transport.connect()).rejects.toThrow(AdapterError);
    const postDisposeSend = await transport.send({
      requestId: 'after-dispose',
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
      timeoutMs: 500,
    });
    expect(postDisposeSend.transportSuccess).toBe(false);
    expect(postDisposeSend.error?.code).toBe('NOT_CONNECTED');
  });

  it('supports websocket_wifi framing channel as well as web_serial NDJSON', async () => {
    const wsTransport = new MockEsp32Transport({
      vehicleProfile: camry,
      framingChannel: 'websocket_wifi',
      latencyMs: 2,
    });

    await wsTransport.connect();
    const res = await wsTransport.send({
      requestId: 'ws-req-1',
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
      timeoutMs: 1000,
    });
    expect(res.transportSuccess).toBe(true);
    expect(res.rawResponse).toMatch(/^41 0C [0-9A-F]{2} [0-9A-F]{2}$/);
    expect(
      wsTransport.getWireTrace().every((t) => t.channel === 'websocket_wifi')
    ).toBe(true);
    wsTransport.dispose();
  });

  it('handles connection_failure, unsupported_protocol_version, adapter_info_failure, and capability_discovery_failure deterministically', async () => {
    const connFail = new MockEsp32Transport({
      vehicleProfile: corolla,
      failureScenario: 'connection_failure',
      latencyMs: 1,
    });
    await expect(connFail.connect()).rejects.toMatchObject({
      code: 'CONNECTION_FAILED',
    });
    expect(connFail.hasActiveExpirationScheduler()).toBe(false);
    connFail.dispose();

    const unsupportedVer = new MockEsp32Transport({
      vehicleProfile: corolla,
      failureScenario: 'unsupported_protocol_version',
      latencyMs: 1,
    });
    await expect(unsupportedVer.connect()).rejects.toMatchObject({
      code: 'INITIALIZATION_FAILED',
    });
    expect(unsupportedVer.getProtocolSession().getPhase()).toBe('handshake_failed');
    expect(unsupportedVer.hasActiveExpirationScheduler()).toBe(false);
    unsupportedVer.dispose();

    const infoFail = new MockEsp32Transport({
      vehicleProfile: corolla,
      failureScenario: 'adapter_info_failure',
      latencyMs: 1,
    });
    await expect(infoFail.connect()).rejects.toThrow(AdapterError);
    expect(infoFail.hasActiveExpirationScheduler()).toBe(false);
    infoFail.dispose();

    const capsFail = new MockEsp32Transport({
      vehicleProfile: corolla,
      failureScenario: 'capability_discovery_failure',
      latencyMs: 1,
    });
    await expect(capsFail.connect()).rejects.toThrow(AdapterError);
    expect(capsFail.hasActiveExpirationScheduler()).toBe(false);
    capsFail.dispose();
  });

  it('rejects malformed_json, invalid_protocol_envelope, and invalid_utf8 through the framing layer and recovers cleanly', async () => {
    const transport = new MockEsp32Transport({
      vehicleProfile: corolla,
      latencyMs: 2,
    });
    await transport.connect();

    // 1. malformed_json
    transport.setFailureScenario('malformed_json');
    await expect(
      transport.send({
        requestId: 'bad-json',
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
        timeoutMs: 1000,
      })
    ).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });

    // 2. invalid_protocol_envelope
    transport.setFailureScenario('invalid_protocol_envelope');
    await expect(
      transport.send({
        requestId: 'bad-env',
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
        timeoutMs: 1000,
      })
    ).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });

    // 3. invalid_utf8 (fatal UTF-8 decoding in SerialJsonFrameDecoder)
    transport.setFailureScenario('invalid_utf8');
    await expect(
      transport.send({
        requestId: 'bad-utf8',
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
        timeoutMs: 1000,
      })
    ).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });

    // Reconnect with clean scenario recovers cleanly (no poisoned framing decoder state)
    await transport.disconnect();
    transport.setFailureScenario('none');
    await transport.connect();
    const okRes = await transport.send({
      requestId: 'recover-ok',
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
      timeoutMs: 1000,
    });
    expect(okRes.transportSuccess).toBe(true);
    expect(okRes.rawResponse).toMatch(/^41 0C/);
    transport.dispose();
  });

  it('handles OBD-II Modes 01, 02, 03, 07, 09, 0A, simulated Mode 04, negative ECU responses, and Mode 04 physical safety restrictions', async () => {
    const adapter = new MockEsp32Adapter({
      vehicleProfile: camry,
      scenario: 'thermostat_catalyst_fault',
      latencyMs: 2,
    });
    await adapter.connect();

    expect(adapter.getLifecycleState()).toBe('ready');
    expect(adapter.getInfo().adapterKind).toBe('simulated');
    expect(adapter.getInfo().isSimulated).toBe(true);

    // Mode 01 PID 0C
    const rpmRes = await adapter.sendRequest({
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
    });
    expect(rpmRes.status).toBe('ok');
    expect(decodePidResponse('0C', rpmRes.rawHex).quality).toBe('valid');

    // Mode 03 / 07 / 0A
    const m03 = await adapter.sendRequest({ mode: '03', rawCommand: '03' });
    expect(
      parseDtcResponse('03', m03.rawHex, '7E8', 'iso15765_count').dtcs.map((d) => d.code)
    ).toContain('P0128');

    const m07 = await adapter.sendRequest({ mode: '07', rawCommand: '07' });
    expect(parseDtcResponse('07', m07.rawHex, '7E8', 'iso15765_count').quality).toBe(
      'valid'
    );

    const m0A = await adapter.sendRequest({ mode: '0A', rawCommand: '0A' });
    expect(
      parseDtcResponse('0A', m0A.rawHex, '7E8', 'iso15765_count').dtcs.map((d) => d.code)
    ).toContain('P0420');

    // Mode 02 freeze-frame trigger & sensor PID
    const m02Trigger = await adapter.sendRequest({
      mode: '02',
      pid: '02',
      frameNumber: 0,
      rawCommand: '02 02 00',
    });
    expect(decodeMode02TriggerDtc(m02Trigger.rawHex).triggerDtc).toBe('P0128');

    const m02Coolant = await adapter.sendRequest({
      mode: '02',
      pid: '05',
      frameNumber: 0,
      rawCommand: '02 05 00',
    });
    expect(decodePidResponse('05', m02Coolant.rawHex, { mode: '02' }).quality).toBe(
      'valid'
    );

    // Mode 09 PID 00 / 02 / 04
    const m0900 = await adapter.sendRequest({
      mode: '09',
      pid: '00',
      rawCommand: '09 00',
    });
    expect(decodeMode09SupportedPidsBitmask(m0900.rawHex).supportedPids).toEqual(
      expect.arrayContaining(['02', '04'])
    );

    const m0902 = await adapter.sendRequest({
      mode: '09',
      pid: '02',
      rawCommand: '09 02',
    });
    expect(decodeMode09VinResponse(m0902.rawHex).standardVin).toBe(
      camry.identity.standardVin
    );

    const m0904 = await adapter.sendRequest({
      mode: '09',
      pid: '04',
      rawCommand: '09 04',
    });
    expect(decodeMode09CalibrationIdResponse(m0904.rawHex).calibrationIdStatus).toBe(
      'valid'
    );

    // Mode 04 allowed ONLY on simulated adapter (clears stored DTCs, preserves permanent P0420)
    const m04 = await adapter.sendRequest({ mode: '04', rawCommand: '04' });
    expect(m04.status).toBe('ok');
    expect(m04.rawHex).toBe('44');
    const m03After = await adapter.sendRequest({ mode: '03', rawCommand: '03' });
    expect(m03After.rawHex).toBe('43 00 00 00');

    // ECU negative response (7F 01 12) preserves transportSuccess while reporting ecu_error
    adapter.setVehicleProfile(corolla); // Corolla lacks PID 0B
    const negRes = await adapter.sendRequest({
      mode: '01',
      pid: '0B',
      rawCommand: '01 0B',
    });
    expect(negRes.status).toBe('ecu_error');
    expect(negRes.rawHex).toBe('7F 01 12');

    // Malformed ECU frame via fault injection
    adapter.setFaultInjection({ injectMalformedFrame: true });
    const malRes = await adapter.sendRequest({
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
    });
    expect(malRes.status).toBe('malformed');
    adapter.setFaultInjection({ injectMalformedFrame: false });

    // Unsafe raw AT / UDS commands rejected by safety policy
    await expect(
      adapter.sendRequest({
        mode: '01',
        rawCommand: 'ATZ',
      })
    ).rejects.toMatchObject({ code: 'COMMAND_REJECTED' });

    // Physical & unknown Mode 04 wire requests strictly rejected
    const physicalMode04Validation = validateIncomingEsp32DiagnosticRequest(
      {
        protocolVersion: '1.0.0',
        type: 'diagnostic_request',
        messageId: 'phys-m04',
        correlationId: 'phys-m04',
        timestamp: new Date().toISOString(),
        payload: {
          requestId: 'phys-m04',
          mode: '04',
          rawBytes: [4],
          rawHex: '04',
          timeoutMs: 1000,
        },
      },
      { adapterKind: 'physical', isSimulated: false }
    );
    expect(physicalMode04Validation.ok).toBe(false);

    const unknownMode04Validation = validateIncomingEsp32DiagnosticRequest(
      {
        protocolVersion: '1.0.0',
        type: 'diagnostic_request',
        messageId: 'unk-m04',
        correlationId: 'unk-m04',
        timestamp: new Date().toISOString(),
        payload: {
          requestId: 'unk-m04',
          mode: '04',
          rawBytes: [4],
          rawHex: '04',
          timeoutMs: 1000,
        },
      },
      { adapterKind: 'unknown', isSimulated: false }
    );
    expect(unknownMode04Validation.ok).toBe(false);

    adapter.dispose();
  });

  it('expires handshake_timeout and diagnostic_timeout via single expiration scheduler without timer leaks', async () => {
    vi.useFakeTimers();

    // 1. Handshake timeout
    const hsTimeoutTransport = new MockEsp32Transport({
      vehicleProfile: corolla,
      failureScenario: 'handshake_timeout',
      controlTimeoutMs: 120,
      expirationCheckIntervalMs: 25,
      latencyMs: 5,
    });

    const connectPromise = hsTimeoutTransport.connect();
    const caughtConnect = connectPromise.catch((err) => err);
    await vi.advanceTimersByTimeAsync(200);
    const connectErr = await caughtConnect;
    expect(connectErr).toBeInstanceOf(AdapterError);
    expect((connectErr as AdapterError).code).toBe('TIMEOUT');
    expect(hsTimeoutTransport.hasActiveExpirationScheduler()).toBe(false);
    expect(hsTimeoutTransport.getExpirationStats().expiredOperationCount).toBeGreaterThanOrEqual(1);
    hsTimeoutTransport.dispose();

    // 2. Diagnostic timeout & delayed response exceeding timeout
    const diagTimeoutTransport = new MockEsp32Transport({
      vehicleProfile: corolla,
      controlTimeoutMs: 1000,
      expirationCheckIntervalMs: 25,
      latencyMs: 5,
    });

    const diagConnect = diagTimeoutTransport.connect();
    await vi.advanceTimersByTimeAsync(30);
    await diagConnect;

    diagTimeoutTransport.setFailureScenario('diagnostic_timeout');
    const timeoutReqPromise = diagTimeoutTransport.send({
      requestId: 'to-req-1',
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
      timeoutMs: 150,
    });
    await vi.advanceTimersByTimeAsync(200);
    const timeoutRes = await timeoutReqPromise;
    expect(timeoutRes.transportSuccess).toBe(false);
    expect(timeoutRes.error?.code).toBe('TIMEOUT');
    expect(diagTimeoutTransport.hasActiveExpirationScheduler()).toBe(true);

    // Delayed response succeeding when within timeoutMs
    diagTimeoutTransport.setFailureScenario('delayed_response');
    diagTimeoutTransport.setDelayedResponseMs(80);
    const delayedOkPromise = diagTimeoutTransport.send({
      requestId: 'delayed-ok',
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
      timeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(120);
    const delayedOkRes = await delayedOkPromise;
    expect(delayedOkRes.transportSuccess).toBe(true);
    expect(delayedOkRes.rawResponse).toMatch(/^41 0C/);

    const disconnectP = diagTimeoutTransport.disconnect();
    await vi.advanceTimersByTimeAsync(30);
    await disconnectP;
    expect(diagTimeoutTransport.hasActiveExpirationScheduler()).toBe(false);
    diagTimeoutTransport.dispose();
  });

  it('rejects late responses and never lets a late response complete a newer diagnostic request', async () => {
    vi.useFakeTimers();

    const transport = new MockEsp32Transport({
      vehicleProfile: corolla,
      controlTimeoutMs: 2000,
      expirationCheckIntervalMs: 20,
      lateResponseDelayMs: 60,
      latencyMs: 2,
    });

    const connectP = transport.connect();
    await vi.advanceTimersByTimeAsync(30);
    await connectP;

    // Trigger late_response for req-1 (times out at 120ms, late frame arrives at ~182ms)
    transport.setFailureScenario('late_response');
    const req1Promise = transport.send({
      requestId: 'req-1',
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
      timeoutMs: 120,
    });

    await vi.advanceTimersByTimeAsync(145);
    const req1Res = await req1Promise;
    expect(req1Res.transportSuccess).toBe(false);
    expect(req1Res.error?.code).toBe('TIMEOUT');

    // Start a NEW request (req-2) for PID 05 while req-1's late 01 0C response is still in flight
    transport.setFailureScenario('delayed_response');
    transport.setDelayedResponseMs(100);
    const req2Promise = transport.send({
      requestId: 'req-2',
      mode: '01',
      pid: '05',
      rawCommand: '01 05',
      timeoutMs: 1000,
    });

    // Advance past req-1's late response arrival (at ~182ms) before req-2 finishes (at ~245ms)
    await vi.advanceTimersByTimeAsync(50);
    expect(transport.getLateResponsesRejected()).toBeGreaterThanOrEqual(1);

    await vi.advanceTimersByTimeAsync(100);
    const req2Res = await req2Promise;
    expect(req2Res.transportSuccess).toBe(true);
    expect(req2Res.requestId).toBe('req-2');
    // Must be PID 05 (41 05 ...), NEVER req-1's stale PID 0C (41 0C 0B B8)
    expect(req2Res.rawResponse).toMatch(/^41 05 [0-9A-F]{2}$/);

    transport.dispose();
  });

  it('supports AbortSignal cancellation and disconnect/unexpected_disconnect with pending requests', async () => {
    const adapter = new MockEsp32Adapter({
      vehicleProfile: corolla,
      latencyMs: 5,
    });
    await adapter.connect();

    // 1. Cancellation via AbortSignal
    const transport = adapter.getMockEsp32Transport();
    transport.setFailureScenario('delayed_response');
    transport.setDelayedResponseMs(500);

    const ac = new AbortController();
    const cancelledReq = adapter
      .sendRequest({
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
        timeoutMs: 2000,
        signal: ac.signal,
      })
      .catch((err) => err);

    setTimeout(() => ac.abort(), 20);
    const cancelErr = await cancelledReq;
    expect(cancelErr).toBeInstanceOf(AdapterError);
    expect((cancelErr as AdapterError).code).toBe('CANCELLED');

    // 2. Unexpected disconnect while diagnostic request is in flight
    const inFlightUnexpected = adapter
      .sendRequest({
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
        timeoutMs: 2000,
      })
      .catch((err) => err);

    setTimeout(() => adapter.simulateUnexpectedDisconnect('Simulated USB unplug'), 20);
    const discErr = await inFlightUnexpected;
    expect(discErr).toBeInstanceOf(AdapterError);
    expect((discErr as AdapterError).code).toBe('DISCONNECTED_DURING_REQUEST');
    expect(adapter.getLifecycleState()).toBe('error');
    expect(transport.hasActiveExpirationScheduler()).toBe(false);

    // 3. Clean reconnection succeeds after unexpected disconnect
    transport.setFailureScenario('none');
    await adapter.connect();
    expect(adapter.getLifecycleState()).toBe('ready');
    const afterReconnect = await adapter.sendRequest({
      mode: '01',
      pid: '0C',
      rawCommand: '01 0C',
    });
    expect(afterReconnect.status).toBe('ok');

    // 4. Explicit disconnect while request is pending rejects cleanly
    transport.setFailureScenario('delayed_response');
    transport.setDelayedResponseMs(500);
    const pendingBeforeDisconnect = adapter
      .sendRequest({
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
        timeoutMs: 2000,
      })
      .catch((err) => err);

    await new Promise((r) => setTimeout(r, 15));
    await adapter.disconnect();
    const explicitDiscErr = await pendingBeforeDisconnect;
    expect(explicitDiscErr).toBeInstanceOf(AdapterError);
    expect((explicitDiscErr as AdapterError).code).toBe('DISCONNECTED_DURING_REQUEST');
    expect(adapter.getLifecycleState()).toBe('disconnected');
    expect(transport.hasActiveExpirationScheduler()).toBe(false);

    adapter.dispose();
  });

  it('integrates with diagnosticRunner, IndexedDB persistence, and store adapter switching with strictly simulated metadata', async () => {
    const adapter = new MockEsp32Adapter({
      vehicleProfile: corolla,
      scenario: 'misfire_lean_fault',
      latencyMs: 2,
    });
    await adapter.connect();

    const { session } = await runFullDiagnosticScan(
      adapter,
      corolla,
      'Mock ESP32 Full Scan Test'
    );

    expect(session.adapterKind).toBe('simulated');
    expect(session.isSimulated).toBe(true);
    expect(session.adapterInfo.adapterKind).toBe('simulated');
    expect(session.adapterInfo.isSimulated).toBe(true);
    expect(session.adapterInfo.id).toBe('mock-esp32-bridge-sim');
    expect(session.dtcs.map((d) => d.code)).toEqual(
      expect.arrayContaining(['P0301', 'P0171'])
    );
    expect(formatSessionAdapterKindLabel(session)).toBe('Simulated adapter');
    expect(formatLifecycleLabel('connecting', 'simulated', 'handshaking')).toBe(
      'Simulated · Handshaking...'
    );
    expect(
      formatLifecycleLabel('connecting', 'simulated', 'discovering_capabilities')
    ).toBe('Simulated · Discovering capabilities...');

    const testDb = new KurumaDiagDatabase(`KurumaDiagMockEsp32-${Date.now()}`);
    await saveDiagnosticSession(session, testDb);
    const reloaded = await getSessionById(session.id, testDb);
    expect(reloaded?.adapterKind).toBe('simulated');
    expect(reloaded?.isSimulated).toBe(true);
    expect(formatSessionAdapterKindLabel(reloaded!)).toBe('Simulated adapter');

    adapter.dispose();

    // Store-level adapter switching between Simulated ELM327 and Mock ESP32 Bridge
    await useAppStore.getState().selectAdapterType('mock_esp32');
    expect(useAppStore.getState().adapterType).toBe('mock_esp32');
    expect(useAppStore.getState().adapterInfo.adapterKind).toBe('simulated');
    expect(useAppStore.getState().adapterInfo.isSimulated).toBe(true);

    await useAppStore.getState().connectAdapter();
    expect(useAppStore.getState().lifecycleState).toBe('ready');
    const storeScan = await useAppStore.getState().startFullScan(corolla);
    expect(storeScan?.adapterKind).toBe('simulated');
    expect(storeScan?.isSimulated).toBe(true);

    await useAppStore.getState().selectAdapterType('simulated_elm327');
    expect(useAppStore.getState().adapterType).toBe('simulated_elm327');
    expect(useAppStore.getState().lifecycleState).toBe('disconnected');
  });
});
