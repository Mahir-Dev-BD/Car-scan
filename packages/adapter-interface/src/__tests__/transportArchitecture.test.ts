import { describe, expect, it } from 'vitest';
import {
  AdapterError,
  AdapterLifecycleMachine,
  createUnknownProtocolIdentification,
  identifyProtocolFromProbe,
  isValidLifecycleTransition,
  mapProtocolLabelToId,
  PROTOCOL_DISPLAY_LABELS,
  SerializedRequestQueue,
  TransportBackedAdapter,
  validateSafeDiagnosticRequest,
  type AdapterConnectOptions,
  type AdapterEvent,
  type AdapterKind,
  type AdapterLifecycleState,
  type DiagnosticTransport,
  type ProtocolId,
  type ProtocolIdentificationResult,
  type TransportCapabilities,
  type TransportConnectionMetadata,
  type TransportConnectionStatus,
  type TransportEventListener,
  type TransportRequest,
  type TransportResponse,
} from '@kurumadiag/adapter-interface';

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AdapterError('CANCELLED', 'Cancelled'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AdapterError('CANCELLED', 'Cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

class MockDiagnosticTransport implements DiagnosticTransport {
  private status: TransportConnectionStatus = 'disconnected';
  private epoch = 0;
  private listeners = new Set<TransportEventListener>();
  public activeInFlight = 0;
  public maxObservedInFlight = 0;
  public executedRequestIds: string[] = [];

  public connectDelayMs = 5;
  public requestDelayMs = 10;
  public failConnect = false;
  public failInit = false;
  public failDisconnect = false;
  public protocolResult: ProtocolIdentificationResult | null = null;
  public adapterKind: AdapterKind = 'physical';
  public isSimulated = false;
  public customResponder?: (req: TransportRequest) => Promise<TransportResponse> | TransportResponse;

  public getMetadata(): TransportConnectionMetadata {
    return {
      transportId: 'mock-transport-01',
      transportType: 'web_serial',
      adapterKind: this.adapterKind,
      adapterName: 'Mock Transport Adapter',
      firmwareVersion: 'MOCK-FW-1.0',
      connectionEpoch: this.epoch,
      isSimulated: this.isSimulated,
    };
  }

  public getCapabilities(): TransportCapabilities {
    return {
      transportType: 'web_serial',
      adapterKind: this.adapterKind,
      requiresSerializedQueue: true,
      supportsCancellation: true,
      supportsTimeout: true,
      supportedProtocols: [
        'iso_15765_4_can_11bit_500kbps',
        'iso_9141_2',
      ],
      maxConcurrentRequests: 1,
      browserApiRequirement: 'web_serial',
    };
  }

  public getStatus(): TransportConnectionStatus {
    return this.status;
  }

  public onEvent(listener: TransportEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public emit(event: AdapterEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  public async connect(_options?: AdapterConnectOptions): Promise<TransportConnectionMetadata> {
    this.epoch += 1;
    this.status = 'connecting';
    await delay(this.connectDelayMs);
    if (this.failConnect) {
      this.status = 'error';
      throw new AdapterError('CONNECTION_FAILED', 'Mock physical port open failed', {
        category: 'transport',
      });
    }
    this.status = 'connected';
    return this.getMetadata();
  }

  public async disconnect(_reason?: string): Promise<void> {
    if (this.status === 'disconnected') return;
    this.status = 'disconnecting';
    await delay(5);
    if (this.failDisconnect) {
      this.status = 'error';
      throw new AdapterError('TRANSPORT_ERROR', 'Port close error');
    }
    this.status = 'disconnected';
  }

  public triggerUnexpectedDisconnect(reason = 'USB serial cable unplugged'): void {
    const currentEpoch = this.epoch;
    this.status = 'error';
    this.emit({
      type: 'unexpected_disconnect',
      connectionEpoch: currentEpoch,
      timestamp: new Date().toISOString(),
      reason,
    });
  }

  public async identifyProtocol(): Promise<ProtocolIdentificationResult> {
    if (this.failInit) {
      throw new AdapterError('INITIALIZATION_FAILED', 'ELM ATZ reset timed out', {
        category: 'protocol',
      });
    }
    if (this.protocolResult) {
      return this.protocolResult;
    }
    return identifyProtocolFromProbe({
      candidateProtocol: 'iso_15765_4_can_11bit_500kbps',
      rawProbeRequest: '01 00',
      rawProbeResponse: '41 00 BE 1F A8 13',
      transportSuccess: true,
      adapterReportedCapabilities: this.getCapabilities().supportedProtocols,
    });
  }

  public async send(request: TransportRequest): Promise<TransportResponse> {
    this.activeInFlight += 1;
    this.maxObservedInFlight = Math.max(this.maxObservedInFlight, this.activeInFlight);
    this.executedRequestIds.push(request.requestId);

    try {
      await delay(this.requestDelayMs, request.signal);
      if (this.customResponder) {
        return await this.customResponder(request);
      }
      return {
        requestId: request.requestId,
        rawRequest: request.rawCommand,
        rawResponse: '41 0C 1A F8',
        timestamp: new Date().toISOString(),
        durationMs: this.requestDelayMs,
        transportSuccess: true,
        ecuClassification: 'positive',
        metadata: this.getMetadata(),
      };
    } finally {
      this.activeInFlight -= 1;
    }
  }
}

describe('Milestone 3A: Transport & Adapter Architecture', () => {
  describe('Transport contract & error classification', () => {
    it('connects cleanly, executes requests preserving raw metadata, and separates transport vs ECU vs validation errors', async () => {
      const transport = new MockDiagnosticTransport();
      const adapter = new TransportBackedAdapter({ transport });

      expect(adapter.getLifecycleState()).toBe('disconnected');
      await adapter.connect();
      expect(adapter.getLifecycleState()).toBe('ready');
      expect(adapter.getInfo().adapterKind).toBe('physical');
      expect(adapter.getProtocolIdentification().status).toBe('identified');

      // Successful exchange
      const okTr = await adapter.sendTransportRequest({
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
      });
      expect(okTr.transportSuccess).toBe(true);
      expect(okTr.ecuClassification).toBe('positive');
      expect(okTr.rawRequest).toBe('01 0C');
      expect(okTr.rawResponse).toBe('41 0C 1A F8');
      expect(okTr.metadata.transportType).toBe('web_serial');

      // ECU negative response is a transport success with negative_ecu classification
      transport.customResponder = (req) => ({
        requestId: req.requestId,
        rawRequest: req.rawCommand,
        rawResponse: '7F 01 12',
        timestamp: new Date().toISOString(),
        durationMs: 3,
        transportSuccess: true,
        ecuClassification: 'negative_ecu',
        metadata: transport.getMetadata(),
        error: {
          code: 'ECU_ERROR',
          category: 'ecu',
          message: 'ECU negative response 7F 01 12',
          recoverable: true,
        },
      });
      const ecuNeg = await adapter.sendTransportRequest({
        mode: '01',
        pid: '0B',
        rawCommand: '01 0B',
      });
      expect(ecuNeg.transportSuccess).toBe(true);
      expect(ecuNeg.ecuClassification).toBe('negative_ecu');
      expect(ecuNeg.error?.category).toBe('ecu');

      // Malformed frame is transport success with validation error category
      transport.customResponder = (req) => ({
        requestId: req.requestId,
        rawRequest: req.rawCommand,
        rawResponse: '41 0C ZZ',
        timestamp: new Date().toISOString(),
        durationMs: 3,
        transportSuccess: true,
        ecuClassification: 'malformed_frame',
        metadata: transport.getMetadata(),
        error: {
          code: 'MALFORMED_RESPONSE',
          category: 'validation',
          message: 'Invalid hex token ZZ',
          recoverable: true,
        },
      });
      const malformed = await adapter.sendRequest({
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
      });
      expect(malformed.status).toBe('malformed');
      expect(malformed.errorCode).toBe('MALFORMED_RESPONSE');

      // Transport error throws AdapterError with transport category
      transport.customResponder = (req) => ({
        requestId: req.requestId,
        rawRequest: req.rawCommand,
        rawResponse: '',
        timestamp: new Date().toISOString(),
        durationMs: 2,
        transportSuccess: false,
        ecuClassification: 'not_applicable',
        metadata: transport.getMetadata(),
        error: {
          code: 'TRANSPORT_ERROR',
          category: 'transport',
          message: 'Serial framing parity error',
          recoverable: true,
        },
      });
      await expect(
        adapter.sendRequest({ mode: '01', pid: '0C', rawCommand: '01 0C' })
      ).rejects.toMatchObject({ code: 'TRANSPORT_ERROR', category: 'transport' });
    });

    it('handles failed connection, timeout, cancellation, disconnect during pending, and unexpected disconnection', async () => {
      const transport = new MockDiagnosticTransport();
      transport.failConnect = true;
      const adapter = new TransportBackedAdapter({ transport });

      await expect(adapter.connect()).rejects.toMatchObject({
        code: 'CONNECTION_FAILED',
      });
      expect(adapter.getLifecycleState()).toBe('error');

      // Reconnect after error
      transport.failConnect = false;
      await adapter.connect();
      expect(adapter.getLifecycleState()).toBe('ready');

      // Request timeout
      transport.requestDelayMs = 80;
      await expect(
        adapter.sendRequest({
          mode: '01',
          pid: '0C',
          rawCommand: '01 0C',
          timeoutMs: 15,
        })
      ).rejects.toMatchObject({ code: 'TIMEOUT' });

      // Wait briefly for slow mock transport cleanup
      await delay(90);

      // Request cancellation via AbortSignal
      const ac = new AbortController();
      const cancelledPromise = adapter.sendRequest({
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
        timeoutMs: 500,
        signal: ac.signal,
      });
      setTimeout(() => ac.abort(), 10);
      await expect(cancelledPromise).rejects.toMatchObject({ code: 'CANCELLED' });

      // Disconnect while request is pending
      const pendingWhileDisconnecting = adapter.sendRequest({
        mode: '01',
        pid: '05',
        rawCommand: '01 05',
        timeoutMs: 500,
      });
      await delay(10);
      const disconnectPromise = adapter.disconnect('User closed port');
      await expect(pendingWhileDisconnecting).rejects.toMatchObject({
        code: 'DISCONNECTED_DURING_REQUEST',
      });
      await disconnectPromise;
      expect(adapter.getLifecycleState()).toBe('disconnected');

      // Unexpected disconnect aborts pending request and moves lifecycle to error
      await adapter.connect();
      const events: AdapterEvent[] = [];
      adapter.onAdapterEvent((e) => events.push(e));
      const pendingDuringDrop = adapter.sendRequest({
        mode: '01',
        pid: '0C',
        rawCommand: '01 0C',
        timeoutMs: 500,
      });
      await delay(10);
      transport.triggerUnexpectedDisconnect('Bluetooth link lost');
      await expect(pendingDuringDrop).rejects.toMatchObject({
        code: 'DISCONNECTED_DURING_REQUEST',
      });
      expect(adapter.getLifecycleState()).toBe('error');
      expect(events.some((e) => e.type === 'unexpected_disconnect')).toBe(true);
    });
  });

  describe('Adapter lifecycle state machine', () => {
    it('enforces valid state transitions, blocks requests before ready, prevents duplicates, handles init failure, and prevents stale connections', async () => {
      expect(isValidLifecycleTransition('disconnected', 'connecting')).toBe(true);
      expect(isValidLifecycleTransition('disconnected', 'ready')).toBe(false);
      expect(isValidLifecycleTransition('connecting', 'ready')).toBe(false);
      expect(isValidLifecycleTransition('initializing', 'ready')).toBe(true);
      expect(isValidLifecycleTransition('ready', 'disconnecting')).toBe(true);

      const machine = new AdapterLifecycleMachine();
      const epoch1 = machine.beginConnect();
      expect(machine.getState()).toBe('connecting');
      expect(() => machine.beginConnect()).toThrow(AdapterError);
      expect(() => machine.transition('ready', epoch1)).toThrow(AdapterError);

      // Stale epoch cannot overwrite newer connection state
      expect(machine.transition('connected', epoch1)).toBe(true);
      const epoch2 = machine.invalidateEpoch();
      expect(epoch2).toBeGreaterThan(epoch1);
      expect(machine.transition('initializing', epoch1)).toBe(false);
      expect(machine.getState()).toBe('connected');

      // Full adapter lifecycle transitions and duplicate connect guard
      const transport = new MockDiagnosticTransport();
      transport.connectDelayMs = 20;
      const adapter = new TransportBackedAdapter({ transport });
      const seenStates: AdapterLifecycleState[] = [];
      adapter.onLifecycleChange((s) => seenStates.push(s));

      // Request before ready is rejected
      await expect(
        adapter.sendRequest({ mode: '01', pid: '0C', rawCommand: '01 0C' })
      ).rejects.toMatchObject({ code: 'NOT_CONNECTED' });

      const firstConnect = adapter.connect();
      // Duplicate connection attempt while connecting must fail
      await expect(adapter.connect()).rejects.toMatchObject({
        code: 'INVALID_TRANSITION',
      });
      // Request while connecting (not yet ready) must fail
      await expect(
        adapter.sendRequest({ mode: '01', pid: '0C', rawCommand: '01 0C' })
      ).rejects.toMatchObject({ code: 'NOT_READY' });

      await firstConnect;
      expect(seenStates).toEqual([
        'connecting',
        'connected',
        'initializing',
        'ready',
      ]);

      await adapter.disconnect();
      expect(seenStates).toEqual([
        'connecting',
        'connected',
        'initializing',
        'ready',
        'disconnecting',
        'disconnected',
      ]);

      // Initialization failure moves adapter to error and disconnects transport
      transport.failInit = true;
      await expect(adapter.connect()).rejects.toMatchObject({
        code: 'INITIALIZATION_FAILED',
      });
      expect(adapter.getLifecycleState()).toBe('error');
      expect(transport.getStatus()).toBe('disconnected');

      // Clean reconnection after initialization failure
      transport.failInit = false;
      await adapter.connect();
      expect(adapter.getLifecycleState()).toBe('ready');

      // Stale connect attempt aborted by disconnect cannot overwrite disconnected state
      await adapter.disconnect();
      transport.connectDelayMs = 40;
      const slowConnect = adapter.connect();
      await delay(10);
      await adapter.disconnect('Cancelled connect');
      await slowConnect.catch(() => {});
      expect(adapter.getLifecycleState()).toBe('disconnected');
    });
  });

  describe('Protocol identification and no-silent-fallback guarantees', () => {
    it('represents all 6 supported protocols, unknown, unsupported, and rejects silent CAN fallback', () => {
      const supportedIds: ProtocolId[] = [
        'iso_15765_4_can_11bit_500kbps',
        'iso_15765_4_can_29bit_500kbps',
        'iso_15765_4_can_11bit_250kbps',
        'iso_15765_4_can_29bit_250kbps',
        'iso_9141_2',
        'iso_14230_4_kwp2000',
      ];

      for (const id of supportedIds) {
        const res = identifyProtocolFromProbe({
          candidateProtocol: PROTOCOL_DISPLAY_LABELS[id],
          rawProbeRequest: '01 00',
          rawProbeResponse: '41 00 BE 1F A8 13',
          transportSuccess: true,
          adapterReportedCapabilities: supportedIds,
        });
        expect(res.protocolId).toBe(id);
        expect(res.status).toBe('identified');
        expect(res.source).toBe('ecu_exchange');
      }

      // Unknown protocol remains unknown with no CAN fallback
      expect(mapProtocolLabelToId('')).toBe('unknown');
      expect(mapProtocolLabelToId('Unknown')).toBe('unknown');
      expect(mapProtocolLabelToId('ISO 15765-4 CAN')).toBe('unsupported'); // baud/bit width unspecified

      const unknownProbe = identifyProtocolFromProbe({
        candidateProtocol: 'Unknown',
        rawProbeRequest: '01 00',
        rawProbeResponse: '41 00 BE 1F A8 13',
        transportSuccess: true,
        adapterReportedCapabilities: supportedIds,
      });
      expect(unknownProbe.protocolId).toBe('unknown');
      expect(unknownProbe.status).toBe('unknown');
      expect(unknownProbe.dtcFormat).toBe('unknown');
      expect(unknownProbe.adapterReportedCapabilities).toEqual(supportedIds);

      // Unsupported protocol remains unsupported
      const unsupportedProbe = identifyProtocolFromProbe({
        candidateProtocol: 'JOBD-Proprietary-Legacy',
        rawProbeRequest: '01 00',
        rawProbeResponse: '41 00 BE 1F A8 13',
        transportSuccess: true,
        adapterReportedCapabilities: supportedIds,
      });
      expect(unsupportedProbe.protocolId).toBe('unsupported');
      expect(unsupportedProbe.status).toBe('unsupported');
      expect(unsupportedProbe.dtcFormat).toBe('unsupported');

      // Failed probe (NO DATA, 7F, malformed, or transport fail) NEVER falls back to CAN
      const noDataProbe = identifyProtocolFromProbe({
        candidateProtocol: 'iso_15765_4_can_11bit_500kbps',
        rawProbeRequest: '01 00',
        rawProbeResponse: 'NO DATA',
        transportSuccess: true,
        adapterReportedCapabilities: supportedIds,
      });
      expect(noDataProbe.protocolId).toBe('unknown');
      expect(noDataProbe.status).toBe('unknown');

      const negativeProbe = identifyProtocolFromProbe({
        candidateProtocol: 'iso_15765_4_can_11bit_500kbps',
        rawProbeRequest: '01 00',
        rawProbeResponse: '7F 01 11',
        transportSuccess: true,
        adapterReportedCapabilities: supportedIds,
      });
      expect(negativeProbe.protocolId).toBe('unknown');
      expect(negativeProbe.status).toBe('failed');

      const transportFailProbe = identifyProtocolFromProbe({
        candidateProtocol: 'iso_15765_4_can_11bit_500kbps',
        rawProbeRequest: '01 00',
        rawProbeResponse: '',
        transportSuccess: false,
        adapterReportedCapabilities: supportedIds,
      });
      expect(transportFailProbe.protocolId).toBe('unknown');
      expect(transportFailProbe.status).toBe('failed');

      const unverified = createUnknownProtocolIdentification(supportedIds);
      expect(unverified.status).toBe('unknown');
      expect(unverified.source).toBe('unverified');
      expect(unverified.adapterReportedCapabilities).toEqual(supportedIds);
    });
  });

  describe('Serialized request queue', () => {
    it('executes queued requests in FIFO order without concurrent overlap and rejects queued items on cancel/disconnect/reconnect', async () => {
      const queue = new SerializedRequestQueue();
      queue.setEpoch(1);

      let active = 0;
      let maxActive = 0;
      const order: string[] = [];

      const makeTask = (id: string, ms: number, signal?: AbortSignal) =>
        queue.enqueue({
          requestId: id,
          epoch: 1,
          timeoutMs: 500,
          signal,
          execute: async (innerSignal) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            order.push(`start:${id}`);
            try {
              await delay(ms, innerSignal);
              order.push(`end:${id}`);
              return id;
            } finally {
              active -= 1;
            }
          },
        });

      const ac2 = new AbortController();
      const p1 = makeTask('r1', 20);
      const p2 = makeTask('r2', 20, ac2.signal);
      const p3 = makeTask('r3', 15);
      const p2Assertion = expect(p2).rejects.toMatchObject({ code: 'CANCELLED' });
      ac2.abort(); // Cancel r2 while queued behind r1

      await expect(p1).resolves.toBe('r1');
      await p2Assertion;
      await expect(p3).resolves.toBe('r3');
      expect(maxActive).toBe(1);
      expect(order).toEqual(['start:r1', 'end:r1', 'start:r3', 'end:r3']);

      // Timeout handling
      await expect(
        queue.enqueue({
          requestId: 'r-timeout',
          epoch: 1,
          timeoutMs: 10,
          execute: async (signal) => {
            await delay(80, signal);
            return 'late';
          },
        })
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
      await delay(90);

      // Disconnect while queued & stale epoch after reconnect
      const q1 = makeTask('q1', 40);
      const q2 = makeTask('q2', 10);
      const q1Assertion = expect(q1).rejects.toMatchObject({ code: 'DISCONNECTED_DURING_REQUEST' });
      const q2Assertion = expect(q2).rejects.toMatchObject({ code: 'DISCONNECTED_DURING_REQUEST' });
      queue.abortAll('DISCONNECTED_DURING_REQUEST', 'Link dropped');
      await q1Assertion;
      await q2Assertion;

      // Old epoch request submitted after epoch incremented is rejected
      await expect(
        queue.enqueue({
          requestId: 'stale-1',
          epoch: 1,
          timeoutMs: 200,
          execute: async () => 'should-not-run',
        })
      ).rejects.toMatchObject({ code: 'DISCONNECTED_DURING_REQUEST' });
    });
  });

  describe('Diagnostic command safety allowlist', () => {
    it('allows standard OBD-II reads, rejects arbitrary raw/UDS commands, and restricts Mode 04 strictly to simulated adapters', () => {
      const physicalCtx = { adapterKind: 'physical' as const, isSimulated: false };
      const simCtx = { adapterKind: 'simulated' as const, isSimulated: true };

      expect(
        validateSafeDiagnosticRequest(
          { mode: '01', pid: '0C', rawCommand: '01 0C' },
          physicalCtx
        ).normalizedCommand
      ).toBe('01 0C');

      // Mode 04 allowed ONLY on simulated adapter
      expect(
        validateSafeDiagnosticRequest({ mode: '04', rawCommand: '04' }, simCtx).normalizedCommand
      ).toBe('04');
      expect(() =>
        validateSafeDiagnosticRequest({ mode: '04', rawCommand: '04' }, physicalCtx)
      ).toThrowError(AdapterError);
      expect(() =>
        validateSafeDiagnosticRequest(
          { mode: '04', rawCommand: '04' },
          { adapterKind: 'unknown', isSimulated: false }
        )
      ).toThrowError(/simulated/i);

      // Reject arbitrary AT, UDS write, or mismatched commands
      expect(() =>
        validateSafeDiagnosticRequest(
          { mode: '01', pid: '0C', rawCommand: '2E F1 90' },
          simCtx
        )
      ).toThrowError(AdapterError);
      expect(() =>
        validateSafeDiagnosticRequest(
          { mode: '01', pid: '0C', rawCommand: 'ATZ' },
          simCtx
        )
      ).toThrowError(AdapterError);
      expect(() =>
        validateSafeDiagnosticRequest(
          { mode: '01', pid: 'FF', rawCommand: '01 FF' },
          simCtx
        )
      ).toThrowError(AdapterError);
    });
  });
});
