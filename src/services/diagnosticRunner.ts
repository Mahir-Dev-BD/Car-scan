import type { DiagnosticAdapter } from '@kurumadiag/adapter-interface';
import {
  decodeMode02TriggerDtc,
  decodeMode09CalibrationIdResponse,
  decodeMode09SupportedPidsBitmask,
  decodeMode09VinResponse,
  decodePidResponse,
  decodeSupportedPidsBitmask,
  EXTENDED_SENSOR_PIDS,
  parseDtcResponse,
  parseFreezeFrameEntries,
  parseRawHexFrame,
  PRIMARY_SENSOR_PIDS,
  resolveDtcProtocolFormat,
  type CalibrationIdStatus,
  type DecodedPidReading,
  type DiagnosticSession,
  type DtcRecord,
  type FreezeFrameSnapshot,
  type Mode09RawResponseRecord,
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
  const mode09RawResponses: string[] = [];
  const mode09RawDetails: Mode09RawResponseRecord[] = [];

  const vinReq = await adapter.sendRequest({
    mode: '09',
    pid: '02',
    rawCommand: '09 02',
    timeoutMs: 1500,
  });

  let standardVin: string | null = null;
  let ecuReportedIdentifier: string | null = null;
  let identifierStatus: VehicleInfoData['identifierStatus'] = 'error';
  let identifierValidationError: string | undefined;
  let mode09ServiceUnsupported = !vehicle.capabilities.supportedServices.includes('09');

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
    mode09RawDetails.push({
      pid: '02',
      requestHex: vinReq.requestHex,
      responseHex: 'TIMEOUT',
      quality: 'timeout',
      source: 'no_response',
    });
    identifierStatus = 'error';
    identifierValidationError =
      vinReq.errorMessage ?? 'Mode 09 PID 02 communication timeout';
  } else {
    const decoded09 = decodeMode09VinResponse(vinReq.rawHex);
    const exchangeQuality =
      vinReq.status === 'malformed' ? 'malformed' : decoded09.quality;

    if (
      vinReq.status === 'malformed' ||
      decoded09.quality === 'malformed' ||
      decoded09.quality === 'ecu_error' ||
      (vinReq.status === 'ok' && decoded09.identifierStatus === 'invalid_vin_format')
    ) {
      hasErrors = true;
    }

    if (decoded09.rawHex === '7F 09 11') {
      mode09ServiceUnsupported = true;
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
      note:
        decoded09.classificationNote ?? decoded09.errorReason ?? vinReq.errorMessage,
    });

    if (vinReq.rawHex) {
      mode09RawResponses.push(vinReq.rawHex);
    }
    mode09RawDetails.push({
      pid: '02',
      requestHex: vinReq.requestHex,
      responseHex: vinReq.rawHex || vinReq.status.toUpperCase(),
      quality: exchangeQuality,
      source: vinReq.rawHex ? 'ecu_response' : 'no_response',
    });

    standardVin = decoded09.standardVin;
    ecuReportedIdentifier = decoded09.ecuReportedIdentifier;
    identifierStatus = decoded09.identifierStatus;
    identifierValidationError = decoded09.classificationNote ?? decoded09.errorReason;
  }

  let calibrationId: string | null = null;
  let calibrationIdStatus: CalibrationIdStatus = 'unavailable';
  let calibrationIdNote: string | undefined;

  if (mode09ServiceUnsupported) {
    calibrationId = null;
    calibrationIdStatus = 'unavailable';
    calibrationIdNote =
      'Calibration ID unavailable (Mode 09 not supported by vehicle profile or ECU)';
  } else {
    let shouldRequestPid04 = true;
    const mode09Pid00Res = await adapter.sendRequest({
      mode: '09',
      pid: '00',
      rawCommand: '09 00',
      timeoutMs: 1500,
    });

    if (mode09Pid00Res.status === 'timeout') {
      hasErrors = true;
      rawExchanges.push({
        id: makeExchangeId(),
        timestamp: mode09Pid00Res.receivedAt,
        mode: '09',
        pidOrSubfunction: '00',
        requestHex: mode09Pid00Res.requestHex,
        responseHex: 'TIMEOUT',
        quality: 'timeout',
        durationMs: mode09Pid00Res.durationMs,
        note: mode09Pid00Res.errorMessage,
      });
      mode09RawDetails.push({
        pid: '00',
        requestHex: mode09Pid00Res.requestHex,
        responseHex: 'TIMEOUT',
        quality: 'timeout',
        source: 'no_response',
      });
      shouldRequestPid04 = false;
      calibrationIdStatus = 'error';
      calibrationIdNote =
        mode09Pid00Res.errorMessage ?? 'Mode 09 PID 00 communication timeout';
    } else {
      const pid00Decoded = decodeMode09SupportedPidsBitmask(mode09Pid00Res.rawHex);
      const pid00Quality =
        mode09Pid00Res.status === 'malformed' ? 'malformed' : pid00Decoded.quality;

      rawExchanges.push({
        id: makeExchangeId(),
        timestamp: mode09Pid00Res.receivedAt,
        mode: '09',
        pidOrSubfunction: '00',
        requestHex: mode09Pid00Res.requestHex,
        responseHex:
          mode09Pid00Res.rawHex || mode09Pid00Res.status.toUpperCase(),
        quality: pid00Quality,
        durationMs: mode09Pid00Res.durationMs,
        note: pid00Decoded.errorReason ?? mode09Pid00Res.errorMessage,
      });

      if (mode09Pid00Res.rawHex) {
        mode09RawResponses.push(mode09Pid00Res.rawHex);
      }
      mode09RawDetails.push({
        pid: '00',
        requestHex: mode09Pid00Res.requestHex,
        responseHex:
          mode09Pid00Res.rawHex || mode09Pid00Res.status.toUpperCase(),
        quality: pid00Quality,
        source: mode09Pid00Res.rawHex ? 'ecu_response' : 'no_response',
      });

      if (pid00Decoded.rawHex === '7F 09 11') {
        shouldRequestPid04 = false;
        calibrationId = null;
        calibrationIdStatus = 'unavailable';
        calibrationIdNote =
          'Calibration ID unavailable (ECU reported Mode 09 unsupported)';
      } else if (pid00Decoded.ok && !pid00Decoded.supportedPids.includes('04')) {
        shouldRequestPid04 = false;
        calibrationId = null;
        calibrationIdStatus = 'unsupported';
        calibrationIdNote =
          'Calibration ID unavailable (Mode 09 PID 04 not advertised in Mode 09 PID 00 bitmask)';
      }
    }

    if (shouldRequestPid04) {
      const calRes = await adapter.sendRequest({
        mode: '09',
        pid: '04',
        rawCommand: '09 04',
        timeoutMs: 1500,
      });

      if (calRes.status === 'timeout') {
        hasErrors = true;
        rawExchanges.push({
          id: makeExchangeId(),
          timestamp: calRes.receivedAt,
          mode: '09',
          pidOrSubfunction: '04',
          requestHex: calRes.requestHex,
          responseHex: 'TIMEOUT',
          quality: 'timeout',
          durationMs: calRes.durationMs,
          note: calRes.errorMessage,
        });
        mode09RawDetails.push({
          pid: '04',
          requestHex: calRes.requestHex,
          responseHex: 'TIMEOUT',
          quality: 'timeout',
          source: 'no_response',
        });
        calibrationId = null;
        calibrationIdStatus = 'error';
        calibrationIdNote =
          calRes.errorMessage ?? 'Mode 09 PID 04 communication timeout';
      } else {
        const decodedCal = decodeMode09CalibrationIdResponse(calRes.rawHex);
        const calQuality =
          calRes.status === 'malformed' ? 'malformed' : decodedCal.quality;

        if (
          calRes.status === 'malformed' ||
          decodedCal.quality === 'malformed' ||
          decodedCal.quality === 'ecu_error'
        ) {
          hasErrors = true;
        }

        rawExchanges.push({
          id: makeExchangeId(),
          timestamp: calRes.receivedAt,
          mode: '09',
          pidOrSubfunction: '04',
          requestHex: calRes.requestHex,
          responseHex: calRes.rawHex || calRes.status.toUpperCase(),
          quality: calQuality,
          durationMs: calRes.durationMs,
          note: decodedCal.errorReason ?? calRes.errorMessage,
        });

        if (calRes.rawHex) {
          mode09RawResponses.push(calRes.rawHex);
        }
        mode09RawDetails.push({
          pid: '04',
          requestHex: calRes.requestHex,
          responseHex: calRes.rawHex || calRes.status.toUpperCase(),
          quality: calQuality,
          source: calRes.rawHex ? 'ecu_response' : 'no_response',
        });

        calibrationId = decodedCal.calibrationId;
        calibrationIdStatus = decodedCal.calibrationIdStatus;
        calibrationIdNote =
          decodedCal.errorReason ??
          (decodedCal.calibrationId === null
            ? 'Calibration ID unavailable from Mode 09 PID 04 response'
            : undefined);
      }
    }
  }

  vehicleInfo = {
    standardVin,
    ecuReportedIdentifier,
    identifierStatus,
    identifierValidationError,
    calibrationId,
    calibrationIdStatus,
    calibrationIdNote,
    ecuName: vehicle.capabilities.ecuName,
    rawResponses: mode09RawResponses,
    rawResponseDetails: mode09RawDetails,
  };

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
  const dtcProtocol = resolveDtcProtocolFormat(adapterInfo.protocol);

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
      `${vehicle.capabilities.ecuAddress} (${vehicle.capabilities.ecuName})`,
      dtcProtocol.format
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
      quality: parsed.quality,
      durationMs: res.durationMs,
      note: parsed.errorReason ?? dtcProtocol.reason ?? res.errorMessage,
    });
  }

  onProgress?.('Retrieving Mode 02 Freeze-Frame snapshots...', 90);
  const freezeFrames: FreezeFrameSnapshot[] = [];
  if (dtcs.length > 0 && vehicle.capabilities.supportedServices.includes('02')) {
    const triggerRes = await adapter.sendRequest({
      mode: '02',
      pid: '02',
      frameNumber: 0,
      rawCommand: '02 02 00',
      timeoutMs: 1500,
    });

    let triggerCode: string | null = null;
    if (triggerRes.status === 'timeout') {
      hasErrors = true;
      rawExchanges.push({
        id: makeExchangeId(),
        timestamp: triggerRes.receivedAt,
        mode: '02',
        pidOrSubfunction: '02',
        requestHex: triggerRes.requestHex,
        responseHex: 'TIMEOUT',
        quality: 'timeout',
        durationMs: triggerRes.durationMs,
        note: triggerRes.errorMessage,
      });
    } else {
      const decodedTrigger = decodeMode02TriggerDtc(triggerRes.rawHex);
      const triggerQuality =
        triggerRes.status === 'malformed' ? 'malformed' : decodedTrigger.quality;

      if (
        triggerQuality === 'malformed' ||
        triggerQuality === 'ecu_error'
      ) {
        hasErrors = true;
      }

      triggerCode = decodedTrigger.triggerDtc;
      rawExchanges.push({
        id: makeExchangeId(),
        timestamp: triggerRes.receivedAt,
        mode: '02',
        pidOrSubfunction: '02',
        requestHex: triggerRes.requestHex,
        responseHex: triggerRes.rawHex || triggerRes.status.toUpperCase(),
        quality: triggerQuality,
        durationMs: triggerRes.durationMs,
        note: decodedTrigger.errorReason ?? triggerRes.errorMessage,
      });
    }

    const ffEntries: { pid: PidCode; rawHex: string }[] = [];
    for (const pid of PRIMARY_SENSOR_PIDS) {
      const ffRes = await adapter.sendRequest({
        mode: '02',
        pid,
        frameNumber: 0,
        rawCommand: `02 ${pid} 00`,
        timeoutMs: 1500,
      });

      const decodedFf = decodePidResponse(pid, ffRes.rawHex, {
        mode: '02',
        timestamp: ffRes.receivedAt,
        isTimeout: ffRes.status === 'timeout',
        supportStatus: vehicle.capabilities.supportedPids.includes(pid)
          ? 'supported'
          : 'unsupported',
      });

      if (
        decodedFf.quality === 'timeout' ||
        decodedFf.quality === 'malformed' ||
        decodedFf.quality === 'ecu_error'
      ) {
        hasErrors = true;
      }

      rawExchanges.push({
        id: makeExchangeId(),
        timestamp: ffRes.receivedAt,
        mode: '02',
        pidOrSubfunction: pid,
        requestHex: ffRes.requestHex,
        responseHex: ffRes.rawHex || ffRes.status.toUpperCase(),
        quality: decodedFf.quality,
        durationMs: ffRes.durationMs,
        note: decodedFf.errorReason ?? ffRes.errorMessage,
      });

      if (
        ffRes.status === 'ok' &&
        parseRawHexFrame(ffRes.rawHex).ok &&
        decodedFf.quality === 'valid'
      ) {
        ffEntries.push({ pid, rawHex: ffRes.rawHex });
      }
    }

    if (ffEntries.length > 0) {
      const snapshot = parseFreezeFrameEntries(
        ffEntries,
        0,
        triggerCode,
        new Date().toISOString()
      );
      freezeFrames.push(snapshot);
      if (triggerCode !== null) {
        for (const dtc of dtcs) {
          if (dtc.code === triggerCode) {
            dtc.freezeFrame = snapshot;
          }
        }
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
