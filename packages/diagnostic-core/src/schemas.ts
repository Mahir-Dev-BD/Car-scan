import { z } from 'zod';

export const ObdServiceModeSchema = z.enum(['01', '02', '03', '04', '07', '09', '0A']);

export const PidCodeSchema = z.enum([
  '00',
  '01',
  '04',
  '05',
  '0B',
  '0C',
  '0D',
  '0F',
  '10',
  '11',
]);

export const DataQualitySchema = z.enum([
  'valid',
  'unsupported',
  'malformed',
  'timeout',
  'ecu_error',
  'no_data',
]);

export const PidSupportStatusSchema = z.enum(['supported', 'unsupported', 'unknown']);

export const MonitorReadinessItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.enum(['continuous', 'non_continuous']),
  supported: z.boolean(),
  complete: z.boolean().nullable(),
});

export const MonitorStatusDecodedSchema = z.object({
  milOn: z.boolean(),
  dtcCount: z.number(),
  ignitionType: z.enum(['spark', 'compression']),
  supportedMonitorCount: z.number(),
  readyMonitorCount: z.number(),
  incompleteMonitorCount: z.number(),
  monitors: z.array(MonitorReadinessItemSchema),
  rawBytes: z.array(z.number()),
});

export const DecodedPidReadingSchema = z.object({
  pid: PidCodeSchema,
  name: z.string(),
  shortName: z.string(),
  mode: z.enum(['01', '02']),
  rawHex: z.string(),
  rawBytes: z.array(z.number()),
  value: z.number().nullable(),
  unit: z.string(),
  timestamp: z.string(),
  quality: DataQualitySchema,
  supportStatus: PidSupportStatusSchema,
  errorReason: z.string().optional(),
  monitorStatus: MonitorStatusDecodedSchema.optional(),
});

export const FreezeFrameSnapshotSchema = z.object({
  frameNumber: z.number(),
  triggerDtc: z.string().nullable(),
  rawHex: z.string(),
  timestamp: z.string(),
  readings: z.array(DecodedPidReadingSchema),
});

export const DtcRecordSchema = z.object({
  code: z.string(),
  description: z.string(),
  status: z.enum(['stored', 'pending', 'permanent']),
  sourceEcu: z.string(),
  rawHex: z.string(),
  systemCategory: z.string(),
  unconfirmedPossibleCauses: z.array(z.string()),
  disclaimer: z.string(),
  freezeFrame: FreezeFrameSnapshotSchema.optional(),
});

export const RawDiagnosticExchangeSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  mode: ObdServiceModeSchema,
  pidOrSubfunction: z.string(),
  requestHex: z.string(),
  responseHex: z.string(),
  quality: DataQualitySchema,
  durationMs: z.number(),
  note: z.string().optional(),
});

export const TelemetrySamplePointSchema = z.object({
  timestamp: z.string(),
  pid: PidCodeSchema,
  value: z.number(),
  unit: z.string(),
});

export const Mode09IdentifierStatusSchema = z.enum([
  'valid_standard_vin',
  'non_standard_identifier',
  'invalid_vin_format',
  'unsupported',
  'error',
  'not_queried',
]);

export const CalibrationIdStatusSchema = z.enum([
  'valid',
  'unavailable',
  'unsupported',
  'malformed',
  'error',
  'not_queried',
]);

export const Mode09RawResponseRecordSchema = z.object({
  pid: z.string(),
  requestHex: z.string(),
  responseHex: z.string(),
  quality: DataQualitySchema,
  source: z.enum(['ecu_response', 'no_response']),
});

export const SessionAdapterKindSchema = z.enum(['simulated', 'physical', 'unknown']);

export const DiagnosticSessionSchema = z
  .object({
    id: z.string().min(1),
    vehicleId: z.string().min(1),
    vehicleSnapshot: z.object({
      id: z.string(),
      manufacturer: z.string(),
      model: z.string(),
      generation: z.string(),
      modelYear: z.number(),
      standardVin: z.string().nullable(),
      japaneseFrameNumber: z.string().nullable(),
      chassisCode: z.string(),
      ecuReportedIdentifier: z.string().nullable(),
      market: z.string(),
      engine: z.string(),
      fuelType: z.string(),
      transmission: z.string(),
      isSimulatedExample: z.boolean(),
    }),
    adapterInfo: z.object({
      id: z.string(),
      name: z.string(),
      adapterKind: SessionAdapterKindSchema,
      transport: z.string(),
      protocol: z.string(),
      protocolIdentificationStatus: z
        .enum(['identified', 'unknown', 'unsupported', 'failed'])
        .optional(),
      isSimulated: z.boolean(),
    }),
    adapterKind: SessionAdapterKindSchema.optional(),
    isSimulated: z.boolean(),
    scenarioLabel: z.string(),
    startedAt: z.string(),
    completedAt: z.string(),
    status: z.enum(['completed', 'partial_errors', 'aborted']),
    vehicleInfo: z
      .object({
        standardVin: z.string().nullable(),
        ecuReportedIdentifier: z.string().nullable(),
        identifierStatus: Mode09IdentifierStatusSchema,
        identifierValidationError: z.string().optional(),
        calibrationId: z.string().nullable(),
        calibrationIds: z.array(z.string()).optional(),
        calibrationIdStatus: CalibrationIdStatusSchema.optional(),
        calibrationIdNote: z.string().optional(),
        ecuName: z.string().nullable(),
        rawResponses: z.array(z.string()),
        rawResponseDetails: z.array(Mode09RawResponseRecordSchema).optional(),
      })
      .nullable(),
    pidReadings: z.array(DecodedPidReadingSchema),
    telemetrySeries: z.array(TelemetrySamplePointSchema),
    dtcs: z.array(DtcRecordSchema),
    freezeFrames: z.array(FreezeFrameSnapshotSchema),
    rawExchanges: z.array(RawDiagnosticExchangeSchema),
    notes: z.string(),
  })
  .superRefine((session, ctx) => {
    const infoKind = session.adapterInfo.adapterKind;
    if (session.adapterKind !== undefined && session.adapterKind !== infoKind) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['adapterKind'],
        message: `Session adapterKind '${session.adapterKind}' must match adapterInfo.adapterKind '${infoKind}'.`,
      });
    }
    if ((infoKind === 'simulated') !== session.isSimulated) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['isSimulated'],
        message: `Session isSimulated (${String(session.isSimulated)}) conflicts with adapterKind '${infoKind}'.`,
      });
    }
    if ((infoKind === 'simulated') !== session.adapterInfo.isSimulated) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['adapterInfo', 'isSimulated'],
        message: `adapterInfo.isSimulated (${String(session.adapterInfo.isSimulated)}) conflicts with adapterKind '${infoKind}'.`,
      });
    }
  })
  .transform((session) => ({
    ...session,
    adapterKind: session.adapterKind ?? session.adapterInfo.adapterKind,
  }));
