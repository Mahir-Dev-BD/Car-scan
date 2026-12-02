import { z } from 'zod';
import { ObdServiceModeSchema, type ObdServiceMode } from '@kurumadiag/diagnostic-core';
import {
  ProtocolIdSchema,
  ProtocolIdentificationResultSchema,
  type ProtocolId,
  type ProtocolIdentificationResult,
} from './protocol';
import {
  AdapterError,
  AdapterErrorCodeSchema,
  AdapterKindSchema,
  AdapterLifecycleStateSchema,
  TransportTypeSchema,
  type AdapterConnectOptions,
  type AdapterErrorCode,
  type AdapterKind,
  type AdapterLifecycleState,
  type TransportType,
} from './types';

export const TransportConnectionStatusSchema = z.enum([
  'disconnected',
  'connecting',
  'connected',
  'disconnecting',
  'error',
]);
export type TransportConnectionStatus = z.infer<
  typeof TransportConnectionStatusSchema
>;

export const BrowserTransportRequirementSchema = z.enum([
  'none',
  'web_serial',
  'web_bluetooth',
  'network_bridge',
]);
export type BrowserTransportRequirement = z.infer<
  typeof BrowserTransportRequirementSchema
>;

export const TransportCapabilitiesSchema = z.object({
  transportType: TransportTypeSchema,
  adapterKind: AdapterKindSchema,
  /**
   * Milestone 3A intentionally serializes all diagnostic requests through SerializedRequestQueue.
   * TransportBackedAdapter.getTransportCapabilities() normalizes this to true.
   */
  requiresSerializedQueue: z.boolean(),
  supportsCancellation: z.boolean(),
  supportsTimeout: z.boolean(),
  supportedProtocols: z.array(ProtocolIdSchema),
  /**
   * Maximum concurrent in-flight wire requests supported.
   * Parallel requests are intentionally NOT supported in Milestone 3A;
   * TransportBackedAdapter normalizes effective maxConcurrentRequests to 1.
   */
  maxConcurrentRequests: z.number().int().min(1),
  browserApiRequirement: BrowserTransportRequirementSchema,
  notes: z.string().optional(),
});

export interface TransportCapabilities {
  transportType: TransportType;
  adapterKind: AdapterKind;
  /** Always enforced as true by TransportBackedAdapter in Milestone 3A for bus safety. */
  requiresSerializedQueue: boolean;
  supportsCancellation: boolean;
  supportsTimeout: boolean;
  supportedProtocols: ProtocolId[];
  /** Effective value reported by TransportBackedAdapter is always 1 in Milestone 3A. */
  maxConcurrentRequests: number;
  browserApiRequirement: BrowserTransportRequirement;
  notes?: string;
}

export const TransportConnectionMetadataSchema = z.object({
  transportId: z.string().min(1),
  transportType: TransportTypeSchema,
  adapterKind: AdapterKindSchema,
  adapterName: z.string().min(1),
  firmwareVersion: z.string().min(1),
  connectionEpoch: z.number().int().min(0),
  connectedAt: z.string().optional(),
  isSimulated: z.boolean(),
});

export interface TransportConnectionMetadata {
  transportId: string;
  transportType: TransportType;
  adapterKind: AdapterKind;
  adapterName: string;
  firmwareVersion: string;
  connectionEpoch: number;
  connectedAt?: string;
  isSimulated: boolean;
}

export const EcuResponseClassificationSchema = z.enum([
  'positive',
  'negative_ecu',
  'no_data',
  'malformed_frame',
  'not_applicable',
]);
export type EcuResponseClassification = z.infer<
  typeof EcuResponseClassificationSchema
>;

export const TransportErrorInfoSchema = z.object({
  code: AdapterErrorCodeSchema,
  category: z.enum(['transport', 'ecu', 'validation', 'safety']),
  message: z.string().min(1),
  recoverable: z.boolean(),
});

export interface TransportErrorInfo {
  code: AdapterErrorCode;
  category: 'transport' | 'ecu' | 'validation' | 'safety';
  message: string;
  recoverable: boolean;
}

export const TransportRequestSchema = z.object({
  requestId: z.string().min(1),
  mode: ObdServiceModeSchema,
  pid: z.string().optional(),
  frameNumber: z.number().int().min(0).max(255).optional(),
  rawCommand: z.string().min(2),
  timeoutMs: z.number().int().positive().max(30000),
  connectionEpoch: z.number().int().min(0).optional(),
});

export interface TransportRequest {
  requestId: string;
  mode: ObdServiceMode;
  pid?: string;
  frameNumber?: number;
  rawCommand: string;
  timeoutMs: number;
  connectionEpoch?: number;
  signal?: AbortSignal;
}

export const TransportResponseSchema = z.object({
  requestId: z.string().min(1),
  rawRequest: z.string(),
  rawResponse: z.string(),
  timestamp: z.string(),
  durationMs: z.number().nonnegative(),
  transportSuccess: z.boolean(),
  ecuClassification: EcuResponseClassificationSchema,
  metadata: TransportConnectionMetadataSchema,
  error: TransportErrorInfoSchema.optional(),
});

export interface TransportResponse {
  requestId: string;
  rawRequest: string;
  rawResponse: string;
  timestamp: string;
  durationMs: number;
  transportSuccess: boolean;
  ecuClassification: EcuResponseClassification;
  metadata: TransportConnectionMetadata;
  error?: TransportErrorInfo;
}

export type AdapterEvent =
  | {
      type: 'lifecycle_changed';
      state: AdapterLifecycleState;
      previousState: AdapterLifecycleState;
      connectionEpoch: number;
      timestamp: string;
      error?: AdapterError | null;
    }
  | {
      type: 'transport_status_changed';
      status: TransportConnectionStatus;
      connectionEpoch: number;
      timestamp: string;
      error?: AdapterError | null;
    }
  | {
      type: 'protocol_identified';
      identification: ProtocolIdentificationResult;
      connectionEpoch: number;
      timestamp: string;
    }
  | {
      type: 'unexpected_disconnect';
      connectionEpoch: number;
      timestamp: string;
      reason: string;
    }
  | {
      type: 'request_completed';
      requestId: string;
      rawRequest: string;
      transportSuccess: boolean;
      ecuClassification: EcuResponseClassification;
      durationMs: number;
      timestamp: string;
    }
  | {
      type: 'transport_error';
      error: TransportErrorInfo;
      connectionEpoch: number;
      timestamp: string;
    };

export const AdapterEventMetadataSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('lifecycle_changed'),
    state: AdapterLifecycleStateSchema,
    previousState: AdapterLifecycleStateSchema,
    connectionEpoch: z.number().int().min(0),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('transport_status_changed'),
    status: TransportConnectionStatusSchema,
    connectionEpoch: z.number().int().min(0),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('protocol_identified'),
    identification: ProtocolIdentificationResultSchema,
    connectionEpoch: z.number().int().min(0),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('unexpected_disconnect'),
    connectionEpoch: z.number().int().min(0),
    timestamp: z.string(),
    reason: z.string(),
  }),
  z.object({
    type: z.literal('request_completed'),
    requestId: z.string(),
    rawRequest: z.string(),
    transportSuccess: z.boolean(),
    ecuClassification: EcuResponseClassificationSchema,
    durationMs: z.number().nonnegative(),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('transport_error'),
    error: TransportErrorInfoSchema,
    connectionEpoch: z.number().int().min(0),
    timestamp: z.string(),
  }),
]);

export type TransportEventListener = (event: AdapterEvent) => void;

export interface DiagnosticTransport {
  getMetadata(): TransportConnectionMetadata;
  getCapabilities(): TransportCapabilities;
  getStatus(): TransportConnectionStatus;
  onEvent(listener: TransportEventListener): () => void;
  connect(options?: AdapterConnectOptions): Promise<TransportConnectionMetadata>;
  disconnect(reason?: string): Promise<void>;
  send(request: TransportRequest): Promise<TransportResponse>;
  identifyProtocol(options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<ProtocolIdentificationResult>;
}
