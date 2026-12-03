export type ObdServiceMode = '01' | '02' | '03' | '04' | '07' | '09' | '0A';

export type PidCode =
  | '00'
  | '01'
  | '04'
  | '05'
  | '0B'
  | '0C'
  | '0D'
  | '0F'
  | '10'
  | '11';

export type DataQuality =
  | 'valid'
  | 'unsupported'
  | 'malformed'
  | 'timeout'
  | 'ecu_error'
  | 'no_data';

export type PidSupportStatus = 'supported' | 'unsupported' | 'unknown';

export type DtcStatus = 'stored' | 'pending' | 'permanent';

export interface ObdServiceDefinition {
  mode: ObdServiceMode;
  name: string;
  description: string;
  isWriteOperation: boolean;
  simulatedOnlyNote?: string;
}

export interface MonitorReadinessItem {
  id: string;
  name: string;
  category: 'continuous' | 'non_continuous';
  supported: boolean;
  complete: boolean | null;
}

export interface MonitorStatusDecoded {
  milOn: boolean;
  dtcCount: number;
  ignitionType: 'spark' | 'compression';
  supportedMonitorCount: number;
  readyMonitorCount: number;
  incompleteMonitorCount: number;
  monitors: MonitorReadinessItem[];
  rawBytes: number[];
}

export interface PidDefinition {
  pid: PidCode;
  mode: '01' | '02';
  name: string;
  shortName: string;
  unit: string;
  minValue: number;
  maxValue: number;
  expectedDataBytes: number;
  formulaDescription: string;
  decode: (dataBytes: number[]) => number;
}

export interface DecodedPidReading {
  pid: PidCode;
  name: string;
  shortName: string;
  mode: '01' | '02';
  rawHex: string;
  rawBytes: number[];
  value: number | null;
  unit: string;
  timestamp: string;
  quality: DataQuality;
  supportStatus: PidSupportStatus;
  errorReason?: string;
  monitorStatus?: MonitorStatusDecoded;
}

export interface FreezeFrameSnapshot {
  frameNumber: number;
  triggerDtc: string | null;
  rawHex: string;
  timestamp: string;
  readings: DecodedPidReading[];
}

export interface DtcRecord {
  code: string;
  description: string;
  status: DtcStatus;
  sourceEcu: string;
  rawHex: string;
  systemCategory: string;
  unconfirmedPossibleCauses: string[];
  disclaimer: string;
  freezeFrame?: FreezeFrameSnapshot;
}

export type Mode09IdentifierStatus =
  | 'valid_standard_vin'
  | 'non_standard_identifier'
  | 'invalid_vin_format'
  | 'unsupported'
  | 'error'
  | 'not_queried';

export type Mode09Pid00Status =
  | 'valid'
  | 'unsupported_service'
  | 'unsupported_pid'
  | 'unavailable'
  | 'malformed'
  | 'ecu_error';

export type CalibrationIdStatus =
  | 'valid'
  | 'unavailable'
  | 'unsupported'
  | 'malformed'
  | 'error'
  | 'not_queried';

export interface Mode09RawResponseRecord {
  pid: string;
  requestHex: string;
  responseHex: string;
  quality: DataQuality;
  source: 'ecu_response' | 'no_response';
}

export interface VehicleInfoData {
  standardVin: string | null;
  ecuReportedIdentifier: string | null;
  identifierStatus: Mode09IdentifierStatus;
  identifierValidationError?: string;
  calibrationId: string | null;
  calibrationIds?: string[];
  calibrationIdStatus?: CalibrationIdStatus;
  calibrationIdNote?: string;
  ecuName: string | null;
  rawResponses: string[];
  rawResponseDetails?: Mode09RawResponseRecord[];
}

export interface RawDiagnosticExchange {
  id: string;
  timestamp: string;
  mode: ObdServiceMode;
  pidOrSubfunction: string;
  requestHex: string;
  responseHex: string;
  quality: DataQuality;
  durationMs: number;
  note?: string;
}

export interface TelemetrySamplePoint {
  timestamp: string;
  pid: PidCode;
  value: number;
  unit: string;
}

export interface SessionVehicleSnapshot {
  id: string;
  manufacturer: string;
  model: string;
  generation: string;
  modelYear: number;
  standardVin: string | null;
  japaneseFrameNumber: string | null;
  chassisCode: string;
  ecuReportedIdentifier: string | null;
  market: string;
  engine: string;
  fuelType: string;
  transmission: string;
  isSimulatedExample: boolean;
}

export type SessionAdapterKind = 'simulated' | 'physical' | 'unknown';

export interface SessionAdapterInfo {
  id: string;
  name: string;
  adapterKind: SessionAdapterKind;
  transport: string;
  protocol: string;
  protocolIdentificationStatus?: 'identified' | 'unknown' | 'unsupported' | 'failed';
  isSimulated: boolean;
}

export interface DiagnosticSession {
  id: string;
  vehicleId: string;
  vehicleSnapshot: SessionVehicleSnapshot;
  adapterInfo: SessionAdapterInfo;
  adapterKind: SessionAdapterKind;
  isSimulated: boolean;
  scenarioLabel: string;
  startedAt: string;
  completedAt: string;
  status: 'completed' | 'partial_errors' | 'aborted';
  vehicleInfo: VehicleInfoData | null;
  pidReadings: DecodedPidReading[];
  telemetrySeries: TelemetrySamplePoint[];
  dtcs: DtcRecord[];
  freezeFrames: FreezeFrameSnapshot[];
  rawExchanges: RawDiagnosticExchange[];
  notes: string;
}
