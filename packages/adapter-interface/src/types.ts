import { z } from 'zod';
import {
  ObdServiceModeSchema,
  type ObdServiceMode,
} from '@kurumadiag/diagnostic-core';
import type { ProtocolIdentificationResult } from './protocol';

export const AdapterKindSchema = z.enum(['simulated', 'physical', 'unknown']);
export type AdapterKind = z.infer<typeof AdapterKindSchema>;

export const TransportTypeSchema = z.enum([
  'simulated',
  'web_serial',
  'web_bluetooth',
  'bridge',
  'unknown',
]);
export type TransportType = z.infer<typeof TransportTypeSchema>;

export const AdapterLifecycleStateSchema = z.enum([
  'disconnected',
  'connecting',
  'connected',
  'initializing',
  'ready',
  'disconnecting',
  'error',
]);
export type AdapterLifecycleState = z.infer<typeof AdapterLifecycleStateSchema>;

export type AdapterConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export const AdapterErrorCodeSchema = z.enum([
  'TIMEOUT',
  'CANCELLED',
  'NOT_CONNECTED',
  'NOT_READY',
  'CONNECTION_FAILED',
  'INITIALIZATION_FAILED',
  'DISCONNECTED_DURING_REQUEST',
  'INVALID_TRANSITION',
  'TRANSPORT_ERROR',
  'ECU_ERROR',
  'MALFORMED_RESPONSE',
  'COMMAND_REJECTED',
  'UNSUPPORTED_OPERATION',
]);
export type AdapterErrorCode = z.infer<typeof AdapterErrorCodeSchema>;

export const ErrorCategorySchema = z.enum([
  'transport',
  'lifecycle',
  'protocol',
  'validation',
  'safety',
  'ecu',
]);
export type AdapterErrorCategory = z.infer<typeof ErrorCategorySchema>;

export class AdapterError extends Error {
  public readonly code: AdapterErrorCode;
  public readonly category: AdapterErrorCategory;
  public readonly rawResponse?: string;
  public readonly recoverable: boolean;

  constructor(
    code: AdapterErrorCode,
    message: string,
    options?: {
      rawResponse?: string;
      recoverable?: boolean;
      category?: AdapterErrorCategory;
    }
  ) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
    this.category = options?.category ?? inferErrorCategory(code);
    this.rawResponse = options?.rawResponse;
    this.recoverable = options?.recoverable ?? true;
  }
}

function inferErrorCategory(code: AdapterErrorCode): AdapterErrorCategory {
  switch (code) {
    case 'TIMEOUT':
    case 'CANCELLED':
    case 'CONNECTION_FAILED':
    case 'DISCONNECTED_DURING_REQUEST':
    case 'TRANSPORT_ERROR':
      return 'transport';
    case 'NOT_CONNECTED':
    case 'NOT_READY':
    case 'INVALID_TRANSITION':
      return 'lifecycle';
    case 'INITIALIZATION_FAILED':
      return 'protocol';
    case 'MALFORMED_RESPONSE':
      return 'validation';
    case 'COMMAND_REJECTED':
    case 'UNSUPPORTED_OPERATION':
      return 'safety';
    case 'ECU_ERROR':
      return 'ecu';
  }
}

export interface AdapterInfo {
  id: string;
  name: string;
  adapterKind: AdapterKind;
  transport: 'simulated' | 'web_bluetooth' | 'web_serial' | 'wifi_tcp' | 'esp32_bridge' | 'bridge' | 'unknown';
  protocol: string;
  firmwareVersion: string;
  isSimulated: boolean;
}

export const AdapterConnectOptionsSchema = z.object({
  protocol: z.string().optional(),
  timeoutMs: z.number().int().positive().max(30000).optional(),
});

export interface AdapterConnectOptions {
  protocol?: string;
  timeoutMs?: number;
}

export const DiagnosticRequestSchema = z.object({
  mode: ObdServiceModeSchema,
  pid: z.string().trim().min(1).max(4).optional(),
  frameNumber: z.number().int().min(0).max(255).optional(),
  rawCommand: z.string().trim().min(2).max(32),
  timeoutMs: z.number().int().positive().max(30000).optional(),
});

export interface DiagnosticRequest {
  mode: ObdServiceMode;
  pid?: string;
  frameNumber?: number;
  rawCommand: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface DiagnosticResponse {
  requestHex: string;
  rawHex: string;
  receivedAt: string;
  durationMs: number;
  status: 'ok' | 'timeout' | 'ecu_error' | 'malformed';
  errorCode?: AdapterErrorCode;
  errorMessage?: string;
}

export type AdapterStatusListener = (
  state: AdapterConnectionState,
  error?: AdapterError | null
) => void;

export type AdapterLifecycleListener = (
  state: AdapterLifecycleState,
  error?: AdapterError | null
) => void;

export interface DiagnosticAdapter {
  getInfo(): AdapterInfo;
  getStatus(): AdapterConnectionState;
  onStatusChange(listener: AdapterStatusListener): () => void;
  connect(options?: AdapterConnectOptions): Promise<void>;
  disconnect(): Promise<void>;
  sendRequest(request: DiagnosticRequest): Promise<DiagnosticResponse>;
  getLifecycleState?(): AdapterLifecycleState;
  onLifecycleChange?(listener: AdapterLifecycleListener): () => void;
  getProtocolIdentification?(): ProtocolIdentificationResult;
}
