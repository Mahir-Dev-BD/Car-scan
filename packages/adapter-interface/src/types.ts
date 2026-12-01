import type { ObdServiceMode } from '@kurumadiag/diagnostic-core';

export type AdapterConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export type AdapterErrorCode =
  | 'TIMEOUT'
  | 'NOT_CONNECTED'
  | 'CONNECTION_FAILED'
  | 'ECU_ERROR'
  | 'MALFORMED_RESPONSE'
  | 'UNSUPPORTED_OPERATION';

export class AdapterError extends Error {
  public readonly code: AdapterErrorCode;
  public readonly rawResponse?: string;
  public readonly recoverable: boolean;

  constructor(
    code: AdapterErrorCode,
    message: string,
    options?: { rawResponse?: string; recoverable?: boolean }
  ) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
    this.rawResponse = options?.rawResponse;
    this.recoverable = options?.recoverable ?? true;
  }
}

export interface AdapterInfo {
  id: string;
  name: string;
  transport: 'simulated' | 'web_bluetooth' | 'web_serial' | 'wifi_tcp' | 'esp32_bridge';
  protocol: string;
  firmwareVersion: string;
  isSimulated: boolean;
}

export interface AdapterConnectOptions {
  protocol?: string;
  timeoutMs?: number;
}

export interface DiagnosticRequest {
  mode: ObdServiceMode;
  pid?: string;
  frameNumber?: number;
  rawCommand: string;
  timeoutMs?: number;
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

export interface DiagnosticAdapter {
  getInfo(): AdapterInfo;
  getStatus(): AdapterConnectionState;
  onStatusChange(listener: AdapterStatusListener): () => void;
  connect(options?: AdapterConnectOptions): Promise<void>;
  disconnect(): Promise<void>;
  sendRequest(request: DiagnosticRequest): Promise<DiagnosticResponse>;
}
