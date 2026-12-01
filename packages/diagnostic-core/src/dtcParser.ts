import type { DtcRecord, DtcStatus } from './types';

export interface DtcCatalogEntry {
  code: string;
  description: string;
  systemCategory: string;
  unconfirmedPossibleCauses: string[];
}

export const DTC_DISCLAIMER =
  'A DTC indicates a monitored circuit or system condition only. It does not confirm a defective component; verify through physical inspection and testing.';

export const DTC_CATALOG: Record<string, DtcCatalogEntry> = {
  P0301: {
    code: 'P0301',
    description: 'Cylinder 1 misfire detected',
    systemCategory: 'Ignition / Powertrain',
    unconfirmedPossibleCauses: [
      'Worn or fouled spark plug on cylinder 1 (unconfirmed)',
      'Degraded ignition coil or secondary wiring on cylinder 1 (unconfirmed)',
      'Fuel injector delivery imbalance or vacuum leak near cylinder 1 (unconfirmed)',
      'Low cylinder 1 compression or valve clearance drift (unconfirmed)',
    ],
  },
  P0171: {
    code: 'P0171',
    description: 'System too lean, Bank 1',
    systemCategory: 'Fuel & Air Metering',
    unconfirmedPossibleCauses: [
      'Unmetered air leak downstream of MAF sensor or intake boot crack (unconfirmed)',
      'Contaminated or drifting Mass Air Flow (MAF) sensor (unconfirmed)',
      'Low fuel rail pressure or restricted fuel injector flow (unconfirmed)',
      'Exhaust leak upstream of Bank 1 Sensor 1 oxygen/A-F sensor (unconfirmed)',
    ],
  },
  P0420: {
    code: 'P0420',
    description: 'Catalyst system efficiency below threshold, Bank 1',
    systemCategory: 'Emissions / Exhaust Aftertreatment',
    unconfirmedPossibleCauses: [
      'Aged or thermally degraded Bank 1 three-way catalytic converter (unconfirmed)',
      'Exhaust leak between upstream A/F sensor and downstream O2 sensor (unconfirmed)',
      'Slow-responding downstream oxygen sensor (Bank 1 Sensor 2) (unconfirmed)',
      'Prior misfire or rich running condition contaminating catalyst substrate (unconfirmed)',
    ],
  },
  P0128: {
    code: 'P0128',
    description: 'Coolant thermostat temperature below regulating temperature',
    systemCategory: 'Cooling & Thermal Management',
    unconfirmedPossibleCauses: [
      'Engine thermostat stuck partially open, slowing warm-up (unconfirmed)',
      'Engine Coolant Temperature (ECT) sensor reading out of calibration (unconfirmed)',
      'Low coolant level or trapped air pocket around ECT housing (unconfirmed)',
      'Cooling fan running continuously due to relay or control fault (unconfirmed)',
    ],
  },
  P0101: {
    code: 'P0101',
    description: 'Mass or volume air flow "A" circuit range/performance',
    systemCategory: 'Fuel & Air Metering',
    unconfirmedPossibleCauses: [
      'Contaminated MAF sensing element (unconfirmed)',
      'Restricted air filter element or intake duct leak (unconfirmed)',
      'MAF harness connector corrosion or intermittent ground (unconfirmed)',
    ],
  },
};

const SYSTEM_PREFIXES = ['P', 'C', 'B', 'U'] as const;

export function decodeDtcPair(highByte: number, lowByte: number): string | null {
  if (highByte === 0 && lowByte === 0) {
    return null;
  }
  const systemIndex = (highByte & 0xc0) >> 6;
  const secondDigit = (highByte & 0x30) >> 4;
  const thirdDigit = highByte & 0x0f;
  const fourthDigit = (lowByte & 0xf0) >> 4;
  const fifthDigit = lowByte & 0x0f;

  const prefix = SYSTEM_PREFIXES[systemIndex];
  return (
    prefix +
    secondDigit.toString(16).toUpperCase() +
    thirdDigit.toString(16).toUpperCase() +
    fourthDigit.toString(16).toUpperCase() +
    fifthDigit.toString(16).toUpperCase()
  );
}

export function encodeDtcToBytes(code: string): [number, number] {
  const normalized = code.trim().toUpperCase();
  if (!/^[PCBU][0-3][0-9A-F]{3}$/.test(normalized)) {
    throw new Error(`Invalid DTC code format: ${code}`);
  }
  const systemIndex = SYSTEM_PREFIXES.indexOf(normalized[0] as 'P' | 'C' | 'B' | 'U');
  const d2 = parseInt(normalized[1], 16);
  const d3 = parseInt(normalized[2], 16);
  const d4 = parseInt(normalized[3], 16);
  const d5 = parseInt(normalized[4], 16);

  const highByte = ((systemIndex & 0x03) << 6) | ((d2 & 0x03) << 4) | (d3 & 0x0f);
  const lowByte = ((d4 & 0x0f) << 4) | (d5 & 0x0f);
  return [highByte, lowByte];
}

export type DtcProtocolFormat =
  | 'iso15765_count'
  | 'j1850_unprefixed'
  | 'unsupported'
  | 'unknown';

export interface DtcProtocolResolution {
  format: DtcProtocolFormat;
  supported: boolean;
  protocol: string;
  reason?: string;
}

export function resolveDtcProtocolFormat(
  protocol: string | null | undefined
): DtcProtocolResolution {
  const normalized = (protocol ?? '').trim();
  if (!normalized || /\bunknown\b/i.test(normalized)) {
    return {
      format: 'unknown',
      supported: false,
      protocol: normalized || 'Unknown',
      reason:
        'Unknown negotiated protocol: cannot determine Mode 03/07/0A DTC response framing format',
    };
  }

  if (/iso\s*15765/i.test(normalized) || /\bcan\b/i.test(normalized)) {
    return {
      format: 'iso15765_count',
      supported: true,
      protocol: normalized,
    };
  }

  if (/j1850|iso\s*9141|iso\s*14230|kwp/i.test(normalized)) {
    return {
      format: 'j1850_unprefixed',
      supported: true,
      protocol: normalized,
    };
  }

  return {
    format: 'unsupported',
    supported: false,
    protocol: normalized,
    reason: `Unsupported negotiated protocol "${normalized}" for Mode 03/07/0A DTC decoding`,
  };
}

export interface DtcParseResult {
  dtcs: DtcRecord[];
  quality: 'valid' | 'malformed' | 'ecu_error' | 'no_data' | 'unsupported';
  rawHex: string;
  rawBytes: number[];
  declaredCount: number | null;
  errorReason?: string;
}

export function parseDtcResponse(
  mode: '03' | '07' | '0A',
  rawHex: string,
  sourceEcu = '7E8 (Engine Control Module)',
  format: DtcProtocolFormat = 'iso15765_count'
): DtcParseResult {
  const cleaned = rawHex.trim().replace(/\s+/g, ' ').toUpperCase();

  if (format === 'unsupported' || format === 'unknown') {
    const tokens = cleaned ? cleaned.split(' ') : [];
    const bytes = tokens.every((t) => /^[0-9A-F]{2}$/.test(t))
      ? tokens.map((t) => parseInt(t, 16))
      : [];
    return {
      dtcs: [],
      quality: 'unsupported',
      rawHex: cleaned,
      rawBytes: bytes,
      declaredCount: null,
      errorReason:
        format === 'unknown'
          ? 'Unknown protocol format: Mode 03/07/0A DTC parsing skipped rather than assuming ISO 15765-4 CAN'
          : 'Unsupported protocol format: Mode 03/07/0A DTC parsing is not supported for this protocol',
    };
  }

  if (!cleaned) {
    return {
      dtcs: [],
      quality: 'malformed',
      rawHex: '',
      rawBytes: [],
      declaredCount: null,
      errorReason: 'Empty DTC response payload',
    };
  }

  if (cleaned === 'NO DATA') {
    return {
      dtcs: [],
      quality: 'no_data',
      rawHex: cleaned,
      rawBytes: [],
      declaredCount: null,
      errorReason: 'ECU returned NO DATA',
    };
  }

  const tokens = cleaned.split(' ');
  if (tokens.some((t) => !/^[0-9A-F]{2}$/.test(t))) {
    return {
      dtcs: [],
      quality: 'malformed',
      rawHex: cleaned,
      rawBytes: [],
      declaredCount: null,
      errorReason: `Malformed hex bytes in DTC response: "${cleaned}"`,
    };
  }

  const bytes = tokens.map((t) => parseInt(t, 16));
  if (bytes[0] === 0x7f) {
    const nrc =
      bytes[2] !== undefined
        ? bytes[2].toString(16).toUpperCase().padStart(2, '0')
        : 'XX';
    return {
      dtcs: [],
      quality: 'ecu_error',
      rawHex: cleaned,
      rawBytes: bytes,
      declaredCount: null,
      errorReason: `ECU negative response (7F ${tokens[1] ?? mode} ${nrc})`,
    };
  }

  const expectedHeader = parseInt(mode, 16) + 0x40;
  if (bytes[0] !== expectedHeader) {
    return {
      dtcs: [],
      quality: 'malformed',
      rawHex: cleaned,
      rawBytes: bytes,
      declaredCount: null,
      errorReason: `Unexpected DTC response header 0x${tokens[0]} for Mode ${mode} (expected 0x${expectedHeader
        .toString(16)
        .toUpperCase()
        .padStart(2, '0')})`,
    };
  }

  const statusMap: Record<'03' | '07' | '0A', DtcStatus> = {
    '03': 'stored',
    '07': 'pending',
    '0A': 'permanent',
  };
  const status = statusMap[mode];

  let declaredCount: number | null = null;
  let dtcBytes: number[];

  if (format === 'iso15765_count') {
    if (bytes.length < 2) {
      return {
        dtcs: [],
        quality: 'malformed',
        rawHex: cleaned,
        rawBytes: bytes,
        declaredCount: null,
        errorReason: `Truncated Mode ${mode} DTC response: missing DTC count byte`,
      };
    }

    declaredCount = bytes[1];
    dtcBytes = bytes.slice(2);

    if (dtcBytes.length % 2 !== 0) {
      return {
        dtcs: [],
        quality: 'malformed',
        rawHex: cleaned,
        rawBytes: bytes,
        declaredCount,
        errorReason: `Odd-length DTC payload (${dtcBytes.length} byte(s) after count byte)`,
      };
    }

    const totalPairs = dtcBytes.length / 2;
    if (totalPairs < declaredCount) {
      return {
        dtcs: [],
        quality: 'malformed',
        rawHex: cleaned,
        rawBytes: bytes,
        declaredCount,
        errorReason: `Truncated DTC payload: ECU declared ${declaredCount} DTC(s) but provided ${totalPairs} pair(s)`,
      };
    }

    // Validate trailing bytes beyond declaredCount are strictly 0x00 zero padding
    const trailingBytes = dtcBytes.slice(declaredCount * 2);
    if (trailingBytes.some((b) => b !== 0)) {
      return {
        dtcs: [],
        quality: 'malformed',
        rawHex: cleaned,
        rawBytes: bytes,
        declaredCount,
        errorReason: `Ambiguous DTC payload: non-zero bytes present beyond declared count (${declaredCount})`,
      };
    }

    // Validate none of the declared DTC pairs are 00 00
    for (let i = 0; i < declaredCount; i++) {
      const high = dtcBytes[i * 2];
      const low = dtcBytes[i * 2 + 1];
      if (high === 0 && low === 0) {
        return {
          dtcs: [],
          quality: 'malformed',
          rawHex: cleaned,
          rawBytes: bytes,
          declaredCount,
          errorReason: `Malformed DTC payload: null 00 00 entry inside declared count (${declaredCount})`,
        };
      }
    }

    dtcBytes = dtcBytes.slice(0, declaredCount * 2);
  } else {
    // Legacy J1850 / ISO 9141 fixed-pair format (no count byte)
    dtcBytes = bytes.slice(1);
    if (dtcBytes.length === 0 || dtcBytes.length % 2 !== 0) {
      return {
        dtcs: [],
        quality: 'malformed',
        rawHex: cleaned,
        rawBytes: bytes,
        declaredCount: null,
        errorReason: `Invalid legacy Mode ${mode} DTC payload length (${dtcBytes.length} bytes)`,
      };
    }
  }

  const dtcs: DtcRecord[] = [];
  for (let i = 0; i < dtcBytes.length; i += 2) {
    const high = dtcBytes[i];
    const low = dtcBytes[i + 1];
    const code = decodeDtcPair(high, low);
    if (!code) continue;

    const catalogEntry = DTC_CATALOG[code];
    const pairHex = `${high.toString(16).toUpperCase().padStart(2, '0')} ${low
      .toString(16)
      .toUpperCase()
      .padStart(2, '0')}`;

    dtcs.push({
      code,
      description:
        catalogEntry?.description ?? `Manufacturer or generic powertrain fault (${code})`,
      status,
      sourceEcu,
      rawHex: pairHex,
      systemCategory: catalogEntry?.systemCategory ?? 'Powertrain / Generic OBD-II',
      unconfirmedPossibleCauses: catalogEntry?.unconfirmedPossibleCauses ?? [
        'Consult factory workshop manual for fault code diagnostic tree (unconfirmed)',
      ],
      disclaimer: DTC_DISCLAIMER,
    });
  }

  return {
    dtcs,
    quality: 'valid',
    rawHex: cleaned,
    rawBytes: bytes,
    declaredCount,
  };
}
