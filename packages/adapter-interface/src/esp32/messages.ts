import { z } from 'zod';
import {
  DataQualitySchema,
  ObdServiceModeSchema,
  PID_DEFINITIONS,
  type DataQuality,
  type ObdServiceMode,
} from '@kurumadiag/diagnostic-core';
import { validateSafeDiagnosticRequest, type RequestSafetyContext } from '../commandAllowlist';
import {
  ProtocolIdSchema,
  type ProtocolId,
} from '../protocol';
import type {
  EcuResponseClassification,
  TransportConnectionMetadata,
  TransportResponse,
} from '../transport';
import {
  AdapterError,
  AdapterKindSchema,
  AdapterLifecycleStateSchema,
  type DiagnosticRequest,
} from '../types';
import {
  Esp32HardwareCapabilitiesSchema,
  Esp32ProtocolStateSchema,
  Esp32TransportChannelSchema,
  type Esp32HardwareCapabilities,
  type Esp32ProtocolState,
} from './capabilities';
import {
  createEsp32ProtocolError,
  Esp32ProtocolErrorSchema,
  mapEsp32ErrorCodeToAdapterErrorCode,
  type Esp32ProtocolError,
} from './errors';

export const ESP32_PROTOCOL_VERSION = '1.0.0' as const;
export const ESP32_SUPPORTED_PROTOCOL_VERSIONS = ['1.0.0'] as const;
export const ESP32_DEFAULT_MAX_MESSAGE_BYTES = 16384;
export const ESP32_MIN_MESSAGE_BYTES = 512;
export const ESP32_MAX_MESSAGE_BYTES = 65536;

export const SEMVER_REGEX =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-.]+)?$/;
const SAFE_ID_REGEX = /^[A-Za-z0-9_.:-]{1,64}$/;
const HEX_COMMAND_REGEX = /^[0-9A-F]{2}( [0-9A-F]{2}){0,2}$/;
const HEX_RESPONSE_REGEX = /^(?:[0-9A-F]{2}(?: [0-9A-F]{2})*)?$/;
const SAFE_OBD_ECU_TARGET_REGEX =
  /^(?:7DF|7E[0-7]|18DB33F1|18DA[0-9A-F]{2}F1|33|10|18)$/;

const ALLOWED_MODE01_PIDS = new Set<string>(Object.keys(PID_DEFINITIONS));
const ALLOWED_MODE02_PIDS = new Set<string>(['02', ...Object.keys(PID_DEFINITIONS)]);
const ALLOWED_MODE09_PIDS = new Set<string>(['00', '02', '04']);

export const ESP32_MESSAGE_TYPES = [
  // Handshake / negotiation
  'hello',
  'hello_ack',
  'protocol_version_supported',
  'protocol_version_unsupported',
  // Adapter info & capabilities
  'get_adapter_info',
  'adapter_info',
  'get_capabilities',
  'capabilities',
  // Connection & lifecycle
  'connect',
  'connected',
  'disconnect',
  'disconnected',
  'connection_error',
  // Diagnostics
  'diagnostic_request',
  'diagnostic_response',
  'diagnostic_cancel',
  'diagnostic_cancelled',
  // Status & health
  'status_request',
  'status_update',
  'heartbeat',
  'heartbeat_ack',
  // Errors
  'error',
  'request_timeout',
  'unsupported_operation',
] as const;

export const Esp32MessageTypeSchema = z.enum(ESP32_MESSAGE_TYPES);
export type Esp32MessageType = z.infer<typeof Esp32MessageTypeSchema>;

const SemverSchema = z.string().regex(SEMVER_REGEX, 'Invalid semantic version string.');
const MessageIdSchema = z.string().regex(SAFE_ID_REGEX, 'Invalid identifier format.');
const CorrelationIdSchema = z
  .string()
  .regex(SAFE_ID_REGEX, 'Invalid correlationId format.');
const TimestampSchema = z.iso.datetime({ offset: true });

// --- Payload schemas for all 24 message types ---

export const HelloPayloadSchema = z.strictObject({
  clientName: z.string().trim().min(1).max(64),
  clientVersion: z.string().trim().min(1).max(32),
  preferredProtocolVersions: z.array(SemverSchema).min(1).max(8),
  transportChannel: Esp32TransportChannelSchema,
});

export const HelloAckPayloadSchema = z.strictObject({
  adapterId: z.string().trim().min(1).max(64),
  adapterName: z.string().trim().min(1).max(128),
  adapterKind: AdapterKindSchema,
  firmwareVersion: z.string().trim().min(1).max(64),
  negotiatedProtocolVersion: SemverSchema,
  supportedProtocolVersions: z.array(SemverSchema).min(1).max(8),
  maxMessageBytes: z
    .number()
    .int()
    .min(ESP32_MIN_MESSAGE_BYTES)
    .max(ESP32_MAX_MESSAGE_BYTES),
});

export const ProtocolVersionSupportedPayloadSchema = z.strictObject({
  selectedVersion: SemverSchema,
  supportedVersions: z.array(SemverSchema).min(1).max(8),
});

export const ProtocolVersionUnsupportedPayloadSchema = z.strictObject({
  requestedVersions: z.array(SemverSchema).min(1).max(8),
  supportedVersions: z.array(SemverSchema).min(1).max(8),
  reason: z.string().trim().min(1).max(256),
});

export const GetAdapterInfoPayloadSchema = z.strictObject({});

export const AdapterInfoPayloadSchema = z.strictObject({
  adapterId: z.string().trim().min(1).max(64),
  adapterName: z.string().trim().min(1).max(128),
  adapterKind: AdapterKindSchema,
  firmwareVersion: z.string().trim().min(1).max(64),
  hardwareRevision: z.string().trim().min(1).max(64),
  transportChannel: Esp32TransportChannelSchema,
  lifecycleState: AdapterLifecycleStateSchema,
  protocolState: Esp32ProtocolStateSchema,
  isSimulated: z.boolean(),
}).superRefine((info, ctx) => {
  if ((info.adapterKind === 'simulated') !== info.isSimulated) {
    ctx.addIssue({
      code: 'custom',
      message: `adapterKind "${info.adapterKind}" conflicts with isSimulated=${String(info.isSimulated)}.`,
      path: ['isSimulated'],
    });
  }
});

export const GetCapabilitiesPayloadSchema = z.strictObject({});

export const CapabilitiesPayloadSchema = z.strictObject({
  capabilities: Esp32HardwareCapabilitiesSchema,
  protocolState: Esp32ProtocolStateSchema,
});

export const ConnectPayloadSchema = z.strictObject({
  preferredProtocol: ProtocolIdSchema.optional(),
  timeoutMs: z.number().int().min(100).max(30000).optional(),
  requirePhysicalVerification: z.boolean().optional(),
});

export const ConnectedPayloadSchema = z.strictObject({
  connectionEpoch: z.number().int().min(1),
  transportChannel: Esp32TransportChannelSchema,
  lifecycleState: AdapterLifecycleStateSchema,
  protocolState: Esp32ProtocolStateSchema,
});

export const DisconnectPayloadSchema = z.strictObject({
  reason: z.string().trim().min(1).max(256).optional(),
});

export const DisconnectedPayloadSchema = z.strictObject({
  connectionEpoch: z.number().int().min(0),
  reason: z.string().trim().min(1).max(256),
  expected: z.boolean(),
});

export const ConnectionErrorPayloadSchema = z.strictObject({
  connectionEpoch: z.number().int().min(0),
  recoverable: z.boolean(),
  lifecycleState: AdapterLifecycleStateSchema,
});

export const ProtocolConstraintsSchema = z.strictObject({
  preferredProtocol: ProtocolIdSchema.optional(),
  allowedProtocols: z.array(ProtocolIdSchema).min(1).max(6).optional(),
  strictProtocolMatch: z.boolean().optional(),
});

export const DiagnosticRequestPayloadSchema = z.strictObject({
  requestId: MessageIdSchema,
  mode: ObdServiceModeSchema,
  pid: z.string().regex(/^[0-9A-F]{2}$/, 'PID must be a 2-character uppercase hex byte.').optional(),
  frameNumber: z.number().int().min(0).max(255).optional(),
  rawBytes: z.array(z.number().int().min(0).max(255)).min(1).max(3),
  rawHex: z.string().regex(HEX_COMMAND_REGEX, 'rawHex must contain 1 to 3 uppercase hex bytes.'),
  targetEcuAddress: z
    .string()
    .regex(
      SAFE_OBD_ECU_TARGET_REGEX,
      'targetEcuAddress must be a standard OBD-II functional or ECM/TCM address.'
    )
    .optional(),
  timeoutMs: z.number().int().min(100).max(30000),
  protocolConstraints: ProtocolConstraintsSchema.optional(),
}).superRefine((req, ctx) => {
  const bytesHex = req.rawBytes
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
  if (bytesHex !== req.rawHex) {
    ctx.addIssue({
      code: 'custom',
      message: `rawBytes "${bytesHex}" do not match rawHex "${req.rawHex}".`,
      path: ['rawBytes'],
    });
  }

  switch (req.mode) {
    case '01': {
      if (req.frameNumber !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode 01 does not accept frameNumber/subfunction (received ${req.frameNumber}).`,
          path: ['frameNumber'],
        });
        return;
      }
      if (!req.pid || !ALLOWED_MODE01_PIDS.has(req.pid)) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode 01 PID "${req.pid ?? ''}" is not in the KurumaDiag safe allowlist.`,
          path: ['pid'],
        });
        return;
      }
      if (req.rawHex !== `01 ${req.pid}`) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode 01 rawHex must equal "01 ${req.pid}".`,
          path: ['rawHex'],
        });
      }
      break;
    }
    case '02': {
      if (!req.pid || !ALLOWED_MODE02_PIDS.has(req.pid)) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode 02 PID "${req.pid ?? ''}" is not in the KurumaDiag safe allowlist.`,
          path: ['pid'],
        });
        return;
      }
      const frame = req.frameNumber ?? 0;
      if (frame !== 0) {
        ctx.addIssue({
          code: 'custom',
          message: `Only freeze-frame 0 is allowlisted (received ${frame}).`,
          path: ['frameNumber'],
        });
        return;
      }
      if (req.rawHex !== `02 ${req.pid} 00`) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode 02 rawHex must equal "02 ${req.pid} 00".`,
          path: ['rawHex'],
        });
      }
      break;
    }
    case '03':
    case '04':
    case '07':
    case '0A': {
      if (req.pid !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode ${req.mode} does not accept a PID parameter ("${req.pid}").`,
          path: ['pid'],
        });
        return;
      }
      if (req.frameNumber !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode ${req.mode} does not accept a frameNumber/subfunction parameter (${req.frameNumber}).`,
          path: ['frameNumber'],
        });
        return;
      }
      if (req.rawHex !== req.mode) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode ${req.mode} must not include extra bytes ("${req.rawHex}").`,
          path: ['rawHex'],
        });
      }
      break;
    }
    case '09': {
      if (req.frameNumber !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode 09 does not accept frameNumber/subfunction (received ${req.frameNumber}).`,
          path: ['frameNumber'],
        });
        return;
      }
      if (!req.pid || !ALLOWED_MODE09_PIDS.has(req.pid)) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode 09 PID "${req.pid ?? ''}" is not in the KurumaDiag safe allowlist.`,
          path: ['pid'],
        });
        return;
      }
      if (req.rawHex !== `09 ${req.pid}`) {
        ctx.addIssue({
          code: 'custom',
          message: `Mode 09 rawHex must equal "09 ${req.pid}".`,
          path: ['rawHex'],
        });
      }
      break;
    }
  }
});

export const DiagnosticTransportStatusSchema = z.enum([
  'ok',
  'timeout',
  'cancelled',
  'hardware_error',
]);
export type DiagnosticTransportStatus = z.infer<
  typeof DiagnosticTransportStatusSchema
>;

export const DiagnosticOutcomeStatusSchema = z.enum([
  'ok',
  'negative_ecu',
  'unsupported',
  'no_data',
  'malformed',
  'not_applicable',
]);
export type DiagnosticOutcomeStatus = z.infer<
  typeof DiagnosticOutcomeStatusSchema
>;

export const DiagnosticResponsePayloadSchema = z.strictObject({
  requestId: MessageIdSchema,
  rawHex: z.string().regex(HEX_RESPONSE_REGEX, 'rawHex must contain uppercase hex bytes or be empty.'),
  rawBytes: z.array(z.number().int().min(0).max(255)),
  ecuSourceAddress: z.string().regex(/^[0-9A-F]{2,8}$/).optional(),
  durationMs: z.number().nonnegative().max(120000),
  transportStatus: DiagnosticTransportStatusSchema,
  diagnosticStatus: DiagnosticOutcomeStatusSchema,
  dataQuality: DataQualitySchema,
  protocolState: Esp32ProtocolStateSchema,
}).superRefine((res, ctx) => {
  const bytesHex = res.rawBytes
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
  if (bytesHex !== res.rawHex) {
    ctx.addIssue({
      code: 'custom',
      message: 'rawBytes must match rawHex byte-for-byte.',
      path: ['rawBytes'],
    });
  }

  if (res.transportStatus !== 'ok' && res.dataQuality === 'valid') {
    ctx.addIssue({
      code: 'custom',
      message: 'dataQuality cannot be "valid" when transportStatus is not "ok".',
      path: ['dataQuality'],
    });
  }

  if (res.diagnosticStatus === 'negative_ecu' && res.transportStatus !== 'ok') {
    ctx.addIssue({
      code: 'custom',
      message:
        'A negative ECU response (7F ...) requires transportStatus "ok" because the bus exchange succeeded.',
      path: ['transportStatus'],
    });
  }
});

export const DiagnosticCancelPayloadSchema = z.strictObject({
  targetRequestId: MessageIdSchema,
  reason: z.string().trim().min(1).max(256).optional(),
});

export const DiagnosticCancelledPayloadSchema = z.strictObject({
  targetRequestId: MessageIdSchema,
  cancelled: z.boolean(),
  wireStopped: z.boolean(),
  reason: z.string().trim().min(1).max(256),
});

export const StatusRequestPayloadSchema = z.strictObject({
  includeProtocolState: z.boolean().optional(),
});

export const StatusUpdatePayloadSchema = z.strictObject({
  lifecycleState: AdapterLifecycleStateSchema,
  connectionEpoch: z.number().int().min(0),
  activeRequestId: MessageIdSchema.nullable(),
  queueDepth: z.number().int().min(0).max(1),
  uptimeMs: z.number().int().nonnegative(),
  protocolState: Esp32ProtocolStateSchema,
});

export const HeartbeatPayloadSchema = z.strictObject({
  sequence: z.number().int().nonnegative(),
});

export const HeartbeatAckPayloadSchema = z.strictObject({
  sequence: z.number().int().nonnegative(),
  lifecycleState: AdapterLifecycleStateSchema,
  uptimeMs: z.number().int().nonnegative(),
});

export const ErrorPayloadSchema = z.strictObject({
  relatedMessageId: MessageIdSchema.optional(),
  relatedType: Esp32MessageTypeSchema.optional(),
});

export const RequestTimeoutPayloadSchema = z.strictObject({
  requestId: MessageIdSchema,
  timeoutMs: z.number().int().positive().max(120000),
  elapsedMs: z.number().nonnegative().max(120000),
});

export const UnsupportedOperationPayloadSchema = z.strictObject({
  requestedCommand: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(256),
});

// --- Envelope variant builders ---

function correlatedEnvelope<
  TType extends Esp32MessageType,
  TPayload extends z.ZodType,
>(type: TType, payloadSchema: TPayload) {
  return z.strictObject({
    protocolVersion: SemverSchema,
    type: z.literal(type),
    messageId: MessageIdSchema,
    correlationId: CorrelationIdSchema,
    timestamp: TimestampSchema,
    payload: payloadSchema,
    error: Esp32ProtocolErrorSchema.optional(),
  });
}

function correlatedErrorEnvelope<
  TType extends Esp32MessageType,
  TPayload extends z.ZodType,
>(type: TType, payloadSchema: TPayload) {
  return z.strictObject({
    protocolVersion: SemverSchema,
    type: z.literal(type),
    messageId: MessageIdSchema,
    correlationId: CorrelationIdSchema,
    timestamp: TimestampSchema,
    payload: payloadSchema,
    error: Esp32ProtocolErrorSchema,
  });
}

function optionalCorrelatedEnvelope<
  TType extends Esp32MessageType,
  TPayload extends z.ZodType,
>(type: TType, payloadSchema: TPayload) {
  return z.strictObject({
    protocolVersion: SemverSchema,
    type: z.literal(type),
    messageId: MessageIdSchema,
    correlationId: CorrelationIdSchema.optional(),
    timestamp: TimestampSchema,
    payload: payloadSchema,
    error: Esp32ProtocolErrorSchema.optional(),
  });
}

function optionalCorrelatedErrorEnvelope<
  TType extends Esp32MessageType,
  TPayload extends z.ZodType,
>(type: TType, payloadSchema: TPayload) {
  return z.strictObject({
    protocolVersion: SemverSchema,
    type: z.literal(type),
    messageId: MessageIdSchema,
    correlationId: CorrelationIdSchema.optional(),
    timestamp: TimestampSchema,
    payload: payloadSchema,
    error: Esp32ProtocolErrorSchema,
  });
}

export const Esp32EnvelopeSchema = z.discriminatedUnion('type', [
  correlatedEnvelope('hello', HelloPayloadSchema),
  correlatedEnvelope('hello_ack', HelloAckPayloadSchema),
  correlatedEnvelope(
    'protocol_version_supported',
    ProtocolVersionSupportedPayloadSchema
  ),
  correlatedErrorEnvelope(
    'protocol_version_unsupported',
    ProtocolVersionUnsupportedPayloadSchema
  ),
  correlatedEnvelope('get_adapter_info', GetAdapterInfoPayloadSchema),
  correlatedEnvelope('adapter_info', AdapterInfoPayloadSchema),
  correlatedEnvelope('get_capabilities', GetCapabilitiesPayloadSchema),
  correlatedEnvelope('capabilities', CapabilitiesPayloadSchema),
  correlatedEnvelope('connect', ConnectPayloadSchema),
  correlatedEnvelope('connected', ConnectedPayloadSchema),
  correlatedEnvelope('disconnect', DisconnectPayloadSchema),
  optionalCorrelatedEnvelope('disconnected', DisconnectedPayloadSchema),
  optionalCorrelatedErrorEnvelope(
    'connection_error',
    ConnectionErrorPayloadSchema
  ),
  correlatedEnvelope('diagnostic_request', DiagnosticRequestPayloadSchema),
  correlatedEnvelope('diagnostic_response', DiagnosticResponsePayloadSchema),
  correlatedEnvelope('diagnostic_cancel', DiagnosticCancelPayloadSchema),
  correlatedEnvelope('diagnostic_cancelled', DiagnosticCancelledPayloadSchema),
  correlatedEnvelope('status_request', StatusRequestPayloadSchema),
  optionalCorrelatedEnvelope('status_update', StatusUpdatePayloadSchema),
  correlatedEnvelope('heartbeat', HeartbeatPayloadSchema),
  correlatedEnvelope('heartbeat_ack', HeartbeatAckPayloadSchema),
  optionalCorrelatedErrorEnvelope('error', ErrorPayloadSchema),
  correlatedErrorEnvelope('request_timeout', RequestTimeoutPayloadSchema),
  correlatedErrorEnvelope(
    'unsupported_operation',
    UnsupportedOperationPayloadSchema
  ),
]).superRefine((env, ctx) => {
  if (env.type === 'diagnostic_request' && env.payload.requestId !== env.correlationId) {
    ctx.addIssue({
      code: 'custom',
      message: 'diagnostic_request payload.requestId must match envelope correlationId.',
      path: ['payload', 'requestId'],
    });
  }
  if (env.type === 'diagnostic_response') {
    if (env.payload.requestId !== env.correlationId) {
      ctx.addIssue({
        code: 'custom',
        message: 'diagnostic_response payload.requestId must match envelope correlationId.',
        path: ['payload', 'requestId'],
      });
    }
    if (env.payload.transportStatus !== 'ok' && !env.error) {
      ctx.addIssue({
        code: 'custom',
        message:
          'diagnostic_response must include an error object when transportStatus is not "ok".',
        path: ['error'],
      });
    }
    if (
      env.payload.diagnosticStatus === 'negative_ecu' &&
      env.error?.code !== 'ECU_NEGATIVE_RESPONSE'
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'diagnostic_response with diagnosticStatus "negative_ecu" must carry error code ECU_NEGATIVE_RESPONSE.',
        path: ['error'],
      });
    }
  }
  if (env.type === 'request_timeout') {
    if (env.payload.requestId !== env.correlationId) {
      ctx.addIssue({
        code: 'custom',
        message: 'request_timeout payload.requestId must match envelope correlationId.',
        path: ['payload', 'requestId'],
      });
    }
    if (env.error.code !== 'REQUEST_TIMEOUT') {
      ctx.addIssue({
        code: 'custom',
        message: 'request_timeout error code must be REQUEST_TIMEOUT.',
        path: ['error', 'code'],
      });
    }
  }
  if (
    env.type === 'protocol_version_unsupported' &&
    env.error.code !== 'UNSUPPORTED_PROTOCOL_VERSION'
  ) {
    ctx.addIssue({
      code: 'custom',
      message:
        'protocol_version_unsupported error code must be UNSUPPORTED_PROTOCOL_VERSION.',
      path: ['error', 'code'],
    });
  }
  if (
    env.type === 'unsupported_operation' &&
    env.error.code !== 'UNSUPPORTED_OPERATION'
  ) {
    ctx.addIssue({
      code: 'custom',
      message: 'unsupported_operation error code must be UNSUPPORTED_OPERATION.',
      path: ['error', 'code'],
    });
  }
});

export type Esp32ProtocolMessage = z.infer<typeof Esp32EnvelopeSchema>;
export type Esp32MessageByType<T extends Esp32MessageType> = Extract<
  Esp32ProtocolMessage,
  { type: T }
>;

export interface Esp32ParseOptions {
  supportedVersions?: readonly string[];
  maxMessageBytes?: number;
  safetyContext?: RequestSafetyContext;
}

export type Esp32ParseResult =
  | {
      ok: true;
      message: Esp32ProtocolMessage;
    }
  | {
      ok: false;
      error: Esp32ProtocolError;
      rawType?: string;
      messageId?: string;
      correlationId?: string;
      protocolVersion?: string;
    };

export function getUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function isSupportedEsp32ProtocolVersion(
  version: string,
  supportedVersions: readonly string[] = ESP32_SUPPORTED_PROTOCOL_VERSIONS
): boolean {
  return supportedVersions.includes(version);
}

/**
 * Parses and strictly validates an incoming ESP32 JSON protocol envelope.
 * - Rejects oversized payloads, invalid JSON, unsupported protocol versions,
 *   missing correlationIds, unknown fields, and unsafe/malformed payloads.
 */
export function parseEsp32Envelope(
  input: string | unknown,
  options?: Esp32ParseOptions
): Esp32ParseResult {
  const maxBytes = options?.maxMessageBytes ?? ESP32_DEFAULT_MAX_MESSAGE_BYTES;
  const supportedVersions =
    options?.supportedVersions ?? ESP32_SUPPORTED_PROTOCOL_VERSIONS;

  let rawObj: unknown = input;
  if (typeof input === 'string') {
    const byteLen = getUtf8ByteLength(input);
    if (byteLen === 0) {
      return {
        ok: false,
        error: createEsp32ProtocolError(
          'INVALID_MESSAGE',
          'Incoming ESP32 protocol message is empty.'
        ),
      };
    }
    if (byteLen > maxBytes) {
      return {
        ok: false,
        error: createEsp32ProtocolError(
          'INVALID_MESSAGE',
          `Incoming ESP32 message exceeds maxMessageBytes (${byteLen} > ${maxBytes}).`,
          { details: { byteLength: byteLen, maxMessageBytes: maxBytes } }
        ),
      };
    }
    try {
      rawObj = JSON.parse(input) as unknown;
    } catch (err) {
      return {
        ok: false,
        error: createEsp32ProtocolError(
          'INVALID_MESSAGE',
          `Malformed JSON in ESP32 protocol message: ${err instanceof Error ? err.message : 'parse error'}`
        ),
      };
    }
  }

  if (typeof rawObj !== 'object' || rawObj === null || Array.isArray(rawObj)) {
    return {
      ok: false,
      error: createEsp32ProtocolError(
        'INVALID_MESSAGE',
        'ESP32 protocol envelope must be a JSON object.'
      ),
    };
  }

  const record = rawObj as Record<string, unknown>;
  const rawType = typeof record.type === 'string' ? record.type : undefined;
  const messageId =
    typeof record.messageId === 'string' ? record.messageId : undefined;
  const correlationId =
    typeof record.correlationId === 'string' ? record.correlationId : undefined;
  const protocolVersion =
    typeof record.protocolVersion === 'string' ? record.protocolVersion : undefined;

  if (!protocolVersion || !SEMVER_REGEX.test(protocolVersion)) {
    return {
      ok: false,
      error: createEsp32ProtocolError(
        'INVALID_MESSAGE',
        'Missing or malformed protocolVersion in ESP32 envelope.'
      ),
      rawType,
      messageId,
      correlationId,
      protocolVersion,
    };
  }

  if (!isSupportedEsp32ProtocolVersion(protocolVersion, supportedVersions)) {
    return {
      ok: false,
      error: createEsp32ProtocolError(
        'UNSUPPORTED_PROTOCOL_VERSION',
        `Unsupported ESP32 protocolVersion "${protocolVersion}". Supported versions: ${supportedVersions.join(', ')}.`,
        {
          details: {
            receivedVersion: protocolVersion,
            supportedVersions: supportedVersions.join(', '),
          },
        }
      ),
      rawType,
      messageId,
      correlationId,
      protocolVersion,
    };
  }

  const parsed = Esp32EnvelopeSchema.safeParse(rawObj);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const pathStr = firstIssue?.path.length ? firstIssue.path.join('.') : 'envelope';
    const isUnsupportedOp =
      rawType === 'diagnostic_request' &&
      (pathStr.includes('mode') ||
        pathStr.includes('pid') ||
        pathStr.includes('rawHex') ||
        pathStr.includes('targetEcuAddress') ||
        pathStr.includes('frameNumber'));

    return {
      ok: false,
      error: createEsp32ProtocolError(
        isUnsupportedOp ? 'UNSUPPORTED_OPERATION' : 'INVALID_MESSAGE',
        `Invalid ESP32 ${rawType ?? 'envelope'} at "${pathStr}": ${firstIssue?.message ?? 'schema validation failed'}`,
        { details: { field: pathStr, messageType: rawType ?? 'unknown' } }
      ),
      rawType,
      messageId,
      correlationId,
      protocolVersion,
    };
  }

  if (parsed.data.type === 'diagnostic_request' && options?.safetyContext) {
    const safetyResult = validateDiagnosticRequestSafety(
      parsed.data,
      options.safetyContext
    );
    if (!safetyResult.ok) {
      return {
        ok: false,
        error: safetyResult.error,
        rawType: parsed.data.type,
        messageId: parsed.data.messageId,
        correlationId: parsed.data.correlationId,
        protocolVersion: parsed.data.protocolVersion,
      };
    }
  }

  return { ok: true, message: parsed.data };
}

export function serializeEsp32Envelope(
  message: Esp32ProtocolMessage,
  maxBytes: number = ESP32_DEFAULT_MAX_MESSAGE_BYTES
): string {
  const validated = Esp32EnvelopeSchema.parse(message);
  if (!isSupportedEsp32ProtocolVersion(validated.protocolVersion)) {
    throw new AdapterError(
      'INITIALIZATION_FAILED',
      `Cannot serialize unsupported ESP32 protocolVersion "${validated.protocolVersion}".`,
      { category: 'protocol', recoverable: false }
    );
  }
  const serialized = JSON.stringify(validated);
  const byteLen = getUtf8ByteLength(serialized);
  if (byteLen > maxBytes) {
    throw new AdapterError(
      'MALFORMED_RESPONSE',
      `Serialized ESP32 message exceeds maxMessageBytes (${byteLen} > ${maxBytes}).`,
      { category: 'validation', recoverable: true }
    );
  }
  return serialized;
}

export function parseHexStringToBytes(hex: string): number[] {
  const trimmed = hex.trim();
  if (!trimmed) return [];
  return trimmed.split(/\s+/).map((token) => Number.parseInt(token, 16));
}

export interface CreateEsp32DiagnosticRequestOptions extends RequestSafetyContext {
  requestId: string;
  messageId?: string;
  timestamp?: string;
  targetEcuAddress?: string;
  protocolConstraints?: {
    preferredProtocol?: ProtocolId;
    allowedProtocols?: ProtocolId[];
    strictProtocolMatch?: boolean;
  };
}

/**
 * Validates a KurumaDiag DiagnosticRequest against safety policies (including
 * blocking Mode 04 on non-simulated adapters and blocking UDS/AT/raw commands)
 * and builds a versioned ESP32 `diagnostic_request` envelope.
 */
export function createEsp32DiagnosticRequestEnvelope(
  request: DiagnosticRequest,
  options: CreateEsp32DiagnosticRequestOptions
): Esp32MessageByType<'diagnostic_request'> {
  const validated = validateSafeDiagnosticRequest(request, {
    adapterKind: options.adapterKind,
    isSimulated: options.isSimulated,
  });

  const rawBytes = parseHexStringToBytes(validated.normalizedCommand);
  const timestamp = options.timestamp ?? new Date().toISOString();
  const messageId = options.messageId ?? options.requestId;

  const candidate: Esp32MessageByType<'diagnostic_request'> = {
    protocolVersion: ESP32_PROTOCOL_VERSION,
    type: 'diagnostic_request',
    messageId,
    correlationId: options.requestId,
    timestamp,
    payload: {
      requestId: options.requestId,
      mode: validated.mode,
      ...(validated.pid ? { pid: validated.pid } : {}),
      ...(validated.frameNumber !== undefined
        ? { frameNumber: validated.frameNumber }
        : {}),
      rawBytes,
      rawHex: validated.normalizedCommand,
      ...(options.targetEcuAddress
        ? { targetEcuAddress: options.targetEcuAddress.trim().toUpperCase() }
        : {}),
      timeoutMs: validated.timeoutMs ?? 2000,
      ...(options.protocolConstraints
        ? { protocolConstraints: options.protocolConstraints }
        : {}),
    },
  };

  const parsed = Esp32EnvelopeSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new AdapterError(
      'COMMAND_REJECTED',
      `ESP32 diagnostic_request rejected: ${first?.message ?? 'invalid request'}`,
      { category: 'safety', recoverable: true }
    );
  }

  return parsed.data as Esp32MessageByType<'diagnostic_request'>;
}

export type IncomingDiagnosticRequestValidationResult =
  | {
      ok: true;
      envelope: Esp32MessageByType<'diagnostic_request'>;
    }
  | {
      ok: false;
      error: Esp32ProtocolError;
    };

function validateDiagnosticRequestSafety(
  envelope: Esp32MessageByType<'diagnostic_request'>,
  context: RequestSafetyContext
): IncomingDiagnosticRequestValidationResult {
  if ((context.adapterKind === 'simulated') !== context.isSimulated) {
    return {
      ok: false,
      error: createEsp32ProtocolError(
        'UNSUPPORTED_OPERATION',
        `Inconsistent adapter safety context: adapterKind="${context.adapterKind}" conflicts with isSimulated=${String(context.isSimulated)}.`,
        {
          details: {
            adapterKind: context.adapterKind,
            isSimulated: context.isSimulated,
          },
        }
      ),
    };
  }

  const req = envelope.payload;

  // Verify rawBytes matches rawHex byte-for-byte even for manually constructed objects
  const bytesHex = req.rawBytes
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
  if (bytesHex !== req.rawHex) {
    return {
      ok: false,
      error: createEsp32ProtocolError(
        'INVALID_MESSAGE',
        `rawBytes "${bytesHex}" do not match rawHex "${req.rawHex}".`
      ),
    };
  }

  // Verify targetEcuAddress if provided
  if (
    req.targetEcuAddress !== undefined &&
    !SAFE_OBD_ECU_TARGET_REGEX.test(req.targetEcuAddress)
  ) {
    return {
      ok: false,
      error: createEsp32ProtocolError(
        'UNSUPPORTED_OPERATION',
        `targetEcuAddress "${req.targetEcuAddress}" is outside the safe standard OBD-II allowlist.`
      ),
    };
  }

  try {
    validateSafeDiagnosticRequest(
      {
        mode: req.mode as ObdServiceMode,
        pid: req.pid,
        frameNumber: req.frameNumber,
        rawCommand: req.rawHex,
        timeoutMs: req.timeoutMs,
      },
      context
    );
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Diagnostic request rejected by KurumaDiag safety policy.';
    return {
      ok: false,
      error: createEsp32ProtocolError('UNSUPPORTED_OPERATION', message, {
        details: {
          mode: req.mode,
          adapterKind: context.adapterKind,
          isSimulated: context.isSimulated,
        },
      }),
    };
  }

  return { ok: true, envelope };
}

/**
 * Mandatory context-aware validator for incoming wire `diagnostic_request` messages
 * (whether raw JSON strings, manually constructed JSON objects, or parsed envelopes).
 *
 * Enforces:
 * - Adapter kind & simulation status consistency
 * - Diagnostic mode, PID, frameNumber/subfunction, rawBytes vs rawHex, and targetEcuAddress
 * - KurumaDiag safety allowlist (Mode 04 strictly rejected on physical/unknown adapters)
 */
export function validateIncomingEsp32DiagnosticRequest(
  input: string | unknown,
  context: RequestSafetyContext,
  options?: Omit<Esp32ParseOptions, 'safetyContext'>
): IncomingDiagnosticRequestValidationResult {
  if ((context.adapterKind === 'simulated') !== context.isSimulated) {
    return {
      ok: false,
      error: createEsp32ProtocolError(
        'UNSUPPORTED_OPERATION',
        `Inconsistent adapter safety context: adapterKind="${context.adapterKind}" conflicts with isSimulated=${String(context.isSimulated)}.`
      ),
    };
  }

  const parsed = parseEsp32Envelope(input, {
    ...options,
    safetyContext: context,
  });

  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  if (parsed.message.type !== 'diagnostic_request') {
    return {
      ok: false,
      error: createEsp32ProtocolError(
        'INVALID_MESSAGE',
        `Expected "diagnostic_request" envelope, received "${parsed.message.type}".`
      ),
    };
  }

  return validateDiagnosticRequestSafety(parsed.message, context);
}

/**
 * Mandatory safety assertion for an incoming `diagnostic_request` envelope
 * before forwarding to a physical or simulated adapter.
 */
export function assertEsp32DiagnosticRequestAllowed(
  envelope: Esp32MessageByType<'diagnostic_request'>,
  context: RequestSafetyContext
): void {
  const result = validateIncomingEsp32DiagnosticRequest(envelope, context);
  if (!result.ok) {
    throw new AdapterError('COMMAND_REJECTED', result.error.message, {
      category: 'safety',
      recoverable: result.error.recoverable,
    });
  }
}

export function mapDiagnosticOutcomeToEcuClassification(
  status: DiagnosticOutcomeStatus
): EcuResponseClassification {
  switch (status) {
    case 'ok':
      return 'positive';
    case 'negative_ecu':
    case 'unsupported':
      return 'negative_ecu';
    case 'no_data':
      return 'no_data';
    case 'malformed':
      return 'malformed_frame';
    case 'not_applicable':
      return 'not_applicable';
  }
}

export function esp32DiagnosticResponseToTransportResponse(
  envelope: Esp32MessageByType<'diagnostic_response'>,
  rawRequestHex: string,
  metadata: TransportConnectionMetadata
): TransportResponse {
  const payload = envelope.payload;
  const transportSuccess = payload.transportStatus === 'ok';
  const ecuClassification = mapDiagnosticOutcomeToEcuClassification(
    payload.diagnosticStatus
  );

  let errorInfo: TransportResponse['error'];
  if (envelope.error) {
    const mappedCode = mapEsp32ErrorCodeToAdapterErrorCode(envelope.error.code);
    const category =
      envelope.error.category === 'hardware' ||
      envelope.error.category === 'lifecycle' ||
      envelope.error.category === 'protocol'
        ? 'transport'
        : envelope.error.category;
    errorInfo = {
      code: mappedCode,
      category,
      message: envelope.error.message,
      recoverable: envelope.error.recoverable,
    };
  }

  return {
    requestId: payload.requestId,
    rawRequest: rawRequestHex,
    rawResponse: payload.rawHex,
    timestamp: envelope.timestamp,
    durationMs: payload.durationMs,
    transportSuccess,
    ecuClassification,
    metadata,
    ...(errorInfo ? { error: errorInfo } : {}),
  };
}

export type { Esp32HardwareCapabilities, Esp32ProtocolState, DataQuality };
