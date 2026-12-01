import type { DiagnosticAdapter } from '@kurumadiag/adapter-interface';
import {
  decodeMode09VinResponse,
  decodePidResponse,
  decodeSupportedPidsBitmask,
  EXTENDED_SENSOR_PIDS,
  parseDtcResponse,
  parseFreezeFrameEntries,
  PRIMARY_SENSOR_PIDS,
  type DecodedPidReading,
  type DiagnosticSession,
  type DtcRecord,
  type FreezeFrameSnapshot,
  type PidCode,
  type RawDiagnosticExchange,
  type VehicleInfoData,
} from '@kurumadiag/diagnostic-core';
import type { VehicleProfile } from '@kurumadiag/vehicle-data';

export interface ScanProgressCallback {
  (stepLabel: string, percent: number): void;
}

export interface FullScanOutput {
  session: DiagnosticSession;
  supportedPidsDiscovered: string[];
}

function makeExchangeId(): string {
  return `ex-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export async function runFullDiagnosticScan(
  adapter: DiagnosticAdapter,
  vehicle: VehicleProfile,
  scenarioLabel: string,
  onProgress?: ScanProgressCallback
): Promise<FullScanOutput> {
  const startedAt = new Date().toISOString();
  const rawExchanges: RawDiagnosticExchange[] = [];
  const adapterInfo = adapter.getInfo();
  let hasErrors = false;

  onProgress?.('Querying Mode 09 vehicle information...', 12);
  let vehicleInfo: VehicleInfoData | null = null;
  const vinReq = await adapter.sendRequest({
    mode: '09',
    pid: '02',
    rawCommand: '09 02',
    timeoutMs: 1500,
  });

  if (vinReq.status === 'timeout') {
    hasErrors = true;
    rawExchanges.push({
      id: makeExchangeId(),
      timestamp: vinReq.receivedAt,
      mode: '09',
      pidOrSubfunction: '02',
      requestHex: vinReq.requestHex,
      responseHex: 'TIMEOUT',
      quality: 'timeout',
      durationMs: vinReq.durationMs,
      note: vinReq.errorMessage,
    });
    vehicleInfo = {
      standardVin: null,
      ecuReportedIdentifier: null,
      identifierStatus: 'error',
      identifierValidationError:
        vinReq.errorMessage ?? 'Mode 09 PID 02 communication timeout',
      calibrationId: null,
      ecuName: vehicle.capabilities.ecuName,
      rawResponses: [],
    };
  } else {
    const decoded09 = decodeMode09VinResponse(vinReq.rawHex);
    const exchangeQuality =
      vinReq.status === 'malformed' ? 'malformed' : decoded09.quality;

    if (
      vinReq.status === 'malformed' ||
      decoded09.quality === 'ecu_error' ||
      (vinReq.status === 'ok' && decoded09.identifierStatus === 'invalid_vin_format')
    ) {
      hasErrors = true;
    }

    rawExchanges.push({
      id: makeExchangeId(),
      timestamp: vinReq.receivedAt,
      mode: '09',
      pidOrSubfunction: '02',
      requestHex: vinReq.requestHex,
      responseHex: vinReq.rawHex || vinReq.status.toUpperCase(),
      quality: exchangeQuality,
      durationMs: vinReq.durationMs,
      note: decoded09.errorReason ?? vinReq.errorMessage,
    });

    vehicleInfo = {
      standardVin: decoded09.standardVin,
      ecuReportedIdentifier: decoded09.ecuReportedIdentifier,
      identifierStatus: decoded09.identifierStatus,
      identifierValidationError: decoded09.errorReason,
      calibrationId:
        decoded09.identifierStatus === 'unsupported'
          ? null
          : vehicle.capabilities.sampleCalibrationId,
      ecuName: vehicle.capabilities.ecuName,
      rawResponses: vinReq.rawHex ? [vinReq.rawHex] : [],
    };
  }

  onProgress?.('Discovering Mode 01 supported PID bitmask...', 26);
  const bitmaskRes = await adapter.sendRequest({
    mode: '01',
    pid: '00',
    rawCommand: '01 00',
    timeoutMs: 1500,
  });
  const supportedPidsDiscovered =
    bitmaskRes.status === 'ok' ? decodeSupportedPidsBitmask(bitmaskRes.rawHex) : [];

  rawExchanges.push({
    id: makeExchangeId(),
    timestamp: bitmaskRes.receivedAt,
    mode: '01',
    pidOrSubfunction: '00',
    requestHex: bitmaskRes.requestHex,
    responseHex: bitmaskRes.rawHex || bitmaskRes.status.toUpperCase(),
    quality:
      bitmaskRes.status === 'ok'
        ? 'valid'
        : bitmaskRes.status === 'timeout'
        ? 'timeout'
        : bitmaskRes.status === 'malformed'
        ? 'malformed'
        : 'ecu_error',
    durationMs: bitmaskRes.durationMs,
    note: bitmaskRes.errorMessage,
  });

  onProgress?.('Polling Mode 01 monitor status & powertrain PIDs...', 45);
  const scanPids: PidCode[] = ['01', ...EXTENDED_SENSOR_PIDS];
  const pidReadings: DecodedPidReading[] = [];
  for (const pid of scanPids) {
    const res = await adapter.sendRequest({
      mode: '01',
      pid,
      rawCommand: `01 ${pid}`,
      timeoutMs: 1500,
    });

    const isProfileSupported =
      vehicle.capabilities.supportedPids.includes(pid) ||
      supportedPidsDiscovered.includes(pid);

    const decoded = decodePidResponse(pid, res.rawHex, {
      mode: '01',
      timestamp: res.receivedAt,
      isTimeout: res.status === 'timeout',
      supportStatus: isProfileSupported ? 'supported' : 'unsupported',
    });

    if (
      decoded.quality === 'timeout' ||
      decoded.quality === 'malformed' ||
      decoded.quality === 'ecu_error'
    ) {
      hasErrors = true;
    }

    pidReadings.push(decoded);
    rawExchanges.push({
      id: makeExchangeId(),
      timestamp: res.receivedAt,
      mode: '01',
      pidOrSubfunction: pid,
      requestHex: res.requestHex,
      responseHex: res.rawHex || res.status.toUpperCase(),
      quality: decoded.quality,
      durationMs: res.durationMs,
      note: decoded.errorReason ?? res.errorMessage,
    });
  }

  onProgress?.('Scanning Modes 03 / 07 / 0A for Diagnostic Trouble Codes...', 72);
  const dtcs: DtcRecord[] = [];
  const dtcModes: Array<'03' | '07' | '0A'> = ['03', '07', '0A'];

  for (const mode of dtcModes) {
    const res = await adapter.sendRequest({
      mode,
      rawCommand: mode,
      timeoutMs: 1500,
    });

    if (res.status === 'timeout') {
      hasErrors = true;
      rawExchanges.push({
        id: makeExchangeId(),
        timestamp: res.receivedAt,
        mode,
        pidOrSubfunction: '00',
        requestHex: res.requestHex,
        responseHex: 'TIMEOUT',
        quality: 'timeout',
        durationMs: res.durationMs,
        note: res.errorMessage,
      });
      continue;
    }

    const parsed = parseDtcResponse(
      mode,
      res.rawHex,
      `${vehicle.capabilities.ecuAddress} (${vehicle.capabilities.ecuName})`
    );

    if (parsed.quality === 'malformed') {
      hasErrors = true;
    }

    dtcs.push(...parsed.dtcs);
    rawExchanges.push({
      id: makeExchangeId(),
      timestamp: res.receivedAt,
      mode,
      pidOrSubfunction: '00',
      requestHex: res.requestHex,
      responseHex: res.rawHex,
      quality: parsed.quality === 'valid' ? 'valid' : parsed.quality,
      durationMs: res.durationMs,
      note: parsed.errorReason ?? res.errorMessage,
    });
  }

  onProgress?.('Retrieving Mode 02 Freeze-Frame snapshots...', 90);
  const freezeFrames: FreezeFrameSnapshot[] = [];
  if (dtcs.length > 0 && vehicle.capabilities.supportedServices.includes('02')) {
    const ffEntries: { pid: PidCode; rawHex: string }[] = [];
    for (const pid of PRIMARY_SENSOR_PIDS) {
      const ffRes = await adapter.sendRequest({
        mode: '02',
        pid,
        frameNumber: 0,
        rawCommand: `02 ${pid} 00`,
        timeoutMs: 1500,
      });
      rawExchanges.push({
        id: makeExchangeId(),
        timestamp: ffRes.receivedAt,
        mode: '02',
        pidOrSubfunction: pid,
        requestHex: ffRes.requestHex,
        responseHex: ffRes.rawHex || ffRes.status.toUpperCase(),
        quality:
          ffRes.status === 'ok'
            ? 'valid'
            : ffRes.status === 'timeout'
            ? 'timeout'
            : 'malformed',
        durationMs: ffRes.durationMs,
        note: ffRes.errorMessage,
      });
      if (ffRes.status === 'ok' && ffRes.rawHex !== 'NO DATA') {
        ffEntries.push({ pid, rawHex: ffRes.rawHex });
      }
    }

    if (ffEntries.length > 0) {
      const triggerCode =
        dtcs.find((d) => d.status === 'stored')?.code ?? dtcs[0]?.code ?? null;
      const snapshot = parseFreezeFrameEntries(
        ffEntries,
        0,
        triggerCode,
        new Date().toISOString()
      );
      freezeFrames.push(snapshot);
      const targetDtc = dtcs.find((d) => d.code === triggerCode);
      if (targetDtc) {
        targetDtc.freezeFrame = snapshot;
      }
    }
  }

  const completedAt = new Date().toISOString();
  onProgress?.('Scan complete', 100);

  const session: DiagnosticSession = {
    id: `sim-session-${Date.now()}`,
    vehicleId: vehicle.identity.id,
    vehicleSnapshot: {
      id: vehicle.identity.id,
      manufacturer: vehicle.identity.manufacturer,
      model: vehicle.identity.model,
      generation: vehicle.identity.generation,
      modelYear: vehicle.identity.modelYear,
      standardVin: vehicle.identity.standardVin,
      japaneseFrameNumber: vehicle.identity.japaneseFrameNumber,
      chassisCode: vehicle.identity.chassisCode,
      ecuReportedIdentifier:
        vehicleInfo?.ecuReportedIdentifier ?? vehicle.identity.ecuReportedIdentifier ?? null,
      market: vehicle.identity.marketLabel,
      engine: vehicle.identity.engine,
      fuelType: vehicle.identity.fuelType,
      transmission: vehicle.identity.transmission,
      isSimulatedExample: true,
    },
    adapterInfo: {
      id: adapterInfo.id,
      name: adapterInfo.name,
      transport: adapterInfo.transport,
      protocol: adapterInfo.protocol,
      isSimulated: true,
    },
    isSimulated: true,
    scenarioLabel,
    startedAt,
    completedAt,
    status: hasErrors ? 'partial_errors' : 'completed',
    vehicleInfo,
    pidReadings,
    telemetrySeries: pidReadings
      .filter((r) => r.quality === 'valid' && r.value !== null && r.pid !== '01' && r.pid !== '00')
      .map((r) => ({
        timestamp: r.timestamp,
        pid: r.pid,
        value: r.value as number,
        unit: r.unit,
      })),
    dtcs,
    freezeFrames,
    rawExchanges,
    notes: '',
  };

  return { session, supportedPidsDiscovered };
}

export async function pollSingleSensorPid(
  adapter: DiagnosticAdapter,
  pid: PidCode,
  vehicle: VehicleProfile
): Promise<{ reading: DecodedPidReading; exchange: RawDiagnosticExchange }> {
  const res = await adapter.sendRequest({
    mode: '01',
    pid,
    rawCommand: `01 ${pid}`,
    timeoutMs: 1200,
  });

  const isProfileSupported = vehicle.capabilities.supportedPids.includes(pid);
  const reading = decodePidResponse(pid, res.rawHex, {
    mode: '01',
    timestamp: res.receivedAt,
    isTimeout: res.status === 'timeout',
    supportStatus: isProfileSupported ? 'supported' : 'unsupported',
  });

  const exchange: RawDiagnosticExchange = {
    id: makeExchangeId(),
    timestamp: res.receivedAt,
    mode: '01',
    pidOrSubfunction: pid,
    requestHex: res.requestHex,
    responseHex: res.rawHex || res.status.toUpperCase(),
    quality: reading.quality,
    durationMs: res.durationMs,
    note: reading.errorReason ?? res.errorMessage,
  };

  return { reading, exchange };
}
