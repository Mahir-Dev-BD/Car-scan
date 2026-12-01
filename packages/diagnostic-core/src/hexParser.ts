import { decodePid01DataBytes, PID_DEFINITIONS } from './pids';
import type {
  CalibrationIdStatus,
  DataQuality,
  DecodedPidReading,
  Mode09IdentifierStatus,
  Mode09Pid00Status,
  ObdServiceMode,
  PidCode,
  PidSupportStatus,
} from './types';

export interface ParsedHexFrame {
  ok: boolean;
  bytes: number[];
  normalizedHex: string;
  quality: DataQuality;
  errorReason?: string;
}

export interface Mode09VinDecodeResult {
  quality: DataQuality;
  responseValid: boolean;
  standardVin: string | null;
  ecuReportedIdentifier: string | null;
  identifierStatus: Mode09IdentifierStatus;
  classificationNote?: string;
  recordCount: number | null;
  rawHex: string;
  rawBytes: number[];
  errorReason?: string;
}

export interface Mode09SupportedPidsResult {
  ok: boolean;
  status: Mode09Pid00Status;
  quality: DataQuality;
  supportedPids: string[];
  rawHex: string;
  rawBytes: number[];
  errorReason?: string;
}

export interface Mode09CalibrationIdDecodeResult {
  quality: DataQuality;
  responseValid: boolean;
  calibrationId: string | null;
  calibrationIds: string[];
  calibrationIdStatus: CalibrationIdStatus;
  recordCount: number | null;
  rawHex: string;
  rawBytes: number[];
  errorReason?: string;
}

const KNOWN_ERROR_STRINGS = new Set([
  'NO DATA',
  'ERROR',
  'CAN ERROR',
  'BUS INIT: ...ERROR',
  'UNABLE TO CONNECT',
  'STOPPED',
  '?',
]);

const ISO_3779_VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;
const NON_STANDARD_IDENTIFIER_REGEX = /^[A-Za-z0-9._/-]+$/;

export function isValidIso3779Vin(candidate: string): boolean {
  return ISO_3779_VIN_REGEX.test(candidate);
}

export function parseRawHexFrame(rawHex: string): ParsedHexFrame {
  const normalized = rawHex.trim().replace(/\s+/g, ' ').toUpperCase();
  if (!normalized) {
    return {
      ok: false,
      bytes: [],
      normalizedHex: '',
      quality: 'malformed',
      errorReason: 'Empty diagnostic response',
    };
  }

  if (normalized === 'NO DATA') {
    return {
      ok: false,
      bytes: [],
      normalizedHex: normalized,
      quality: 'no_data',
      errorReason: 'ECU returned NO DATA',
    };
  }

  if (KNOWN_ERROR_STRINGS.has(normalized)) {
    return {
      ok: false,
      bytes: [],
      normalizedHex: normalized,
      quality: 'ecu_error',
      errorReason: `Adapter reported: ${normalized}`,
    };
  }

  const tokens = normalized.split(' ');
  if (tokens.some((token) => !/^[0-9A-F]{2}$/.test(token))) {
    return {
      ok: false,
      bytes: [],
      normalizedHex: normalized,
      quality: 'malformed',
      errorReason: `Malformed hex token in response: "${normalized}"`,
    };
  }

  const bytes = tokens.map((token) => parseInt(token, 16));

  if (bytes[0] === 0x7f) {
    if (bytes.length !== 3) {
      return {
        ok: false,
        bytes,
        normalizedHex: normalized,
        quality: 'malformed',
        errorReason: `Malformed ECU negative response "${normalized}": expected 3 bytes (7F <service> <NRC>)`,
      };
    }
    const reqService = tokens[1];
    const nrc = tokens[2];
    if (nrc === '11' || nrc === '12' || nrc === '31') {
      return {
        ok: false,
        bytes,
        normalizedHex: normalized,
        quality: 'unsupported',
        errorReason:
          nrc === '11'
            ? `ECU negative response 7F ${reqService} 11: Service not supported`
            : `ECU negative response 7F ${reqService} ${nrc}: Sub-function or PID not supported`,
      };
    }
    return {
      ok: false,
      bytes,
      normalizedHex: normalized,
      quality: 'ecu_error',
      errorReason: `ECU negative response 7F ${reqService} ${nrc}`,
    };
  }

  return {
    ok: true,
    bytes,
    normalizedHex: normalized,
    quality: 'valid',
  };
}

export function decodePidResponse(
  pid: PidCode,
  rawHex: string,
  options?: {
    mode?: '01' | '02';
    supportStatus?: PidSupportStatus;
    timestamp?: string;
    isTimeout?: boolean;
  }
): DecodedPidReading {
  const def = PID_DEFINITIONS[pid];
  const mode = options?.mode ?? '01';
  const timestamp = options?.timestamp ?? new Date().toISOString();

  if (options?.isTimeout) {
    return {
      pid,
      name: def.name,
      shortName: def.shortName,
      mode,
      rawHex: rawHex || 'TIMEOUT',
      rawBytes: [],
      value: null,
      unit: def.unit,
      timestamp,
      quality: 'timeout',
      supportStatus: options?.supportStatus ?? 'unknown',
      errorReason: 'Communication timeout waiting for ECU response',
    };
  }

  if (options?.supportStatus === 'unsupported' && !rawHex.trim()) {
    return {
      pid,
      name: def.name,
      shortName: def.shortName,
      mode,
      rawHex: '',
      rawBytes: [],
      value: null,
      unit: def.unit,
      timestamp,
      quality: 'unsupported',
      supportStatus: 'unsupported',
      errorReason: `PID ${pid} is not supported by this vehicle profile`,
    };
  }

  const parsed = parseRawHexFrame(rawHex);
  if (!parsed.ok) {
    const inferredSupport: PidSupportStatus =
      parsed.quality === 'unsupported'
        ? 'unsupported'
        : options?.supportStatus ?? 'unknown';

    return {
      pid,
      name: def.name,
      shortName: def.shortName,
      mode,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      value: null,
      unit: def.unit,
      timestamp,
      quality: parsed.quality,
      supportStatus: inferredSupport,
      errorReason: parsed.errorReason,
    };
  }

  const expectedResponseMode = mode === '01' ? 0x41 : 0x42;
  const expectedPidByte = parseInt(pid, 16);
  const expectedLength = mode === '01' ? 2 + def.expectedDataBytes : 3 + def.expectedDataBytes;

  if (parsed.bytes[0] !== expectedResponseMode || parsed.bytes[1] !== expectedPidByte) {
    return {
      pid,
      name: def.name,
      shortName: def.shortName,
      mode,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      value: null,
      unit: def.unit,
      timestamp,
      quality: 'malformed',
      supportStatus: options?.supportStatus ?? 'unknown',
      errorReason: `Unexpected header for Mode ${mode} PID ${pid}: got ${parsed.normalizedHex}`,
    };
  }

  if (parsed.bytes.length < expectedLength) {
    return {
      pid,
      name: def.name,
      shortName: def.shortName,
      mode,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      value: null,
      unit: def.unit,
      timestamp,
      quality: 'malformed',
      supportStatus: options?.supportStatus ?? 'supported',
      errorReason: `Truncated payload: expected ${def.expectedDataBytes} data byte(s), received ${Math.max(
        0,
        parsed.bytes.length - (mode === '01' ? 2 : 3)
      )}`,
    };
  }

  if (parsed.bytes.length > expectedLength) {
    return {
      pid,
      name: def.name,
      shortName: def.shortName,
      mode,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      value: null,
      unit: def.unit,
      timestamp,
      quality: 'malformed',
      supportStatus: options?.supportStatus ?? 'supported',
      errorReason: `Unexpected payload length: expected ${def.expectedDataBytes} data byte(s), received ${
        parsed.bytes.length - (mode === '01' ? 2 : 3)
      }`,
    };
  }

  const dataOffset = mode === '01' ? 2 : 3;
  const dataBytes = parsed.bytes.slice(dataOffset, dataOffset + def.expectedDataBytes);

  if (pid === '01') {
    const pid01 = decodePid01DataBytes(dataBytes);
    if (!pid01.ok || !pid01.decoded) {
      return {
        pid,
        name: def.name,
        shortName: def.shortName,
        mode,
        rawHex: parsed.normalizedHex,
        rawBytes: parsed.bytes,
        value: null,
        unit: def.unit,
        timestamp,
        quality: 'malformed',
        supportStatus: options?.supportStatus ?? 'supported',
        errorReason: pid01.errorReason ?? 'Malformed PID 01 monitor-status response',
      };
    }

    return {
      pid,
      name: def.name,
      shortName: def.shortName,
      mode,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      value: pid01.decoded.dtcCount,
      unit: def.unit,
      timestamp,
      quality: 'valid',
      supportStatus: 'supported',
      monitorStatus: pid01.decoded,
    };
  }

  const decodedValue = def.decode(dataBytes);

  return {
    pid,
    name: def.name,
    shortName: def.shortName,
    mode,
    rawHex: parsed.normalizedHex,
    rawBytes: parsed.bytes,
    value: decodedValue,
    unit: def.unit,
    timestamp,
    quality: 'valid',
    supportStatus: 'supported',
  };
}

function decodeBitmaskBytes(data: number[]): string[] {
  const supported: string[] = [];
  for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
    for (let bit = 7; bit >= 0; bit--) {
      if ((data[byteIndex] & (1 << bit)) !== 0) {
        const pidNum = byteIndex * 8 + (7 - bit) + 1;
        supported.push(pidNum.toString(16).toUpperCase().padStart(2, '0'));
      }
    }
  }
  return supported;
}

export function decodeSupportedPidsBitmask(rawHex: string): string[] {
  const parsed = parseRawHexFrame(rawHex);
  if (!parsed.ok || parsed.bytes.length !== 6 || parsed.bytes[0] !== 0x41 || parsed.bytes[1] !== 0x00) {
    return [];
  }
  return decodeBitmaskBytes(parsed.bytes.slice(2, 6));
}

interface Mode09NegativeClassification {
  kind: Exclude<Mode09Pid00Status, 'valid'>;
  quality: DataQuality;
  errorReason: string;
}

function classifyMode09NegativeFrame(
  parsed: ParsedHexFrame,
  pidLabel: string
): Mode09NegativeClassification {
  if (parsed.quality === 'malformed') {
    return {
      kind: 'malformed',
      quality: 'malformed',
      errorReason: parsed.errorReason ?? `Malformed Mode 09 PID ${pidLabel} response`,
    };
  }

  if (parsed.quality === 'no_data') {
    return {
      kind: 'unavailable',
      quality: 'no_data',
      errorReason: parsed.errorReason ?? `Mode 09 PID ${pidLabel} returned NO DATA (unavailable)`,
    };
  }

  if (parsed.bytes[0] === 0x7f) {
    if (parsed.bytes.length !== 3 || parsed.bytes[1] !== 0x09) {
      return {
        kind: 'malformed',
        quality: 'malformed',
        errorReason: `Malformed or mismatched Mode 09 PID ${pidLabel} negative response: ${parsed.normalizedHex}`,
      };
    }

    const nrc = parsed.bytes[2];
    if (nrc === 0x11) {
      return {
        kind: 'unsupported_service',
        quality: 'unsupported',
        errorReason: `ECU negative response ${parsed.normalizedHex}: Mode 09 service not supported`,
      };
    }
    if (nrc === 0x12 || nrc === 0x31) {
      return {
        kind: 'unsupported_pid',
        quality: 'unsupported',
        errorReason: `ECU negative response ${parsed.normalizedHex}: Mode 09 PID ${pidLabel} not supported`,
      };
    }
    if (nrc === 0x21 || nrc === 0x22 || nrc === 0x78) {
      return {
        kind: 'unavailable',
        quality: 'ecu_error',
        errorReason: `ECU negative response ${parsed.normalizedHex}: Mode 09 PID ${pidLabel} temporarily unavailable`,
      };
    }

    return {
      kind: 'ecu_error',
      quality: 'ecu_error',
      errorReason: `ECU negative response ${parsed.normalizedHex} for Mode 09 PID ${pidLabel}`,
    };
  }

  return {
    kind: 'ecu_error',
    quality: parsed.quality,
    errorReason: parsed.errorReason ?? `Mode 09 PID ${pidLabel} ECU error`,
  };
}

export function decodeMode09SupportedPidsBitmask(rawHex: string): Mode09SupportedPidsResult {
  const parsed = parseRawHexFrame(rawHex);
  if (!parsed.ok) {
    const neg = classifyMode09NegativeFrame(parsed, '00');
    return {
      ok: false,
      status: neg.kind,
      quality: neg.quality,
      supportedPids: [],
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: neg.errorReason,
    };
  }

  if (parsed.bytes[0] !== 0x49 || parsed.bytes[1] !== 0x00) {
    return {
      ok: false,
      status: 'malformed',
      quality: 'malformed',
      supportedPids: [],
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: `Unexpected Mode 09 PID 00 response header: ${parsed.normalizedHex}`,
    };
  }

  let dataBytes: number[];
  if (parsed.bytes.length === 7 && parsed.bytes[2] === 0x01) {
    dataBytes = parsed.bytes.slice(3, 7);
  } else if (parsed.bytes.length === 6) {
    dataBytes = parsed.bytes.slice(2, 6);
  } else {
    return {
      ok: false,
      status: 'malformed',
      quality: 'malformed',
      supportedPids: [],
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: `Unexpected Mode 09 PID 00 payload length (${parsed.bytes.length} bytes)`,
    };
  }

  return {
    ok: true,
    status: 'valid',
    quality: 'valid',
    supportedPids: decodeBitmaskBytes(dataBytes),
    rawHex: parsed.normalizedHex,
    rawBytes: parsed.bytes,
  };
}

export function decodeMode09VinResponse(rawHex: string): Mode09VinDecodeResult {
  const parsed = parseRawHexFrame(rawHex);
  if (!parsed.ok) {
    const neg = classifyMode09NegativeFrame(parsed, '02');
    const identifierStatus: Mode09IdentifierStatus =
      neg.kind === 'unsupported_service' || neg.kind === 'unsupported_pid'
        ? 'unsupported'
        : neg.kind === 'malformed'
        ? 'invalid_vin_format'
        : 'error';
    return {
      quality: neg.quality,
      responseValid: false,
      standardVin: null,
      ecuReportedIdentifier: null,
      identifierStatus,
      recordCount: null,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: neg.errorReason,
    };
  }

  if (parsed.bytes.length < 3 || parsed.bytes[0] !== 0x49 || parsed.bytes[1] !== 0x02) {
    return {
      quality: 'malformed',
      responseValid: false,
      standardVin: null,
      ecuReportedIdentifier: null,
      identifierStatus: 'invalid_vin_format',
      recordCount: null,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: `Unexpected Mode 09 PID 02 response header: ${parsed.normalizedHex}`,
    };
  }

  const recordCount = parsed.bytes[2];
  if (recordCount !== 1) {
    return {
      quality: 'malformed',
      responseValid: false,
      standardVin: null,
      ecuReportedIdentifier: null,
      identifierStatus: 'invalid_vin_format',
      recordCount,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: `Invalid Mode 09 PID 02 record count (${recordCount}); expected 1 data item`,
    };
  }

  const payloadBytes = parsed.bytes.slice(3);
  if (payloadBytes.length === 0) {
    return {
      quality: 'malformed',
      responseValid: false,
      standardVin: null,
      ecuReportedIdentifier: null,
      identifierStatus: 'invalid_vin_format',
      recordCount,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: 'Truncated Mode 09 PID 02 payload: missing identifier bytes',
    };
  }

  // Reject non-printable ASCII or embedded control bytes
  const hasInvalidAscii = payloadBytes.some((b) => b < 0x20 || b > 0x7e);
  if (hasInvalidAscii) {
    return {
      quality: 'malformed',
      responseValid: false,
      standardVin: null,
      ecuReportedIdentifier: null,
      identifierStatus: 'invalid_vin_format',
      recordCount,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: 'Mode 09 PID 02 payload contains non-printable ASCII bytes',
    };
  }

  const rawIdentifier = payloadBytes
    .map((b) => String.fromCharCode(b))
    .join('')
    .trim();

  if (!rawIdentifier) {
    return {
      quality: 'malformed',
      responseValid: false,
      standardVin: null,
      ecuReportedIdentifier: null,
      identifierStatus: 'invalid_vin_format',
      recordCount,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: 'Mode 09 PID 02 payload decoded to empty identifier',
    };
  }

  if (payloadBytes.length !== 17 || rawIdentifier.length !== 17) {
    if (!NON_STANDARD_IDENTIFIER_REGEX.test(rawIdentifier)) {
      return {
        quality: 'malformed',
        responseValid: false,
        standardVin: null,
        ecuReportedIdentifier: rawIdentifier,
        identifierStatus: 'invalid_vin_format',
        recordCount,
        rawHex: parsed.normalizedHex,
        rawBytes: parsed.bytes,
        errorReason: `ECU identifier "${rawIdentifier}" contains unexpected non-identifier symbols`,
      };
    }

    return {
      quality: 'valid',
      responseValid: true,
      standardVin: null,
      ecuReportedIdentifier: rawIdentifier,
      identifierStatus: 'non_standard_identifier',
      classificationNote: `Valid ECU response containing non-standard identifier "${rawIdentifier}" (length ${rawIdentifier.length}; not a 17-character ISO 3779 VIN)`,
      recordCount,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
    };
  }

  if (!isValidIso3779Vin(rawIdentifier)) {
    return {
      quality: 'malformed',
      responseValid: false,
      standardVin: null,
      ecuReportedIdentifier: rawIdentifier,
      identifierStatus: 'invalid_vin_format',
      recordCount,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: `ECU identifier "${rawIdentifier}" is not a valid ISO 3779 VIN (disallowed characters such as I, O, Q, or symbols)`,
    };
  }

  return {
    quality: 'valid',
    responseValid: true,
    standardVin: rawIdentifier,
    ecuReportedIdentifier: rawIdentifier,
    identifierStatus: 'valid_standard_vin',
    recordCount,
    rawHex: parsed.normalizedHex,
    rawBytes: parsed.bytes,
  };
}

const MODE09_CALID_RECORD_BYTES = 16;

export function decodeMode09CalibrationIdResponse(
  rawHex: string
): Mode09CalibrationIdDecodeResult {
  const parsed = parseRawHexFrame(rawHex);
  if (!parsed.ok) {
    const neg = classifyMode09NegativeFrame(parsed, '04');
    const status: CalibrationIdStatus =
      neg.kind === 'unsupported_service' || neg.kind === 'unsupported_pid'
        ? 'unsupported'
        : neg.kind === 'unavailable'
        ? 'unavailable'
        : neg.kind === 'malformed'
        ? 'malformed'
        : 'error';
    return {
      quality: neg.quality,
      responseValid: false,
      calibrationId: null,
      calibrationIds: [],
      calibrationIdStatus: status,
      recordCount: null,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: neg.errorReason,
    };
  }

  if (parsed.bytes.length < 3 || parsed.bytes[0] !== 0x49 || parsed.bytes[1] !== 0x04) {
    return {
      quality: 'malformed',
      responseValid: false,
      calibrationId: null,
      calibrationIds: [],
      calibrationIdStatus: 'malformed',
      recordCount: null,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: `Unexpected Mode 09 PID 04 response header: ${parsed.normalizedHex}`,
    };
  }

  const recordCount = parsed.bytes[2];
  if (recordCount < 1) {
    return {
      quality: 'malformed',
      responseValid: false,
      calibrationId: null,
      calibrationIds: [],
      calibrationIdStatus: 'malformed',
      recordCount,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: `Invalid Mode 09 PID 04 record count (${recordCount}); expected at least 1 calibration ID item`,
    };
  }

  const payloadBytes = parsed.bytes.slice(3);
  const expectedPayloadLength = recordCount * MODE09_CALID_RECORD_BYTES;

  if (payloadBytes.length < expectedPayloadLength) {
    return {
      quality: 'malformed',
      responseValid: false,
      calibrationId: null,
      calibrationIds: [],
      calibrationIdStatus: 'malformed',
      recordCount,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: `Truncated Mode 09 PID 04 payload: expected ${expectedPayloadLength} byte(s) for ${recordCount} 16-byte CALID record(s), received ${payloadBytes.length}`,
    };
  }

  if (payloadBytes.length > expectedPayloadLength) {
    return {
      quality: 'malformed',
      responseValid: false,
      calibrationId: null,
      calibrationIds: [],
      calibrationIdStatus: 'malformed',
      recordCount,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      errorReason: `Unexpected Mode 09 PID 04 payload length: expected ${expectedPayloadLength} byte(s) for ${recordCount} 16-byte CALID record(s), received ${payloadBytes.length}`,
    };
  }

  const calibrationIds: string[] = [];
  for (let i = 0; i < recordCount; i++) {
    const start = i * MODE09_CALID_RECORD_BYTES;
    const recordBytes = payloadBytes.slice(start, start + MODE09_CALID_RECORD_BYTES);

    // SAE J1979 Mode 09 PID 04 specifies right-padding with 0x00 inside each 16-byte field
    let endIdx = recordBytes.length;
    while (endIdx > 0 && recordBytes[endIdx - 1] === 0x00) {
      endIdx -= 1;
    }

    const activeBytes = recordBytes.slice(0, endIdx);
    if (activeBytes.length === 0) {
      return {
        quality: 'malformed',
        responseValid: false,
        calibrationId: null,
        calibrationIds: [],
        calibrationIdStatus: 'malformed',
        recordCount,
        rawHex: parsed.normalizedHex,
        rawBytes: parsed.bytes,
        errorReason: `Mode 09 PID 04 CALID record #${i + 1} is empty (all 0x00 padding)`,
      };
    }

    if (activeBytes.some((b) => b < 0x20 || b > 0x7e)) {
      return {
        quality: 'malformed',
        responseValid: false,
        calibrationId: null,
        calibrationIds: [],
        calibrationIdStatus: 'malformed',
        recordCount,
        rawHex: parsed.normalizedHex,
        rawBytes: parsed.bytes,
        errorReason: `Mode 09 PID 04 CALID record #${i + 1} contains non-printable or embedded NUL bytes`,
      };
    }

    const calId = activeBytes
      .map((b) => String.fromCharCode(b))
      .join('')
      .trim();

    if (!calId) {
      return {
        quality: 'malformed',
        responseValid: false,
        calibrationId: null,
        calibrationIds: [],
        calibrationIdStatus: 'malformed',
        recordCount,
        rawHex: parsed.normalizedHex,
        rawBytes: parsed.bytes,
        errorReason: `Mode 09 PID 04 CALID record #${i + 1} decoded to an empty calibration ID`,
      };
    }

    calibrationIds.push(calId);
  }

  return {
    quality: 'valid',
    responseValid: true,
    calibrationId: calibrationIds.join(', '),
    calibrationIds,
    calibrationIdStatus: 'valid',
    recordCount,
    rawHex: parsed.normalizedHex,
    rawBytes: parsed.bytes,
  };
}

export function validateServiceSupport(
  supportedServices: ObdServiceMode[],
  mode: ObdServiceMode
): boolean {
  return supportedServices.includes(mode);
}
