import { z } from 'zod';
import {
  AdapterError,
  type AdapterErrorCategory,
  type AdapterErrorCode,
} from '../types';

export const ESP32_PROTOCOL_ERROR_CODES = [
  'INVALID_MESSAGE',
  'UNSUPPORTED_PROTOCOL_VERSION',
  'HANDSHAKE_FAILED',
  'REQUEST_TIMEOUT',
  'REQUEST_CANCELLED',
  'ADAPTER_DISCONNECTED',
  'ADAPTER_BUSY',
  'UNSUPPORTED_OPERATION',
  'ECU_NEGATIVE_RESPONSE',
  'MALFORMED_ECU_RESPONSE',
  'HARDWARE_COMMUNICATION_FAILURE',
  'INTERNAL_ADAPTER_FAILURE',
] as const;

export const Esp32ProtocolErrorCodeSchema = z.enum(ESP32_PROTOCOL_ERROR_CODES);
export type Esp32ProtocolErrorCode = z.infer<typeof Esp32ProtocolErrorCodeSchema>;

export const Esp32ErrorCategorySchema = z.enum([
  'protocol',
  'transport',
  'lifecycle',
  'safety',
  'ecu',
  'validation',
  'hardware',
]);
export type Esp32ErrorCategory = z.infer<typeof Esp32ErrorCategorySchema>;

export const Esp32ErrorDetailValueSchema = z.union([
  z.string().max(256),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export type Esp32ErrorDetailValue = z.infer<typeof Esp32ErrorDetailValueSchema>;

export const Esp32ProtocolErrorSchema = z.strictObject({
  code: Esp32ProtocolErrorCodeSchema,
  category: Esp32ErrorCategorySchema,
  message: z.string().trim().min(1).max(512),
  recoverable: z.boolean(),
  retryable: z.boolean(),
  details: z.record(z.string().min(1).max(64), Esp32ErrorDetailValueSchema).optional(),
});

export type Esp32ProtocolError = z.infer<typeof Esp32ProtocolErrorSchema>;

const SENSITIVE_KEY_PATTERN =
  /pass(word|phrase)?|secret|token|api[-_]?key|ssid|psk|credential|auth|cookie|stack/i;

/**
 * Strips sensitive fields (Wi-Fi credentials, tokens, stack traces) from error details
 * before serializing or surfacing protocol errors.
 */
export function sanitizeEsp32ErrorDetails(
  details?: Record<string, unknown>
): Record<string, Esp32ErrorDetailValue> | undefined {
  if (!details) return undefined;
  const sanitized: Record<string, Esp32ErrorDetailValue> = {};
  let count = 0;
  for (const [key, value] of Object.entries(details)) {
    if (count >= 16) break;
    const trimmedKey = key.trim();
    if (!trimmedKey || trimmedKey.length > 64) continue;
    if (SENSITIVE_KEY_PATTERN.test(trimmedKey)) continue;

    if (
      typeof value === 'string' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      typeof value === 'boolean' ||
      value === null
    ) {
      sanitized[trimmedKey] =
        typeof value === 'string' ? value.slice(0, 256) : value;
      count += 1;
    }
  }
  return count > 0 ? sanitized : undefined;
}

export function inferEsp32ErrorDefaults(code: Esp32ProtocolErrorCode): {
  category: Esp32ErrorCategory;
  recoverable: boolean;
  retryable: boolean;
} {
  switch (code) {
    case 'INVALID_MESSAGE':
      return { category: 'validation', recoverable: true, retryable: false };
    case 'UNSUPPORTED_PROTOCOL_VERSION':
    case 'HANDSHAKE_FAILED':
      return { category: 'protocol', recoverable: false, retryable: false };
    case 'REQUEST_TIMEOUT':
      return { category: 'transport', recoverable: true, retryable: true };
    case 'REQUEST_CANCELLED':
      return { category: 'transport', recoverable: true, retryable: false };
    case 'ADAPTER_DISCONNECTED':
      return { category: 'lifecycle', recoverable: true, retryable: true };
    case 'ADAPTER_BUSY':
      return { category: 'lifecycle', recoverable: true, retryable: true };
    case 'UNSUPPORTED_OPERATION':
      return { category: 'safety', recoverable: true, retryable: false };
    case 'ECU_NEGATIVE_RESPONSE':
      return { category: 'ecu', recoverable: true, retryable: false };
    case 'MALFORMED_ECU_RESPONSE':
      return { category: 'validation', recoverable: true, retryable: true };
    case 'HARDWARE_COMMUNICATION_FAILURE':
      return { category: 'hardware', recoverable: true, retryable: true };
    case 'INTERNAL_ADAPTER_FAILURE':
      return { category: 'hardware', recoverable: false, retryable: false };
  }
}

export function createEsp32ProtocolError(
  code: Esp32ProtocolErrorCode,
  message: string,
  options?: {
    category?: Esp32ErrorCategory;
    recoverable?: boolean;
    retryable?: boolean;
    details?: Record<string, unknown>;
  }
): Esp32ProtocolError {
  const defaults = inferEsp32ErrorDefaults(code);
  const sanitizedDetails = sanitizeEsp32ErrorDetails(options?.details);
  const cleanedMessage = message.trim().slice(0, 512) || code;

  return {
    code,
    category: options?.category ?? defaults.category,
    message: cleanedMessage,
    recoverable: options?.recoverable ?? defaults.recoverable,
    retryable: options?.retryable ?? defaults.retryable,
    ...(sanitizedDetails ? { details: sanitizedDetails } : {}),
  };
}

export function mapEsp32ErrorCodeToAdapterErrorCode(
  code: Esp32ProtocolErrorCode
): AdapterErrorCode {
  switch (code) {
    case 'INVALID_MESSAGE':
    case 'MALFORMED_ECU_RESPONSE':
      return 'MALFORMED_RESPONSE';
    case 'UNSUPPORTED_PROTOCOL_VERSION':
    case 'HANDSHAKE_FAILED':
      return 'INITIALIZATION_FAILED';
    case 'REQUEST_TIMEOUT':
      return 'TIMEOUT';
    case 'REQUEST_CANCELLED':
      return 'CANCELLED';
    case 'ADAPTER_DISCONNECTED':
      return 'DISCONNECTED_DURING_REQUEST';
    case 'ADAPTER_BUSY':
      return 'NOT_READY';
    case 'UNSUPPORTED_OPERATION':
      return 'UNSUPPORTED_OPERATION';
    case 'ECU_NEGATIVE_RESPONSE':
      return 'ECU_ERROR';
    case 'HARDWARE_COMMUNICATION_FAILURE':
    case 'INTERNAL_ADAPTER_FAILURE':
      return 'TRANSPORT_ERROR';
  }
}

export function mapEsp32CategoryToAdapterCategory(
  category: Esp32ErrorCategory
): AdapterErrorCategory {
  if (category === 'hardware') return 'transport';
  return category;
}

export function mapEsp32ErrorToAdapterError(
  error: Esp32ProtocolError,
  rawResponse?: string
): AdapterError {
  return new AdapterError(
    mapEsp32ErrorCodeToAdapterErrorCode(error.code),
    error.message,
    {
      category: mapEsp32CategoryToAdapterCategory(error.category),
      recoverable: error.recoverable,
      rawResponse,
    }
  );
}

export function mapAdapterErrorToEsp32Error(error: AdapterError): Esp32ProtocolError {
  let code: Esp32ProtocolErrorCode;
  switch (error.code) {
    case 'TIMEOUT':
      code = 'REQUEST_TIMEOUT';
      break;
    case 'CANCELLED':
      code = 'REQUEST_CANCELLED';
      break;
    case 'NOT_CONNECTED':
    case 'DISCONNECTED_DURING_REQUEST':
      code = 'ADAPTER_DISCONNECTED';
      break;
    case 'NOT_READY':
      code = 'ADAPTER_BUSY';
      break;
    case 'CONNECTION_FAILED':
    case 'TRANSPORT_ERROR':
      code = 'HARDWARE_COMMUNICATION_FAILURE';
      break;
    case 'INITIALIZATION_FAILED':
      code = 'HANDSHAKE_FAILED';
      break;
    case 'INVALID_TRANSITION':
      code = 'ADAPTER_BUSY';
      break;
    case 'ECU_ERROR':
      code = 'ECU_NEGATIVE_RESPONSE';
      break;
    case 'MALFORMED_RESPONSE':
      code = 'MALFORMED_ECU_RESPONSE';
      break;
    case 'COMMAND_REJECTED':
    case 'UNSUPPORTED_OPERATION':
      code = 'UNSUPPORTED_OPERATION';
      break;
  }

  const category: Esp32ErrorCategory =
    error.category === 'transport' && code === 'HARDWARE_COMMUNICATION_FAILURE'
      ? 'hardware'
      : error.category;

  return createEsp32ProtocolError(code, error.message, {
    category,
    recoverable: error.recoverable,
  });
}
