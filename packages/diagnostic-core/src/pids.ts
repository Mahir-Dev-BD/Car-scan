import type {
  MonitorReadinessItem,
  MonitorStatusDecoded,
  PidCode,
  PidDefinition,
} from './types';

const CONTINUOUS_MONITORS: Array<{
  id: string;
  name: string;
  supportedMask: number;
  incompleteMask: number;
}> = [
  { id: 'misfire', name: 'Misfire Monitor', supportedMask: 0x01, incompleteMask: 0x10 },
  { id: 'fuel_system', name: 'Fuel System Monitor', supportedMask: 0x02, incompleteMask: 0x20 },
  {
    id: 'components',
    name: 'Comprehensive Components',
    supportedMask: 0x04,
    incompleteMask: 0x40,
  },
];

const SPARK_NON_CONTINUOUS_MONITORS: Array<{ id: string; name: string; mask: number }> = [
  { id: 'catalyst', name: 'Catalyst', mask: 0x01 },
  { id: 'heated_catalyst', name: 'Heated Catalyst', mask: 0x02 },
  { id: 'evap_system', name: 'Evaporative System', mask: 0x04 },
  { id: 'secondary_air', name: 'Secondary Air System', mask: 0x08 },
  { id: 'ac_refrigerant', name: 'A/C Refrigerant / GPF', mask: 0x10 },
  { id: 'oxygen_sensor', name: 'Oxygen / A-F Sensor', mask: 0x20 },
  { id: 'oxygen_sensor_heater', name: 'Oxygen Sensor Heater', mask: 0x40 },
  { id: 'egr_vvt', name: 'EGR / VVT System', mask: 0x80 },
];

const COMPRESSION_NON_CONTINUOUS_MONITORS: Array<{ id: string; name: string; mask: number }> =
  [
    { id: 'nmhc_catalyst', name: 'NMHC Catalyst', mask: 0x01 },
    { id: 'nox_scr', name: 'NOx / SCR Aftertreatment', mask: 0x02 },
    { id: 'boost_pressure', name: 'Boost Pressure', mask: 0x08 },
    { id: 'exhaust_gas_sensor', name: 'Exhaust Gas Sensor', mask: 0x20 },
    { id: 'pm_filter', name: 'PM Filter Monitoring', mask: 0x40 },
    { id: 'egr_vvt', name: 'EGR / VVT System', mask: 0x80 },
  ];

export interface Pid01DecodeValidation {
  ok: boolean;
  decoded?: MonitorStatusDecoded;
  errorReason?: string;
}

export function decodePid01DataBytes(dataBytes: number[]): Pid01DecodeValidation {
  if (dataBytes.length !== 4) {
    return {
      ok: false,
      errorReason: `PID 01 requires exactly 4 data bytes (A B C D), received ${dataBytes.length}`,
    };
  }

  const [byteA, byteB, byteC, byteD] = dataBytes;

  // SAE J1979 / ISO 15031-5: Byte B bit 7 (0x80) is reserved and must be 0
  if ((byteB & 0x80) !== 0) {
    return {
      ok: false,
      errorReason: `Malformed PID 01 monitor byte B (0x${byteB
        .toString(16)
        .toUpperCase()
        .padStart(2, '0')}): reserved bit 7 must be 0`,
    };
  }

  const milOn = (byteA & 0x80) !== 0;
  const dtcCount = byteA & 0x7f;
  const isCompression = (byteB & 0x08) !== 0;

  if (isCompression && ((byteC & 0x14) !== 0 || (byteD & 0x14) !== 0)) {
    return {
      ok: false,
      errorReason: 'Malformed PID 01 compression-ignition monitor flags: reserved bits 2 or 4 set',
    };
  }

  const monitors: MonitorReadinessItem[] = [];

  for (const cm of CONTINUOUS_MONITORS) {
    const supported = (byteB & cm.supportedMask) !== 0;
    const incompleteFlag = (byteB & cm.incompleteMask) !== 0;
    if (!supported && incompleteFlag) {
      return {
        ok: false,
        errorReason: `Malformed PID 01 byte B: ${cm.name} marked incomplete while marked unsupported`,
      };
    }
    monitors.push({
      id: cm.id,
      name: cm.name,
      category: 'continuous',
      supported,
      complete: supported ? !incompleteFlag : null,
    });
  }

  const nonContinuousDefs = isCompression
    ? COMPRESSION_NON_CONTINUOUS_MONITORS
    : SPARK_NON_CONTINUOUS_MONITORS;

  for (const ncm of nonContinuousDefs) {
    const supported = (byteC & ncm.mask) !== 0;
    const incompleteFlag = (byteD & ncm.mask) !== 0;
    if (!supported && incompleteFlag) {
      return {
        ok: false,
        errorReason: `Malformed PID 01 bytes C/D: ${ncm.name} marked incomplete while marked unsupported`,
      };
    }
    monitors.push({
      id: ncm.id,
      name: ncm.name,
      category: 'non_continuous',
      supported,
      complete: supported ? !incompleteFlag : null,
    });
  }

  const supportedMonitors = monitors.filter((m) => m.supported);
  const readyMonitorCount = supportedMonitors.filter((m) => m.complete === true).length;
  const incompleteMonitorCount = supportedMonitors.filter(
    (m) => m.complete === false
  ).length;

  return {
    ok: true,
    decoded: {
      milOn,
      dtcCount,
      ignitionType: isCompression ? 'compression' : 'spark',
      supportedMonitorCount: supportedMonitors.length,
      readyMonitorCount,
      incompleteMonitorCount,
      monitors,
      rawBytes: [...dataBytes],
    },
  };
}

export const PID_DEFINITIONS: Record<PidCode, PidDefinition> = {
  '00': {
    pid: '00',
    mode: '01',
    name: 'PIDs Supported [01 - 20]',
    shortName: 'Supported PIDs',
    unit: 'bitmask',
    minValue: 0,
    maxValue: 0xffffffff,
    expectedDataBytes: 4,
    formulaDescription: '4-byte bitmask indicating supported PIDs 0x01 through 0x20',
    decode: (bytes) =>
      ((bytes[0] << 24) >>> 0) + (bytes[1] << 16) + (bytes[2] << 8) + bytes[3],
  },
  '01': {
    pid: '01',
    mode: '01',
    name: 'Monitor Status Since DTCs Cleared',
    shortName: 'MIL / Monitors',
    unit: 'DTCs',
    minValue: 0,
    maxValue: 127,
    expectedDataBytes: 4,
    formulaDescription:
      'Byte A bit 7 = MIL, bits 0-6 = DTC count; Bytes B-D = continuous & non-continuous monitor support and readiness',
    decode: (bytes) => bytes[0] & 0x7f,
  },
  '04': {
    pid: '04',
    mode: '01',
    name: 'Calculated Engine Load',
    shortName: 'Engine Load',
    unit: '%',
    minValue: 0,
    maxValue: 100,
    expectedDataBytes: 1,
    formulaDescription: '(A * 100) / 255',
    decode: (bytes) => Number(((bytes[0] * 100) / 255).toFixed(1)),
  },
  '05': {
    pid: '05',
    mode: '01',
    name: 'Engine Coolant Temperature',
    shortName: 'Coolant Temp',
    unit: '°C',
    minValue: -40,
    maxValue: 215,
    expectedDataBytes: 1,
    formulaDescription: 'A - 40',
    decode: (bytes) => bytes[0] - 40,
  },
  '0B': {
    pid: '0B',
    mode: '01',
    name: 'Intake Manifold Absolute Pressure',
    shortName: 'MAP Pressure',
    unit: 'kPa',
    minValue: 0,
    maxValue: 255,
    expectedDataBytes: 1,
    formulaDescription: 'A',
    decode: (bytes) => bytes[0],
  },
  '0C': {
    pid: '0C',
    mode: '01',
    name: 'Engine RPM',
    shortName: 'Engine RPM',
    unit: 'rpm',
    minValue: 0,
    maxValue: 16383.75,
    expectedDataBytes: 2,
    formulaDescription: '((A * 256) + B) / 4',
    decode: (bytes) => Number((((bytes[0] * 256) + bytes[1]) / 4).toFixed(2)),
  },
  '0D': {
    pid: '0D',
    mode: '01',
    name: 'Vehicle Speed',
    shortName: 'Vehicle Speed',
    unit: 'km/h',
    minValue: 0,
    maxValue: 255,
    expectedDataBytes: 1,
    formulaDescription: 'A',
    decode: (bytes) => bytes[0],
  },
  '0F': {
    pid: '0F',
    mode: '01',
    name: 'Intake Air Temperature',
    shortName: 'Intake Air Temp',
    unit: '°C',
    minValue: -40,
    maxValue: 215,
    expectedDataBytes: 1,
    formulaDescription: 'A - 40',
    decode: (bytes) => bytes[0] - 40,
  },
  '10': {
    pid: '10',
    mode: '01',
    name: 'Mass Air Flow Sensor Rate',
    shortName: 'MAF Rate',
    unit: 'g/s',
    minValue: 0,
    maxValue: 655.35,
    expectedDataBytes: 2,
    formulaDescription: '((A * 256) + B) / 100',
    decode: (bytes) => Number((((bytes[0] * 256) + bytes[1]) / 100).toFixed(2)),
  },
  '11': {
    pid: '11',
    mode: '01',
    name: 'Throttle Position',
    shortName: 'Throttle Pos',
    unit: '%',
    minValue: 0,
    maxValue: 100,
    expectedDataBytes: 1,
    formulaDescription: '(A * 100) / 255',
    decode: (bytes) => Number(((bytes[0] * 100) / 255).toFixed(1)),
  },
};

export const PRIMARY_SENSOR_PIDS: PidCode[] = ['0C', '0D', '05', '11', '0F', '04'];
export const EXTENDED_SENSOR_PIDS: PidCode[] = ['0C', '0D', '05', '11', '0F', '04', '0B', '10'];

export function getPidDefinition(pid: PidCode): PidDefinition {
  return PID_DEFINITIONS[pid];
}
