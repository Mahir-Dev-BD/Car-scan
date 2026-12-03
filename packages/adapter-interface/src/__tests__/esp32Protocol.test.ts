import { describe, expect, it } from 'vitest';
import {
  AdapterError,
  assertEsp32DiagnosticRequestAllowed,
  createEsp32DiagnosticRequestEnvelope,
  createEsp32ProtocolError,
  createUnverifiedEsp32ProtocolState,
  decodeWebSocketJsonFrame,
  encodeSerialJsonFrame,
  encodeWebSocketJsonFrame,
  ESP32_MESSAGE_TYPES,
  ESP32_PROTOCOL_VERSION,
  Esp32HardwareCapabilitiesSchema,
  Esp32ProtocolSession,
  Esp32ProtocolStateSchema,
  esp32DiagnosticResponseToTransportResponse,
  esp32ProtocolStateToIdentificationResult,
  evaluateEsp32HelloHandshake,
  isEsp32ProtocolPhysicallyVerified,
  isPhysicalProtocolVerified,
  mapAdapterErrorToEsp32Error,
  mapEsp32ErrorToAdapterError,
  parseEsp32Envelope,
  SerialJsonFrameDecoder,
  serializeEsp32Envelope,
  validateIncomingEsp32DiagnosticRequest,
  type Esp32HardwareCapabilities,
  type Esp32ProtocolMessage,
  type Esp32ProtocolState,
  type TransportConnectionMetadata,
} from '@kurumadiag/adapter-interface';

const FIXED_TS = '2026-12-02T12:00:00.000Z';

function makePhysicalVerifiedProtocolState(
  activeProtocol: Esp32ProtocolState['activeProtocol'] = 'iso_15765_4_can_11bit_500kbps'
): Esp32ProtocolState {
  return {
    hardwareCapabilities: [
      'iso_15765_4_can_11bit_500kbps',
      'iso_15765_4_can_29bit_500kbps',
      'iso_9141_2',
    ],
    configuredProtocol: activeProtocol,
    activeProtocol,
    protocolSource: 'physical_communication',
    verificationStatus: 'physically_verified',
    evidenceNote: 'Verified via physical CAN 11-bit 500kbps bus negotiation.',
    verifiedAt: FIXED_TS,
  };
}

function makePhysicalCapabilities(): Esp32HardwareCapabilities {
  return {
    adapterId: 'esp32-can-01',
    adapterName: 'KurumaDiag ESP32 Bridge',
    adapterKind: 'physical',
    firmwareVersion: '1.0.0-spec',
    hardwareRevision: 'rev-a',
    canSupported: true,
    klineHardwareAvailable: true,
    transceiverPresent: true,
    electricalProtectionDeclared: true,
    supportedProtocols: [
      'iso_15765_4_can_11bit_500kbps',
      'iso_15765_4_can_29bit_500kbps',
      'iso_9141_2',
    ],
    supportedServices: ['01', '02', '03', '07', '09', '0A'],
    supportedTransports: ['web_serial', 'websocket_wifi'],
    supportsCancellation: true,
    supportsHeartbeat: true,
    maxMessageBytes: 16384,
    maxConcurrentRequests: 1,
  };
}

function completeHandshakeAndConnect(session: Esp32ProtocolSession): void {
  const hello = session.createHello({
    clientName: 'KurumaDiag',
    clientVersion: '0.1.0',
    transportChannel: 'web_serial',
    timestamp: FIXED_TS,
  });

  const evalResult = evaluateEsp32HelloHandshake(
    hello,
    {
      adapterId: 'esp32-can-01',
      adapterName: 'KurumaDiag ESP32 Bridge',
      adapterKind: 'physical',
      firmwareVersion: '1.0.0-spec',
      maxMessageBytes: 16384,
    },
    FIXED_TS
  );
  expect(evalResult.supported).toBe(true);
  if (!evalResult.supported) return;

  expect(session.handleIncoming(evalResult.helloAck).accepted).toBe(true);
  expect(session.handleIncoming(evalResult.versionSupported).accepted).toBe(true);

  const connectReq = session.createConnectRequest({
    preferredProtocol: 'iso_15765_4_can_11bit_500kbps',
    timeoutMs: 2000,
    requirePhysicalVerification: true,
    timestamp: FIXED_TS,
  });

  const connectedMsg: Esp32ProtocolMessage = {
    protocolVersion: ESP32_PROTOCOL_VERSION,
    type: 'connected',
    messageId: 'conn-ack-1',
    correlationId: connectReq.correlationId,
    timestamp: FIXED_TS,
    payload: {
      connectionEpoch: 1,
      transportChannel: 'web_serial',
      lifecycleState: 'ready',
      protocolState: makePhysicalVerifiedProtocolState(),
    },
  };
  const dispatch = session.handleIncoming(connectedMsg);
  expect(dispatch.accepted).toBe(true);
  expect(session.getPhase()).toBe('connected');
}

describe('ESP32 Communication Protocol Specification (Milestone 3B.1)', () => {
  describe('1. Envelope schemas & all 24 message types', () => {
    it('validates and round-trips all 24 specified message types', () => {
      const protocolState = makePhysicalVerifiedProtocolState();
      const capabilities = makePhysicalCapabilities();

      const samples: Esp32ProtocolMessage[] = [
        {
          protocolVersion: '1.0.0',
          type: 'hello',
          messageId: 'm1',
          correlationId: 'c1',
          timestamp: FIXED_TS,
          payload: {
            clientName: 'KurumaDiag',
            clientVersion: '0.1.0',
            preferredProtocolVersions: ['1.0.0'],
            transportChannel: 'web_serial',
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'hello_ack',
          messageId: 'm2',
          correlationId: 'c1',
          timestamp: FIXED_TS,
          payload: {
            adapterId: 'esp32-1',
            adapterName: 'Bridge',
            adapterKind: 'physical',
            firmwareVersion: '1.0.0',
            negotiatedProtocolVersion: '1.0.0',
            supportedProtocolVersions: ['1.0.0'],
            maxMessageBytes: 16384,
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'protocol_version_supported',
          messageId: 'm3',
          correlationId: 'c1',
          timestamp: FIXED_TS,
          payload: { selectedVersion: '1.0.0', supportedVersions: ['1.0.0'] },
        },
        {
          protocolVersion: '1.0.0',
          type: 'protocol_version_unsupported',
          messageId: 'm4',
          correlationId: 'c1',
          timestamp: FIXED_TS,
          payload: {
            requestedVersions: ['2.0.0'],
            supportedVersions: ['1.0.0'],
            reason: 'Unsupported major version.',
          },
          error: createEsp32ProtocolError(
            'UNSUPPORTED_PROTOCOL_VERSION',
            'Unsupported protocol version 2.0.0.'
          ),
        },
        {
          protocolVersion: '1.0.0',
          type: 'get_adapter_info',
          messageId: 'm5',
          correlationId: 'c2',
          timestamp: FIXED_TS,
          payload: {},
        },
        {
          protocolVersion: '1.0.0',
          type: 'adapter_info',
          messageId: 'm6',
          correlationId: 'c2',
          timestamp: FIXED_TS,
          payload: {
            adapterId: 'esp32-1',
            adapterName: 'Bridge',
            adapterKind: 'physical',
            firmwareVersion: '1.0.0',
            hardwareRevision: 'rev-a',
            transportChannel: 'websocket_wifi',
            lifecycleState: 'ready',
            protocolState,
            isSimulated: false,
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'get_capabilities',
          messageId: 'm7',
          correlationId: 'c3',
          timestamp: FIXED_TS,
          payload: {},
        },
        {
          protocolVersion: '1.0.0',
          type: 'capabilities',
          messageId: 'm8',
          correlationId: 'c3',
          timestamp: FIXED_TS,
          payload: { capabilities, protocolState },
        },
        {
          protocolVersion: '1.0.0',
          type: 'connect',
          messageId: 'm9',
          correlationId: 'c4',
          timestamp: FIXED_TS,
          payload: {
            preferredProtocol: 'iso_15765_4_can_11bit_500kbps',
            timeoutMs: 2000,
            requirePhysicalVerification: true,
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'connected',
          messageId: 'm10',
          correlationId: 'c4',
          timestamp: FIXED_TS,
          payload: {
            connectionEpoch: 1,
            transportChannel: 'web_serial',
            lifecycleState: 'ready',
            protocolState,
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'disconnect',
          messageId: 'm11',
          correlationId: 'c5',
          timestamp: FIXED_TS,
          payload: { reason: 'User disconnected' },
        },
        {
          protocolVersion: '1.0.0',
          type: 'disconnected',
          messageId: 'm12',
          correlationId: 'c5',
          timestamp: FIXED_TS,
          payload: {
            connectionEpoch: 1,
            reason: 'User disconnected',
            expected: true,
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'connection_error',
          messageId: 'm13',
          timestamp: FIXED_TS,
          payload: {
            connectionEpoch: 1,
            recoverable: true,
            lifecycleState: 'error',
          },
          error: createEsp32ProtocolError(
            'ADAPTER_DISCONNECTED',
            'USB cable unplugged.'
          ),
        },
        {
          protocolVersion: '1.0.0',
          type: 'diagnostic_request',
          messageId: 'm14',
          correlationId: 'req-1',
          timestamp: FIXED_TS,
          payload: {
            requestId: 'req-1',
            mode: '01',
            pid: '0C',
            rawBytes: [0x01, 0x0c],
            rawHex: '01 0C',
            targetEcuAddress: '7DF',
            timeoutMs: 2000,
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'diagnostic_response',
          messageId: 'm15',
          correlationId: 'req-1',
          timestamp: FIXED_TS,
          payload: {
            requestId: 'req-1',
            rawHex: '41 0C 0B B8',
            rawBytes: [0x41, 0x0c, 0x0b, 0xb8],
            ecuSourceAddress: '7E8',
            durationMs: 24,
            transportStatus: 'ok',
            diagnosticStatus: 'ok',
            dataQuality: 'valid',
            protocolState,
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'diagnostic_cancel',
          messageId: 'm16',
          correlationId: 'req-1',
          timestamp: FIXED_TS,
          payload: { targetRequestId: 'req-1', reason: 'User aborted' },
        },
        {
          protocolVersion: '1.0.0',
          type: 'diagnostic_cancelled',
          messageId: 'm17',
          correlationId: 'req-1',
          timestamp: FIXED_TS,
          payload: {
            targetRequestId: 'req-1',
            cancelled: true,
            wireStopped: true,
            reason: 'Wire stopped before transmission.',
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'status_request',
          messageId: 'm18',
          correlationId: 'c6',
          timestamp: FIXED_TS,
          payload: { includeProtocolState: true },
        },
        {
          protocolVersion: '1.0.0',
          type: 'status_update',
          messageId: 'm19',
          correlationId: 'c6',
          timestamp: FIXED_TS,
          payload: {
            lifecycleState: 'ready',
            connectionEpoch: 1,
            activeRequestId: null,
            queueDepth: 0,
            uptimeMs: 1200,
            protocolState,
          },
        },
        {
          protocolVersion: '1.0.0',
          type: 'heartbeat',
          messageId: 'm20',
          correlationId: 'c7',
          timestamp: FIXED_TS,
          payload: { sequence: 1 },
        },
        {
          protocolVersion: '1.0.0',
          type: 'heartbeat_ack',
          messageId: 'm21',
          correlationId: 'c7',
          timestamp: FIXED_TS,
          payload: { sequence: 1, lifecycleState: 'ready', uptimeMs: 1250 },
        },
        {
          protocolVersion: '1.0.0',
          type: 'error',
          messageId: 'm22',
          timestamp: FIXED_TS,
          payload: { relatedMessageId: 'm1', relatedType: 'hello' },
          error: createEsp32ProtocolError(
            'INVALID_MESSAGE',
            'Malformed incoming frame.'
          ),
        },
        {
          protocolVersion: '1.0.0',
          type: 'request_timeout',
          messageId: 'm23',
          correlationId: 'req-1',
          timestamp: FIXED_TS,
          payload: { requestId: 'req-1', timeoutMs: 2000, elapsedMs: 2001 },
          error: createEsp32ProtocolError(
            'REQUEST_TIMEOUT',
            'ECU response timed out.'
          ),
        },
        {
          protocolVersion: '1.0.0',
          type: 'unsupported_operation',
          messageId: 'm24',
          correlationId: 'req-2',
          timestamp: FIXED_TS,
          payload: {
            requestedCommand: 'ATZ',
            reason: 'Raw AT passthrough is prohibited.',
          },
          error: createEsp32ProtocolError(
            'UNSUPPORTED_OPERATION',
            'Raw AT commands are disallowed.'
          ),
        },
      ];

      expect(new Set(samples.map((m) => m.type)).size).toBe(
        ESP32_MESSAGE_TYPES.length
      );

      for (const sample of samples) {
        const json = serializeEsp32Envelope(sample);
        const parsed = parseEsp32Envelope(json);
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
          expect(parsed.message).toEqual(sample);
        }
      }
    });

    it('rejects missing correlationId, unknown extra fields, and rawBytes/rawHex mismatches', () => {
      const missingCorrelation = {
        protocolVersion: '1.0.0',
        type: 'diagnostic_request',
        messageId: 'm1',
        timestamp: FIXED_TS,
        payload: {
          requestId: 'req-1',
          mode: '01',
          pid: '0C',
          rawBytes: [0x01, 0x0c],
          rawHex: '01 0C',
          timeoutMs: 2000,
        },
      };
      const res1 = parseEsp32Envelope(missingCorrelation);
      expect(res1.ok).toBe(false);

      const extraField = {
        protocolVersion: '1.0.0',
        type: 'heartbeat',
        messageId: 'hb-1',
        correlationId: 'hb-1',
        timestamp: FIXED_TS,
        payload: { sequence: 1, sneakyExtra: true },
      };
      const res2 = parseEsp32Envelope(extraField);
      expect(res2.ok).toBe(false);
      if (!res2.ok) {
        expect(res2.error.code).toBe('INVALID_MESSAGE');
      }

      const mismatchedBytes = {
        protocolVersion: '1.0.0',
        type: 'diagnostic_request',
        messageId: 'req-bad',
        correlationId: 'req-bad',
        timestamp: FIXED_TS,
        payload: {
          requestId: 'req-bad',
          mode: '01',
          pid: '0C',
          rawBytes: [0x01, 0x0d],
          rawHex: '01 0C',
          timeoutMs: 2000,
        },
      };
      const res3 = parseEsp32Envelope(mismatchedBytes);
      expect(res3.ok).toBe(false);
    });
  });

  describe('2. Protocol version negotiation & handshake', () => {
    it('completes handshake on mutually supported protocol version 1.0.0', () => {
      const session = new Esp32ProtocolSession();
      const hello = session.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'websocket_wifi',
        timestamp: FIXED_TS,
      });

      expect(session.getPhase()).toBe('negotiating');

      const evaluation = evaluateEsp32HelloHandshake(
        hello,
        {
          adapterId: 'esp32-wifi-01',
          adapterName: 'ESP32 WiFi Bridge',
          adapterKind: 'physical',
          firmwareVersion: '1.0.0',
          maxMessageBytes: 16384,
        },
        FIXED_TS
      );

      expect(evaluation.supported).toBe(true);
      if (!evaluation.supported) return;

      const ackRes = session.handleIncoming(evaluation.helloAck);
      const verRes = session.handleIncoming(evaluation.versionSupported);

      expect(ackRes.accepted).toBe(true);
      expect(verRes.accepted).toBe(true);
      expect(session.getPhase()).toBe('handshake_complete');
      expect(session.getNegotiatedProtocolVersion()).toBe('1.0.0');
    });

    it('rejects incompatible protocol versions during negotiation and parser check', () => {
      const session = new Esp32ProtocolSession();
      const hello = session.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        preferredProtocolVersions: ['2.0.0'],
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });

      const evaluation = evaluateEsp32HelloHandshake(
        hello,
        {
          adapterId: 'esp32-can-01',
          adapterName: 'ESP32 Bridge',
          adapterKind: 'physical',
          firmwareVersion: '1.0.0',
          maxMessageBytes: 16384,
        },
        FIXED_TS
      );

      expect(evaluation.supported).toBe(false);
      if (evaluation.supported) return;
      expect(evaluation.versionUnsupported.type).toBe(
        'protocol_version_unsupported'
      );
      expect(evaluation.versionUnsupported.error.code).toBe(
        'UNSUPPORTED_PROTOCOL_VERSION'
      );

      const res = session.handleIncoming(evaluation.versionUnsupported);
      expect(res.accepted).toBe(true);
      expect(session.getPhase()).toBe('handshake_failed');
      expect(session.getLastError()?.code).toBe('UNSUPPORTED_PROTOCOL_VERSION');

      // Envelope parser also rejects unsupported incoming envelope versions
      const unsupportedEnvelope = parseEsp32Envelope({
        protocolVersion: '2.0.0',
        type: 'heartbeat',
        messageId: 'hb-v2',
        correlationId: 'hb-v2',
        timestamp: FIXED_TS,
        payload: { sequence: 1 },
      });
      expect(unsupportedEnvelope.ok).toBe(false);
      if (!unsupportedEnvelope.ok) {
        expect(unsupportedEnvelope.error.code).toBe(
          'UNSUPPORTED_PROTOCOL_VERSION'
        );
      }
    });
  });

  describe('3. Correlation, serialization, duplicate, out-of-order, cancel, timeout & disconnect recovery', () => {
    it('enforces single-in-flight request serialization and matches correlationId', () => {
      const session = new Esp32ProtocolSession();
      completeHandshakeAndConnect(session);

      const req1 = session.createDiagnosticRequest(
        { mode: '01', pid: '0C', rawCommand: '01 0C' },
        { timestamp: FIXED_TS }
      );

      // Concurrent second request must fail with NOT_READY / busy
      expect(() =>
        session.createDiagnosticRequest(
          { mode: '01', pid: '0D', rawCommand: '01 0D' },
          { timestamp: FIXED_TS }
        )
      ).toThrowError(AdapterError);

      // Unknown / out-of-order correlationId does not disturb active request
      const outOfOrder = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'diagnostic_response',
        messageId: 'resp-wrong',
        correlationId: 'diag-999',
        timestamp: FIXED_TS,
        payload: {
          requestId: 'diag-999',
          rawHex: '41 0D 28',
          rawBytes: [0x41, 0x0d, 0x28],
          durationMs: 15,
          transportStatus: 'ok',
          diagnosticStatus: 'ok',
          dataQuality: 'valid',
          protocolState: makePhysicalVerifiedProtocolState(),
        },
      });
      expect(outOfOrder.accepted).toBe(false);
      if (!outOfOrder.accepted) {
        expect(outOfOrder.anomaly).toBe('unknown_or_out_of_order_correlation');
      }
      expect(session.getActiveDiagnostic()?.correlationId).toBe(
        req1.correlationId
      );

      // Valid response settles req1
      const validResponse: Esp32ProtocolMessage = {
        protocolVersion: '1.0.0',
        type: 'diagnostic_response',
        messageId: 'resp-1',
        correlationId: req1.correlationId,
        timestamp: FIXED_TS,
        payload: {
          requestId: req1.payload.requestId,
          rawHex: '41 0C 0B B8',
          rawBytes: [0x41, 0x0c, 0x0b, 0xb8],
          ecuSourceAddress: '7E8',
          durationMs: 22,
          transportStatus: 'ok',
          diagnosticStatus: 'ok',
          dataQuality: 'valid',
          protocolState: makePhysicalVerifiedProtocolState(),
        },
      };
      const matched = session.handleIncoming(validResponse);
      expect(matched.accepted).toBe(true);
      expect(session.getActiveDiagnostic()).toBeNull();

      // Duplicate response for already-completed req1 is detected cleanly
      const duplicate = session.handleIncoming(validResponse);
      expect(duplicate.accepted).toBe(false);
      if (!duplicate.accepted) {
        expect(duplicate.anomaly).toBe('duplicate_response');
      }
    });

    it('handles cancellation, timeout, disconnect during pending request, and clean reconnect', () => {
      const session = new Esp32ProtocolSession();
      completeHandshakeAndConnect(session);

      // Cancellation flow
      const req1 = session.createDiagnosticRequest(
        { mode: '03', rawCommand: '03' },
        { timestamp: FIXED_TS }
      );
      const cancelMsg = session.createDiagnosticCancel(
        req1.payload.requestId,
        'User aborted scan',
        FIXED_TS
      );
      expect(cancelMsg.type).toBe('diagnostic_cancel');
      const cancelAck = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'diagnostic_cancelled',
        messageId: 'canc-1',
        correlationId: req1.correlationId,
        timestamp: FIXED_TS,
        payload: {
          targetRequestId: req1.payload.requestId,
          cancelled: true,
          wireStopped: true,
          reason: 'User aborted scan',
        },
      });
      expect(cancelAck.accepted).toBe(true);
      expect(session.getActiveDiagnostic()).toBeNull();

      // Timeout flow
      const req2 = session.createDiagnosticRequest(
        { mode: '01', pid: '05', rawCommand: '01 05', timeoutMs: 1500 },
        { timestamp: FIXED_TS }
      );
      const timeoutRes = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'request_timeout',
        messageId: 'to-2',
        correlationId: req2.correlationId,
        timestamp: FIXED_TS,
        payload: {
          requestId: req2.payload.requestId,
          timeoutMs: 1500,
          elapsedMs: 1503,
        },
        error: createEsp32ProtocolError(
          'REQUEST_TIMEOUT',
          'Request timed out waiting for ECU.'
        ),
      });
      expect(timeoutRes.accepted).toBe(true);
      if (timeoutRes.accepted) {
        expect(timeoutRes.error?.code).toBe('REQUEST_TIMEOUT');
      }
      expect(session.getActiveDiagnostic()).toBeNull();

      // Disconnect during active request
      const req3 = session.createDiagnosticRequest(
        { mode: '01', pid: '0C', rawCommand: '01 0C' },
        { timestamp: FIXED_TS }
      );
      const disconnectOutcome = session.handleTransportDisconnect(
        'USB serial port detached'
      );
      expect(disconnectOutcome.abortedRequestId).toBe(req3.payload.requestId);
      expect(disconnectOutcome.error.code).toBe('ADAPTER_DISCONNECTED');
      expect(session.getPhase()).toBe('disconnected');
      expect(session.getActiveDiagnostic()).toBeNull();

      // Reconnection recovers cleanly
      completeHandshakeAndConnect(session);
      const req4 = session.createDiagnosticRequest(
        { mode: '01', pid: '0C', rawCommand: '01 0C' },
        { timestamp: FIXED_TS }
      );
      expect(req4.correlationId).not.toBe(req3.correlationId);
    });
  });

  describe('4. Web Serial NDJSON & WebSocket framing', () => {
    it('reassembles partial Web Serial chunks, multiple messages in one read, and recovers from oversized/malformed frames', () => {
      const msg1: Esp32ProtocolMessage = {
        protocolVersion: '1.0.0',
        type: 'heartbeat',
        messageId: 'hb-1',
        correlationId: 'hb-1',
        timestamp: FIXED_TS,
        payload: { sequence: 1 },
      };
      const msg2: Esp32ProtocolMessage = {
        protocolVersion: '1.0.0',
        type: 'heartbeat_ack',
        messageId: 'hb-1-ack',
        correlationId: 'hb-1',
        timestamp: FIXED_TS,
        payload: { sequence: 1, lifecycleState: 'ready', uptimeMs: 50 },
      };

      const frame1 = encodeSerialJsonFrame(msg1);
      const frame2 = encodeSerialJsonFrame(msg2);
      const decoder = new SerialJsonFrameDecoder({ maxMessageBytes: 512 });

      // Split frame1 across 3 arbitrary byte chunks + multi-message read with malformed line + frame2
      const encoder = new TextEncoder();
      const frame1Bytes = encoder.encode(frame1);
      const splitA = frame1Bytes.slice(0, 17);
      const splitB = frame1Bytes.slice(17, 45);
      const splitC = frame1Bytes.slice(45);

      expect(decoder.push(splitA)).toEqual([]);
      expect(decoder.push(splitB)).toEqual([]);

      const combinedTrailing = new Uint8Array([
        ...splitC,
        ...encoder.encode('{broken-json\n'),
        ...encoder.encode(frame2.replace('\n', '\r\n')),
      ]);

      const outcomes = decoder.push(combinedTrailing);
      expect(outcomes).toHaveLength(3);
      expect(outcomes[0].ok).toBe(true);
      expect(outcomes[1].ok).toBe(false);
      if (!outcomes[1].ok) {
        expect(outcomes[1].error.code).toBe('INVALID_MESSAGE');
      }
      expect(outcomes[2].ok).toBe(true);
      if (outcomes[2].ok) {
        expect(outcomes[2].message).toEqual(msg2);
      }

      // Oversized line without newline triggers INVALID_MESSAGE and recovers after newline
      const huge = 'x'.repeat(600);
      const oversizedOut = decoder.push(huge);
      expect(oversizedOut).toHaveLength(1);
      expect(oversizedOut[0].ok).toBe(false);
      // Remaining bytes before newline are discarded, then msg1 parses cleanly
      const recoveryOut = decoder.push(`more-junk\n${frame1}`);
      expect(recoveryOut).toHaveLength(1);
      expect(recoveryOut[0].ok).toBe(true);

      // Partial chunk at EOF triggers INVALID_MESSAGE on flush()
      decoder.push('{"protocolVersion":"1.0.0"');
      const flushed = decoder.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].ok).toBe(false);
    });

    it('enforces single-envelope WebSocket framing, size limits, and rejects concatenated JSON', () => {
      const msg: Esp32ProtocolMessage = {
        protocolVersion: '1.0.0',
        type: 'status_request',
        messageId: 'st-1',
        correlationId: 'st-1',
        timestamp: FIXED_TS,
        payload: { includeProtocolState: true },
      };

      const frame = encodeWebSocketJsonFrame(msg);
      const decoded = decodeWebSocketJsonFrame(frame);
      expect(decoded.ok).toBe(true);
      if (decoded.ok) {
        expect(decoded.message).toEqual(msg);
      }

      // Reject concatenated messages in one WebSocket frame
      const concatenated = `${frame}${frame}`;
      const concatRes = decodeWebSocketJsonFrame(concatenated);
      expect(concatRes.ok).toBe(false);
      if (!concatRes.ok) {
        expect(concatRes.error.code).toBe('INVALID_MESSAGE');
      }

      // Reject oversized WebSocket frame
      const oversizedRes = decodeWebSocketJsonFrame(frame, {
        maxMessageBytes: 64,
      });
      expect(oversizedRes.ok).toBe(false);

      // Reject invalid UTF-8 binary frame
      const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0xfd]);
      const utf8Res = decodeWebSocketJsonFrame(invalidUtf8);
      expect(utf8Res.ok).toBe(false);
    });
  });

  describe('5. Safety allowlisting & physical Mode 04 restriction', () => {
    it('blocks Mode 04 DTC clearing on physical adapters and allows it only for simulated adapters', () => {
      expect(() =>
        createEsp32DiagnosticRequestEnvelope(
          { mode: '04', rawCommand: '04' },
          {
            adapterKind: 'physical',
            isSimulated: false,
            requestId: 'req-clear-phys',
          }
        )
      ).toThrowError(AdapterError);

      expect(() =>
        createEsp32DiagnosticRequestEnvelope(
          { mode: '04', rawCommand: '04' },
          {
            adapterKind: 'unknown',
            isSimulated: false,
            requestId: 'req-clear-unk',
          }
        )
      ).toThrowError(AdapterError);

      const simulatedClear = createEsp32DiagnosticRequestEnvelope(
        { mode: '04', rawCommand: '04' },
        {
          adapterKind: 'simulated',
          isSimulated: true,
          requestId: 'req-clear-sim',
          timestamp: FIXED_TS,
        }
      );
      expect(simulatedClear.payload.mode).toBe('04');

      // Even if a Mode 04 envelope arrives over wire, physical safety check rejects it
      expect(() =>
        assertEsp32DiagnosticRequestAllowed(simulatedClear, {
          adapterKind: 'physical',
          isSimulated: false,
        })
      ).toThrowError(AdapterError);
    });

    it('rejects raw AT commands, UDS services, unallowlisted PIDs, and non-OBD ECU target addresses', () => {
      const unsafeRequests = [
        { mode: '01' as const, pid: '0C', rawCommand: 'ATZ' },
        { mode: '01' as const, pid: '0C', rawCommand: '2E F1 90' },
        { mode: '01' as const, pid: '0C', rawCommand: '27 01' },
        { mode: '09' as const, pid: '0A', rawCommand: '09 0A' },
        { mode: '02' as const, pid: '0C', frameNumber: 2, rawCommand: '02 0C 02' },
      ];

      for (const req of unsafeRequests) {
        expect(() =>
          createEsp32DiagnosticRequestEnvelope(req, {
            adapterKind: 'physical',
            isSimulated: false,
            requestId: 'req-unsafe',
          })
        ).toThrowError(AdapterError);
      }

      // Non-standard ECU target address (e.g. cluster/ABS/arbitrary module 720) rejected
      expect(() =>
        createEsp32DiagnosticRequestEnvelope(
          { mode: '01', pid: '0C', rawCommand: '01 0C' },
          {
            adapterKind: 'physical',
            isSimulated: false,
            requestId: 'req-bad-ecu',
            targetEcuAddress: '720',
          }
        )
      ).toThrowError(AdapterError);

      // Raw wire JSON smuggling UDS 2E is rejected by schema parser
      const wireSmuggle = parseEsp32Envelope({
        protocolVersion: '1.0.0',
        type: 'diagnostic_request',
        messageId: 'm-uds',
        correlationId: 'm-uds',
        timestamp: FIXED_TS,
        payload: {
          requestId: 'm-uds',
          mode: '01',
          pid: '0C',
          rawBytes: [0x2e, 0xf1],
          rawHex: '2E F1',
          timeoutMs: 2000,
        },
      });
      expect(wireSmuggle.ok).toBe(false);
    });
  });

  describe('6. Hardware capability vs physical protocol verification provenance', () => {
    it('never marks advertised hardware capabilities, configured protocol, or simulated mock as physically verified', () => {
      const advertisedOnly: Esp32ProtocolState = {
        hardwareCapabilities: [
          'iso_15765_4_can_11bit_500kbps',
          'iso_9141_2',
        ],
        configuredProtocol: 'iso_15765_4_can_11bit_500kbps',
        activeProtocol: 'iso_15765_4_can_11bit_500kbps',
        protocolSource: 'hardware_capability',
        verificationStatus: 'unverified',
      };
      expect(isEsp32ProtocolPhysicallyVerified(advertisedOnly)).toBe(false);
      const id1 = esp32ProtocolStateToIdentificationResult(advertisedOnly);
      expect(isPhysicalProtocolVerified(id1)).toBe(false);
      expect(id1.status).toBe('unknown');
      expect(id1.source).toBe('adapter_capability');

      const configuredOnly: Esp32ProtocolState = {
        hardwareCapabilities: ['iso_15765_4_can_11bit_500kbps'],
        configuredProtocol: 'iso_15765_4_can_11bit_500kbps',
        activeProtocol: 'iso_15765_4_can_11bit_500kbps',
        protocolSource: 'configured',
        verificationStatus: 'unverified',
      };
      expect(isEsp32ProtocolPhysicallyVerified(configuredOnly)).toBe(false);
      expect(
        isPhysicalProtocolVerified(
          esp32ProtocolStateToIdentificationResult(configuredOnly)
        )
      ).toBe(false);

      const simulatedMock: Esp32ProtocolState = {
        hardwareCapabilities: ['iso_15765_4_can_11bit_500kbps'],
        configuredProtocol: 'iso_15765_4_can_11bit_500kbps',
        activeProtocol: 'iso_15765_4_can_11bit_500kbps',
        protocolSource: 'simulated_mock',
        verificationStatus: 'simulated',
      };
      expect(isEsp32ProtocolPhysicallyVerified(simulatedMock)).toBe(false);
      const idSim = esp32ProtocolStateToIdentificationResult(simulatedMock);
      expect(isPhysicalProtocolVerified(idSim)).toBe(false);
      expect(idSim.source).toBe('simulated');

      // Contradictory claim (hardware_capability + physically_verified) rejected by schema
      const contradictory = Esp32ProtocolStateSchema.safeParse({
        hardwareCapabilities: ['iso_15765_4_can_11bit_500kbps'],
        configuredProtocol: 'iso_15765_4_can_11bit_500kbps',
        activeProtocol: 'iso_15765_4_can_11bit_500kbps',
        protocolSource: 'hardware_capability',
        verificationStatus: 'physically_verified',
      });
      expect(contradictory.success).toBe(false);

      // Valid physical communication proof
      const verified = makePhysicalVerifiedProtocolState('iso_9141_2');
      expect(isEsp32ProtocolPhysicallyVerified(verified)).toBe(true);
      const idPhys = esp32ProtocolStateToIdentificationResult(verified);
      expect(isPhysicalProtocolVerified(idPhys)).toBe(true);
      expect(idPhys.protocolId).toBe('iso_9141_2');
      expect(idPhys.dtcFormat).toBe('j1850_unprefixed');
    });

    it('rejects inconsistent hardware capability declarations (missing transceiver or Mode 04 on physical)', () => {
      const noTransceiver = Esp32HardwareCapabilitiesSchema.safeParse({
        ...makePhysicalCapabilities(),
        transceiverPresent: false,
      });
      expect(noTransceiver.success).toBe(false);

      const mode04Physical = Esp32HardwareCapabilitiesSchema.safeParse({
        ...makePhysicalCapabilities(),
        supportedServices: ['01', '04'],
      });
      expect(mode04Physical.success).toBe(false);

      const unverifiedDefault = createUnverifiedEsp32ProtocolState([
        'iso_15765_4_can_11bit_500kbps',
      ]);
      expect(unverifiedDefault.activeProtocol).toBe('unknown');
      expect(unverifiedDefault.verificationStatus).toBe('unverified');
    });
  });

  describe('7. Transport error vs valid negative ECU response & secret sanitization', () => {
    it('distinguishes valid ECU negative response (7F 01 12) from transport/hardware errors', () => {
      const metadata: TransportConnectionMetadata = {
        transportId: 'esp32-can-01',
        transportType: 'web_serial',
        adapterKind: 'physical',
        adapterName: 'KurumaDiag ESP32 Bridge',
        firmwareVersion: '1.0.0-spec',
        connectionEpoch: 1,
        isSimulated: false,
      };

      const negEcuMsg: Extract<
        Esp32ProtocolMessage,
        { type: 'diagnostic_response' }
      > = {
        protocolVersion: '1.0.0',
        type: 'diagnostic_response',
        messageId: 'resp-neg',
        correlationId: 'diag-1',
        timestamp: FIXED_TS,
        payload: {
          requestId: 'diag-1',
          rawHex: '7F 01 12',
          rawBytes: [0x7f, 0x01, 0x12],
          ecuSourceAddress: '7E8',
          durationMs: 18,
          transportStatus: 'ok',
          diagnosticStatus: 'negative_ecu',
          dataQuality: 'ecu_error',
          protocolState: makePhysicalVerifiedProtocolState(),
        },
        error: createEsp32ProtocolError(
          'ECU_NEGATIVE_RESPONSE',
          'ECU negative response 7F 01 12'
        ),
      };

      const negTransportResp = esp32DiagnosticResponseToTransportResponse(
        negEcuMsg,
        '01 0C',
        metadata
      );
      expect(negTransportResp.transportSuccess).toBe(true);
      expect(negTransportResp.ecuClassification).toBe('negative_ecu');
      expect(negTransportResp.error?.code).toBe('ECU_ERROR');

      const hwFailMsg: Extract<
        Esp32ProtocolMessage,
        { type: 'diagnostic_response' }
      > = {
        protocolVersion: '1.0.0',
        type: 'diagnostic_response',
        messageId: 'resp-hw',
        correlationId: 'diag-2',
        timestamp: FIXED_TS,
        payload: {
          requestId: 'diag-2',
          rawHex: '',
          rawBytes: [],
          durationMs: 40,
          transportStatus: 'hardware_error',
          diagnosticStatus: 'not_applicable',
          dataQuality: 'no_data',
          protocolState: createUnverifiedEsp32ProtocolState(),
        },
        error: createEsp32ProtocolError(
          'HARDWARE_COMMUNICATION_FAILURE',
          'CAN transceiver bus-off error'
        ),
      };

      const hwTransportResp = esp32DiagnosticResponseToTransportResponse(
        hwFailMsg,
        '01 0C',
        metadata
      );
      expect(hwTransportResp.transportSuccess).toBe(false);
      expect(hwTransportResp.error?.code).toBe('TRANSPORT_ERROR');
    });

    it('strips secret-like keys from error details and maps bidirectionally to AdapterError', () => {
      const err = createEsp32ProtocolError(
        'HARDWARE_COMMUNICATION_FAILURE',
        'Wi-Fi socket drop',
        {
          details: {
            wifiPassword: 'super-secret-password',
            ssid: 'MyCarOBD',
            psk: '12345678',
            stack: 'Error: at foo.ts:12',
            channel: 'websocket_wifi',
            retryAttempt: 2,
          },
        }
      );

      expect(err.details).toEqual({
        channel: 'websocket_wifi',
        retryAttempt: 2,
      });

      const adapterErr = mapEsp32ErrorToAdapterError(err);
      expect(adapterErr).toBeInstanceOf(AdapterError);
      expect(adapterErr.code).toBe('TRANSPORT_ERROR');

      const roundTripped = mapAdapterErrorToEsp32Error(
        new AdapterError('TIMEOUT', 'Timed out')
      );
      expect(roundTripped.code).toBe('REQUEST_TIMEOUT');
    });
  });

  describe('8. Handshake correlation integrity (Milestone 3B.1.1)', () => {
    function makeHelloAck(
      correlationId: string,
      overrides?: Partial<{
        protocolVersion: string;
        negotiatedProtocolVersion: string;
        supportedProtocolVersions: string[];
      }>
    ): Esp32ProtocolMessage {
      return {
        protocolVersion: overrides?.protocolVersion ?? '1.0.0',
        type: 'hello_ack',
        messageId: `${correlationId}-ack`,
        correlationId,
        timestamp: FIXED_TS,
        payload: {
          adapterId: 'esp32-can-01',
          adapterName: 'KurumaDiag ESP32 Bridge',
          adapterKind: 'physical',
          firmwareVersion: '1.0.0-spec',
          negotiatedProtocolVersion:
            overrides?.negotiatedProtocolVersion ?? '1.0.0',
          supportedProtocolVersions:
            overrides?.supportedProtocolVersions ?? ['1.0.0'],
          maxMessageBytes: 16384,
        },
      };
    }

    function makeVersionSupported(
      correlationId: string,
      overrides?: Partial<{
        protocolVersion: string;
        selectedVersion: string;
        supportedVersions: string[];
      }>
    ): Esp32ProtocolMessage {
      return {
        protocolVersion: overrides?.protocolVersion ?? '1.0.0',
        type: 'protocol_version_supported',
        messageId: `${correlationId}-ver`,
        correlationId,
        timestamp: FIXED_TS,
        payload: {
          selectedVersion: overrides?.selectedVersion ?? '1.0.0',
          supportedVersions: overrides?.supportedVersions ?? ['1.0.0'],
        },
      };
    }

    it('requires both hello_ack and protocol_version_supported in order with matching correlationId before handshake_complete', () => {
      const session = new Esp32ProtocolSession();
      const hello = session.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });

      const ackRes = session.handleIncoming(makeHelloAck(hello.correlationId));
      expect(ackRes.accepted).toBe(true);
      // Must NOT be handshake_complete yet until protocol_version_supported arrives
      expect(session.getPhase()).toBe('negotiating');
      expect(() => session.createGetCapabilitiesRequest()).toThrowError(
        AdapterError
      );

      const verRes = session.handleIncoming(
        makeVersionSupported(hello.correlationId)
      );
      expect(verRes.accepted).toBe(true);
      expect(session.getPhase()).toBe('handshake_complete');
      expect(session.getNegotiatedProtocolVersion()).toBe('1.0.0');
    });

    it('rejects wrong correlationId on hello_ack and protocol_version_supported', () => {
      const session = new Esp32ProtocolSession();
      const hello = session.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });

      const wrongAck = session.handleIncoming(makeHelloAck('wrong-corr-1'));
      expect(wrongAck.accepted).toBe(false);
      if (!wrongAck.accepted) {
        expect(wrongAck.anomaly).toBe('unknown_or_out_of_order_correlation');
      }
      expect(session.getPhase()).toBe('negotiating');

      // Correct hello_ack succeeds, then wrong correlationId on protocol_version_supported is rejected
      expect(
        session.handleIncoming(makeHelloAck(hello.correlationId)).accepted
      ).toBe(true);
      const wrongVer = session.handleIncoming(
        makeVersionSupported('wrong-corr-2')
      );
      expect(wrongVer.accepted).toBe(false);
      if (!wrongVer.accepted) {
        expect(wrongVer.anomaly).toBe('unknown_or_out_of_order_correlation');
      }
      expect(session.getPhase()).toBe('negotiating');
    });

    it('rejects unsolicited protocol_version_supported when no handshake is pending or after completion', () => {
      const session = new Esp32ProtocolSession();
      const unsolicited = session.handleIncoming(
        makeVersionSupported('hello-99')
      );
      expect(unsolicited.accepted).toBe(false);
      expect(session.getPhase()).toBe('uninitialized');
      expect(session.getNegotiatedProtocolVersion()).toBeNull();

      // Complete valid handshake then feed another unsolicited version confirmation
      const hello = session.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });
      expect(
        session.handleIncoming(makeHelloAck(hello.correlationId)).accepted
      ).toBe(true);
      expect(
        session.handleIncoming(makeVersionSupported(hello.correlationId))
          .accepted
      ).toBe(true);

      const postComplete = session.handleIncoming(
        makeVersionSupported('hello-extra')
      );
      expect(postComplete.accepted).toBe(false);
    });

    it('rejects duplicate handshake responses (duplicate hello_ack and duplicate protocol_version_supported)', () => {
      const session = new Esp32ProtocolSession();
      const hello = session.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });

      const ack = makeHelloAck(hello.correlationId);
      expect(session.handleIncoming(ack).accepted).toBe(true);

      const dupAckBeforeConfirm = session.handleIncoming(ack);
      expect(dupAckBeforeConfirm.accepted).toBe(false);
      if (!dupAckBeforeConfirm.accepted) {
        expect(dupAckBeforeConfirm.anomaly).toBe('duplicate_response');
      }

      const ver = makeVersionSupported(hello.correlationId);
      expect(session.handleIncoming(ver).accepted).toBe(true);

      const dupAckAfter = session.handleIncoming(ack);
      expect(dupAckAfter.accepted).toBe(false);
      if (!dupAckAfter.accepted) {
        expect(dupAckAfter.anomaly).toBe('duplicate_response');
      }

      const dupVerAfter = session.handleIncoming(ver);
      expect(dupVerAfter.accepted).toBe(false);
      if (!dupVerAfter.accepted) {
        expect(dupVerAfter.anomaly).toBe('duplicate_response');
      }
    });

    it('rejects out-of-order protocol_version_supported arriving before hello_ack', () => {
      const session = new Esp32ProtocolSession();
      const hello = session.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });

      const outOfOrder = session.handleIncoming(
        makeVersionSupported(hello.correlationId)
      );
      expect(outOfOrder.accepted).toBe(false);
      if (!outOfOrder.accepted) {
        expect(outOfOrder.anomaly).toBe('unknown_or_out_of_order_correlation');
      }
      expect(session.getPhase()).toBe('negotiating');
      expect(session.getNegotiatedProtocolVersion()).toBeNull();
    });

    it('rejects version mismatches and versions not advertised by the adapter', () => {
      // 1. Selected version not advertised in hello_ack.supportedProtocolVersions
      const session1 = new Esp32ProtocolSession();
      const hello1 = session1.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });
      const unadvertisedAck = session1.handleIncoming(
        makeHelloAck(hello1.correlationId, {
          negotiatedProtocolVersion: '1.0.0',
          supportedProtocolVersions: ['0.9.0'],
        })
      );
      expect(unadvertisedAck.accepted).toBe(false);
      expect(session1.getPhase()).toBe('handshake_failed');

      // 2. selectedVersion in protocol_version_supported not advertised in its supportedVersions
      const session2 = new Esp32ProtocolSession();
      const hello2 = session2.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });
      expect(
        session2.handleIncoming(makeHelloAck(hello2.correlationId)).accepted
      ).toBe(true);
      const unadvertisedVer = session2.handleIncoming(
        makeVersionSupported(hello2.correlationId, {
          selectedVersion: '1.0.0',
          supportedVersions: ['1.1.0'],
        })
      );
      expect(unadvertisedVer.accepted).toBe(false);
      expect(session2.getPhase()).toBe('handshake_failed');

      // 3. Version mismatch between hello_ack and protocol_version_supported (e.g. 1.0.0 vs 1.1.0)
      const session3 = new Esp32ProtocolSession();
      const hello3 = session3.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });
      expect(
        session3.handleIncoming(makeHelloAck(hello3.correlationId)).accepted
      ).toBe(true);
      const mismatchVer = session3.handleIncoming(
        makeVersionSupported(hello3.correlationId, {
          selectedVersion: '1.1.0',
          supportedVersions: ['1.0.0', '1.1.0'],
        })
      );
      expect(mismatchVer.accepted).toBe(false);
      expect(session3.getPhase()).toBe('handshake_failed');

      // 4. Envelope protocolVersion inconsistent with negotiated/selected version
      const session4 = new Esp32ProtocolSession();
      const hello4 = session4.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        preferredProtocolVersions: ['1.0.0', '0.9.0'],
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });
      // hello_ack has envelope protocolVersion 1.0.0, but claims negotiatedProtocolVersion 0.9.0
      const envMismatch = session4.handleIncoming(
        makeHelloAck(hello4.correlationId, {
          protocolVersion: '1.0.0',
          negotiatedProtocolVersion: '0.9.0',
          supportedProtocolVersions: ['0.9.0', '1.0.0'],
        })
      );
      expect(envMismatch.accepted).toBe(false);
      expect(session4.getPhase()).toBe('handshake_failed');
    });
  });

  describe('9. Context-aware wire Mode 04 & safety enforcement (Milestone 3B.1.1)', () => {
    it('rejects manually constructed Mode 04 JSON envelopes on physical and unknown adapters while permitting simulated Mode 04', () => {
      const manualMode04Json = JSON.stringify({
        protocolVersion: '1.0.0',
        type: 'diagnostic_request',
        messageId: 'manual-m04',
        correlationId: 'manual-m04',
        timestamp: FIXED_TS,
        payload: {
          requestId: 'manual-m04',
          mode: '04',
          rawBytes: [0x04],
          rawHex: '04',
          targetEcuAddress: '7DF',
          timeoutMs: 2000,
        },
      });

      // Physical adapter rejects manually constructed Mode 04 JSON
      const physCheck = validateIncomingEsp32DiagnosticRequest(manualMode04Json, {
        adapterKind: 'physical',
        isSimulated: false,
      });
      expect(physCheck.ok).toBe(false);
      if (!physCheck.ok) {
        expect(physCheck.error.code).toBe('UNSUPPORTED_OPERATION');
      }

      // Unknown adapter also rejects manually constructed Mode 04 JSON
      const unkCheck = validateIncomingEsp32DiagnosticRequest(manualMode04Json, {
        adapterKind: 'unknown',
        isSimulated: false,
      });
      expect(unkCheck.ok).toBe(false);

      // parseEsp32Envelope with safetyContext also rejects Mode 04 for physical adapters
      const parsedWithCtx = parseEsp32Envelope(manualMode04Json, {
        safetyContext: { adapterKind: 'physical', isSimulated: false },
      });
      expect(parsedWithCtx.ok).toBe(false);
      if (!parsedWithCtx.ok) {
        expect(parsedWithCtx.error.code).toBe('UNSUPPORTED_OPERATION');
      }

      // Physical Esp32ProtocolSession rejects manual Mode 04 envelope
      const physicalSession = new Esp32ProtocolSession();
      completeHandshakeAndConnect(physicalSession);
      expect(
        physicalSession.validateIncomingDiagnosticRequest(manualMode04Json).ok
      ).toBe(false);
      const inboundRes = physicalSession.handleIncoming(manualMode04Json);
      expect(inboundRes.accepted).toBe(false);
      if (!inboundRes.accepted) {
        expect(inboundRes.anomaly).toBe('safety_rejected');
        expect(inboundRes.error.code).toBe('UNSUPPORTED_OPERATION');
      }

      // Simulated adapter continues to allow simulated Mode 04
      const simCheck = validateIncomingEsp32DiagnosticRequest(manualMode04Json, {
        adapterKind: 'simulated',
        isSimulated: true,
      });
      expect(simCheck.ok).toBe(true);
    });

    it('rejects inconsistent safety context and manually tampered rawBytes, targetEcuAddress, PID, or frameNumber', () => {
      const validReadObj = {
        protocolVersion: '1.0.0',
        type: 'diagnostic_request',
        messageId: 'manual-01',
        correlationId: 'manual-01',
        timestamp: FIXED_TS,
        payload: {
          requestId: 'manual-01',
          mode: '01',
          pid: '0C',
          rawBytes: [0x01, 0x0c],
          rawHex: '01 0C',
          targetEcuAddress: '7DF',
          timeoutMs: 2000,
        },
      };

      // Inconsistent context (spoofed isSimulated: true on physical adapter) must fail
      const spoofedCtx = validateIncomingEsp32DiagnosticRequest(validReadObj, {
        adapterKind: 'physical',
        isSimulated: true,
      });
      expect(spoofedCtx.ok).toBe(false);

      // Unexpected frameNumber on Mode 01
      const badFrame = validateIncomingEsp32DiagnosticRequest(
        {
          ...validReadObj,
          payload: { ...validReadObj.payload, frameNumber: 0 },
        },
        { adapterKind: 'physical', isSimulated: false }
      );
      expect(badFrame.ok).toBe(false);

      // Unexpected PID on Mode 03
      const badMode03 = validateIncomingEsp32DiagnosticRequest(
        {
          ...validReadObj,
          payload: {
            requestId: 'manual-01',
            mode: '03',
            pid: '00',
            rawBytes: [0x03],
            rawHex: '03',
            timeoutMs: 2000,
          },
        },
        { adapterKind: 'physical', isSimulated: false }
      );
      expect(badMode03.ok).toBe(false);

      // Disallowed ECU target address (720)
      const badAddress = validateIncomingEsp32DiagnosticRequest(
        {
          ...validReadObj,
          payload: { ...validReadObj.payload, targetEcuAddress: '720' },
        },
        { adapterKind: 'physical', isSimulated: false }
      );
      expect(badAddress.ok).toBe(false);

      // Mismatched rawBytes vs rawHex
      const badBytes = validateIncomingEsp32DiagnosticRequest(
        {
          ...validReadObj,
          payload: { ...validReadObj.payload, rawBytes: [0x01, 0x0d] },
        },
        { adapterKind: 'physical', isSimulated: false }
      );
      expect(badBytes.ok).toBe(false);
    });
  });

  describe('10. Strict UTF-8 validation and state reset in SerialJsonFrameDecoder (Milestone 3B.1.1)', () => {
    it('supports streaming multi-byte UTF-8 across chunk boundaries', () => {
      const msg: Esp32ProtocolMessage = {
        protocolVersion: '1.0.0',
        type: 'disconnect',
        messageId: 'disc-utf8',
        correlationId: 'disc-utf8',
        timestamp: FIXED_TS,
        payload: { reason: '切断 €100 🚗' },
      };

      const bytes = new TextEncoder().encode(encodeSerialJsonFrame(msg));
      // Find index inside multi-byte UTF-8 sequence '€' (0xE2 0x82 0xAC)
      const euroStart = bytes.indexOf(0xe2);
      expect(euroStart).toBeGreaterThan(0);

      const decoder = new SerialJsonFrameDecoder();
      expect(decoder.push(bytes.subarray(0, euroStart + 1))).toEqual([]);
      expect(decoder.push(bytes.subarray(euroStart + 1, euroStart + 2))).toEqual(
        []
      );
      const out = decoder.push(bytes.subarray(euroStart + 2));
      expect(out).toHaveLength(1);
      expect(out[0].ok).toBe(true);
      if (out[0].ok) {
        expect(out[0].message).toEqual(msg);
      }
    });

    it('rejects invalid UTF-8 bytes with INVALID_MESSAGE instead of U+FFFD and recovers for subsequent frames', () => {
      const validMsg: Esp32ProtocolMessage = {
        protocolVersion: '1.0.0',
        type: 'heartbeat',
        messageId: 'hb-utf8-ok',
        correlationId: 'hb-utf8-ok',
        timestamp: FIXED_TS,
        payload: { sequence: 7 },
      };
      const validBytes = new TextEncoder().encode(encodeSerialJsonFrame(validMsg));

      const decoder = new SerialJsonFrameDecoder();

      // Chunk containing invalid UTF-8 (0xFF, 0xFE) terminated by \n, followed by a valid frame
      const badThenGood = new Uint8Array([
        0x7b,
        0xff,
        0xfe,
        0x0a,
        ...validBytes,
      ]);
      const outcomes1 = decoder.push(badThenGood);
      expect(outcomes1).toHaveLength(2);
      expect(outcomes1[0].ok).toBe(false);
      if (!outcomes1[0].ok) {
        expect(outcomes1[0].error.code).toBe('INVALID_MESSAGE');
      }
      expect(outcomes1[1].ok).toBe(true);
      if (outcomes1[1].ok) {
        expect(outcomes1[1].message).toEqual(validMsg);
      }

      // Split invalid UTF-8 sequence without newline first, then newline + valid frame in next chunk
      const splitBad1 = new Uint8Array([0x7b, 0x22, 0x80]); // lone continuation byte 0x80
      const outSplit1 = decoder.push(splitBad1);
      expect(outSplit1).toHaveLength(1);
      expect(outSplit1[0].ok).toBe(false);
      if (!outSplit1[0].ok) {
        expect(outSplit1[0].error.code).toBe('INVALID_MESSAGE');
      }

      const splitBad2 = new Uint8Array([0x22, 0x7d, 0x0a, ...validBytes]);
      const outSplit2 = decoder.push(splitBad2);
      expect(outSplit2).toHaveLength(1);
      expect(outSplit2[0].ok).toBe(true);
    });

    it('does not leak partial UTF-8 decoder state across reset() or flush()', () => {
      const validMsg: Esp32ProtocolMessage = {
        protocolVersion: '1.0.0',
        type: 'heartbeat',
        messageId: 'hb-clean',
        correlationId: 'hb-clean',
        timestamp: FIXED_TS,
        payload: { sequence: 9 },
      };
      const validBytes = new TextEncoder().encode(encodeSerialJsonFrame(validMsg));

      const decoder = new SerialJsonFrameDecoder();
      // Push incomplete 3-byte UTF-8 prefix (0xE2 0x82) from an abruptly dropped connection
      expect(decoder.push(new Uint8Array([0x7b, 0xe2, 0x82]))).toEqual([]);
      expect(decoder.getBufferedByteLength()).toBe(3);

      // Reset must wipe both line buffer and TextDecoder internal UTF-8 state
      decoder.reset();
      expect(decoder.getBufferedByteLength()).toBe(0);

      // Fresh valid frame on next connection must decode cleanly (would fail if 0xE2 0x82 leaked!)
      const afterReset = decoder.push(validBytes);
      expect(afterReset).toHaveLength(1);
      expect(afterReset[0].ok).toBe(true);

      // Incomplete UTF-8 sequence followed by flush() must report INVALID_MESSAGE and leave zero state
      expect(decoder.push(new Uint8Array([0x7b, 0xe2, 0x82]))).toEqual([]);
      const flushed = decoder.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].ok).toBe(false);
      if (!flushed[0].ok) {
        expect(flushed[0].error.code).toBe('INVALID_MESSAGE');
      }
      expect(decoder.getBufferedByteLength()).toBe(0);

      const afterFlush = decoder.push(validBytes);
      expect(afterFlush).toHaveLength(1);
      expect(afterFlush[0].ok).toBe(true);
    });
  });

  describe('11. Control-request timeout & cleanup across all 7 control operations (Milestone 3B.1.1)', () => {
    it('expires pending handshake cleanly and rejects late hello_ack / protocol_version_supported', () => {
      let currentMs = 1_000_000;
      const session = new Esp32ProtocolSession({
        now: () => currentMs,
        controlTimeoutMs: 500,
      });

      const hello = session.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });
      expect(session.getPendingControlOperations()).toHaveLength(1);

      currentMs += 500;
      const expired = session.expirePendingOperations();
      expect(expired).toHaveLength(1);
      expect(expired[0].type).toBe('hello');
      expect(expired[0].correlationId).toBe(hello.correlationId);
      expect(expired[0].error.code).toBe('REQUEST_TIMEOUT');
      expect(session.getPendingControlOperations()).toHaveLength(0);
      expect(session.getPhase()).toBe('handshake_failed');

      // Late hello_ack must be rejected
      const lateAck = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'hello_ack',
        messageId: 'late-ack',
        correlationId: hello.correlationId,
        timestamp: FIXED_TS,
        payload: {
          adapterId: 'esp32-can-01',
          adapterName: 'Bridge',
          adapterKind: 'physical',
          firmwareVersion: '1.0.0',
          negotiatedProtocolVersion: '1.0.0',
          supportedProtocolVersions: ['1.0.0'],
          maxMessageBytes: 16384,
        },
      });
      expect(lateAck.accepted).toBe(false);
      if (!lateAck.accepted) {
        expect(lateAck.anomaly).toBe('expired_correlation');
        expect(lateAck.error.code).toBe('REQUEST_TIMEOUT');
      }

      // Session can recover cleanly with a fresh handshake
      const helloRetry = session.createHello({
        clientName: 'KurumaDiag',
        clientVersion: '0.1.0',
        transportChannel: 'web_serial',
        timestamp: FIXED_TS,
      });
      expect(helloRetry.correlationId).not.toBe(hello.correlationId);
      expect(session.getPhase()).toBe('negotiating');
    });

    it('expires and rejects late responses for adapter_info, capabilities, connect, disconnect, heartbeat, and status_request', () => {
      let currentMs = 2_000_000;
      const session = new Esp32ProtocolSession({
        now: () => currentMs,
        controlTimeoutMs: 400,
      });

      completeHandshakeAndConnect(session);

      // 1. get_adapter_info expiration
      const infoReq = session.createGetAdapterInfoRequest({ timestamp: FIXED_TS });
      currentMs += 400;
      expect(session.expirePendingOperations().map((e) => e.type)).toEqual([
        'get_adapter_info',
      ]);
      expect(session.getPendingControlOperations()).toHaveLength(0);
      const lateInfo = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'adapter_info',
        messageId: 'late-info',
        correlationId: infoReq.correlationId,
        timestamp: FIXED_TS,
        payload: {
          adapterId: 'esp32-can-01',
          adapterName: 'Bridge',
          adapterKind: 'physical',
          firmwareVersion: '1.0.0',
          hardwareRevision: 'rev-a',
          transportChannel: 'web_serial',
          lifecycleState: 'ready',
          protocolState: makePhysicalVerifiedProtocolState(),
          isSimulated: false,
        },
      });
      expect(lateInfo.accepted).toBe(false);
      if (!lateInfo.accepted) expect(lateInfo.anomaly).toBe('expired_correlation');

      // 2. get_capabilities expiration
      const capsReq = session.createGetCapabilitiesRequest({
        timestamp: FIXED_TS,
      });
      currentMs += 400;
      expect(session.expirePendingOperations().map((e) => e.type)).toEqual([
        'get_capabilities',
      ]);
      const lateCaps = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'capabilities',
        messageId: 'late-caps',
        correlationId: capsReq.correlationId,
        timestamp: FIXED_TS,
        payload: {
          capabilities: makePhysicalCapabilities(),
          protocolState: makePhysicalVerifiedProtocolState(),
        },
      });
      expect(lateCaps.accepted).toBe(false);
      if (!lateCaps.accepted) expect(lateCaps.anomaly).toBe('expired_correlation');

      // 3. heartbeat expiration
      const hbReq = session.createHeartbeatRequest(1, { timestamp: FIXED_TS });
      currentMs += 400;
      const lateHb = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'heartbeat_ack',
        messageId: 'late-hb',
        correlationId: hbReq.correlationId,
        timestamp: FIXED_TS,
        payload: { sequence: 1, lifecycleState: 'ready', uptimeMs: 1000 },
      });
      expect(lateHb.accepted).toBe(false);
      if (!lateHb.accepted) expect(lateHb.anomaly).toBe('expired_correlation');

      // 4. status_request expiration
      const statusReq = session.createStatusRequest(true, {
        timestamp: FIXED_TS,
      });
      currentMs += 400;
      const lateStatus = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'status_update',
        messageId: 'late-status',
        correlationId: statusReq.correlationId,
        timestamp: FIXED_TS,
        payload: {
          lifecycleState: 'ready',
          connectionEpoch: 1,
          activeRequestId: null,
          queueDepth: 0,
          uptimeMs: 1000,
          protocolState: makePhysicalVerifiedProtocolState(),
        },
      });
      expect(lateStatus.accepted).toBe(false);
      if (!lateStatus.accepted) {
        expect(lateStatus.anomaly).toBe('expired_correlation');
      }

      // 5. disconnect expiration
      const discReq = session.createDisconnectRequest('User disconnect', {
        timestamp: FIXED_TS,
      });
      currentMs += 400;
      const lateDisc = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'disconnected',
        messageId: 'late-disc',
        correlationId: discReq.correlationId,
        timestamp: FIXED_TS,
        payload: {
          connectionEpoch: 1,
          reason: 'User disconnect',
          expected: true,
        },
      });
      expect(lateDisc.accepted).toBe(false);
      if (!lateDisc.accepted) expect(lateDisc.anomaly).toBe('expired_correlation');

      // 6. connect expiration transitions connecting -> error and rejects late connected
      session.handleTransportDisconnect('Reset before connect timeout check');
      const connReq = session.createConnectRequest({
        timeoutMs: 250,
        timestamp: FIXED_TS,
      });
      expect(session.getPhase()).toBe('connecting');
      currentMs += 250;
      expect(session.expirePendingOperations().map((e) => e.type)).toEqual([
        'connect',
      ]);
      expect(session.getPhase()).toBe('error');
      const lateConn = session.handleIncoming({
        protocolVersion: '1.0.0',
        type: 'connected',
        messageId: 'late-conn',
        correlationId: connReq.correlationId,
        timestamp: FIXED_TS,
        payload: {
          connectionEpoch: 2,
          transportChannel: 'web_serial',
          lifecycleState: 'ready',
          protocolState: makePhysicalVerifiedProtocolState(),
        },
      });
      expect(lateConn.accepted).toBe(false);
      if (!lateConn.accepted) expect(lateConn.anomaly).toBe('expired_correlation');
      expect(session.getPendingControlOperations()).toHaveLength(0);
    });
  });
});
