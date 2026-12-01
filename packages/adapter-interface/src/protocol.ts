import { z } from 'zod';
import {
  parseRawHexFrame,
  resolveDtcProtocolFormat,
  type DtcProtocolFormat,
} from '@kurumadiag/diagnostic-core';

export const ProtocolIdSchema = z.enum([
  'iso_15765_4_can_11bit_500kbps',
  'iso_15765_4_can_29bit_500kbps',
  'iso_15765_4_can_11bit_250kbps',
  'iso_15765_4_can_29bit_250kbps',
  'iso_9141_2',
  'iso_14230_4_kwp2000',
  'unknown',
  'unsupported',
]);

export type ProtocolId = z.infer<typeof ProtocolIdSchema>;

export const ProtocolIdentificationStatusSchema = z.enum([
  'identified',
  'unknown',
  'unsupported',
  'failed',
]);

export type ProtocolIdentificationStatus = z.infer<
  typeof ProtocolIdentificationStatusSchema
>;

export const ProtocolIdentificationSourceSchema = z.enum([
  'ecu_exchange',
  'adapter_capability',
  'unverified',
]);

export type ProtocolIdentificationSource = z.infer<
  typeof ProtocolIdentificationSourceSchema
>;

export const PROTOCOL_DISPLAY_LABELS: Record<ProtocolId, string> = {
  iso_15765_4_can_11bit_500kbps: 'ISO 15765-4 CAN (11-bit, 500 kbps)',
  iso_15765_4_can_29bit_500kbps: 'ISO 15765-4 CAN (29-bit, 500 kbps)',
  iso_15765_4_can_11bit_250kbps: 'ISO 15765-4 CAN (11-bit, 250 kbps)',
  iso_15765_4_can_29bit_250kbps: 'ISO 15765-4 CAN (29-bit, 250 kbps)',
  iso_9141_2: 'ISO 9141-2',
  iso_14230_4_kwp2000: 'ISO 14230-4 KWP2000',
  unknown: 'Unknown',
  unsupported: 'Unsupported',
};

export const ProtocolIdentificationResultSchema = z.object({
  protocolId: ProtocolIdSchema,
  label: z.string(),
  status: ProtocolIdentificationStatusSchema,
  source: ProtocolIdentificationSourceSchema,
  dtcFormat: z.enum(['iso15765_count', 'j1850_unprefixed', 'unsupported', 'unknown']),
  rawProbeRequest: z.string().optional(),
  rawProbeResponse: z.string().optional(),
  adapterReportedCapabilities: z.array(ProtocolIdSchema),
  reason: z.string().optional(),
  verifiedAt: z.string().optional(),
});

export interface ProtocolIdentificationResult {
  protocolId: ProtocolId;
  label: string;
  status: ProtocolIdentificationStatus;
  source: ProtocolIdentificationSource;
  dtcFormat: DtcProtocolFormat;
  rawProbeRequest?: string;
  rawProbeResponse?: string;
  adapterReportedCapabilities: ProtocolId[];
  reason?: string;
  verifiedAt?: string;
}

export function createUnknownProtocolIdentification(
  adapterReportedCapabilities: ProtocolId[] = [],
  reason = 'Protocol has not been identified via a valid communication exchange.'
): ProtocolIdentificationResult {
  return {
    protocolId: 'unknown',
    label: PROTOCOL_DISPLAY_LABELS.unknown,
    status: 'unknown',
    source: 'unverified',
    dtcFormat: 'unknown',
    adapterReportedCapabilities: [...adapterReportedCapabilities],
    reason,
  };
}

/**
 * Maps a raw protocol string (e.g. from adapter reporting) to a strict ProtocolId.
 * Never falls back to CAN when the input is empty or unrecognized.
 */
export function mapProtocolLabelToId(rawProtocol: string | null | undefined): ProtocolId {
  const normalized = (rawProtocol ?? '').trim();
  if (!normalized || /\bunknown\b/i.test(normalized)) {
    return 'unknown';
  }

  if (/15765|can/i.test(normalized)) {
    const is29Bit = /29[\s-]*bit/i.test(normalized);
    const is250K = /250\s*(kbps|kbaud|k)/i.test(normalized);
    const is500K = /500\s*(kbps|kbaud|k)/i.test(normalized);

    if (is29Bit && is250K) return 'iso_15765_4_can_29bit_250kbps';
    if (is29Bit && is500K) return 'iso_15765_4_can_29bit_500kbps';
    if (!is29Bit && is250K) return 'iso_15765_4_can_11bit_250kbps';
    if (!is29Bit && is500K) return 'iso_15765_4_can_11bit_500kbps';

    // Explicit CAN token without bit/baud cannot be assumed as 11-bit 500kbps
    return 'unsupported';
  }

  if (/iso\s*9141/i.test(normalized)) {
    return 'iso_9141_2';
  }

  if (/iso\s*14230|kwp\s*2000/i.test(normalized)) {
    return 'iso_14230_4_kwp2000';
  }

  return 'unsupported';
}

export function getDtcFormatForProtocolId(protocolId: ProtocolId): DtcProtocolFormat {
  if (protocolId === 'unknown') return 'unknown';
  if (protocolId === 'unsupported') return 'unsupported';
  return resolveDtcProtocolFormat(PROTOCOL_DISPLAY_LABELS[protocolId]).format;
}

export interface ProtocolProbeInput {
  candidateProtocol: ProtocolId | string | null | undefined;
  rawProbeRequest: string;
  rawProbeResponse: string;
  transportSuccess: boolean;
  adapterReportedCapabilities: ProtocolId[];
  verifiedAt?: string;
}

/**
 * Evaluates a protocol identification probe.
 * Distinguishes adapter capability advertisements from an actual validated OBD-II exchange.
 * Never silently falls back to CAN on failure, timeout, NO DATA, or malformed responses.
 */
export function identifyProtocolFromProbe(
  input: ProtocolProbeInput
): ProtocolIdentificationResult {
  const verifiedAt = input.verifiedAt ?? new Date().toISOString();
  const caps = [...input.adapterReportedCapabilities];

  if (!input.transportSuccess) {
    return {
      protocolId: 'unknown',
      label: PROTOCOL_DISPLAY_LABELS.unknown,
      status: 'failed',
      source: 'unverified',
      dtcFormat: 'unknown',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: input.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason: 'Protocol identification failed at transport layer; preserving unknown protocol state.',
      verifiedAt,
    };
  }

  const parsed = parseRawHexFrame(input.rawProbeResponse);
  if (!parsed.ok) {
    return {
      protocolId: 'unknown',
      label: PROTOCOL_DISPLAY_LABELS.unknown,
      status: parsed.quality === 'no_data' ? 'unknown' : 'failed',
      source: 'unverified',
      dtcFormat: 'unknown',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: input.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason:
        parsed.errorReason ??
        'Protocol probe did not yield a valid positive OBD-II frame; preserving unknown protocol state.',
      verifiedAt,
    };
  }

  // Must be a valid Mode 01 PID 00 positive response (41 00 + 4 bitmask bytes = 6 bytes)
  if (parsed.bytes.length !== 6 || parsed.bytes[0] !== 0x41 || parsed.bytes[1] !== 0x00) {
    return {
      protocolId: 'unknown',
      label: PROTOCOL_DISPLAY_LABELS.unknown,
      status: 'failed',
      source: 'unverified',
      dtcFormat: 'unknown',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: input.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason: `Unexpected protocol probe response frame (${parsed.normalizedHex}); protocol remains unknown.`,
      verifiedAt,
    };
  }

  const mappedId =
    typeof input.candidateProtocol === 'string' &&
    ProtocolIdSchema.safeParse(input.candidateProtocol).success
      ? (input.candidateProtocol as ProtocolId)
      : mapProtocolLabelToId(input.candidateProtocol);

  if (mappedId === 'unknown') {
    return {
      protocolId: 'unknown',
      label: PROTOCOL_DISPLAY_LABELS.unknown,
      status: 'unknown',
      source: 'ecu_exchange',
      dtcFormat: 'unknown',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: parsed.normalizedHex,
      adapterReportedCapabilities: caps,
      reason: 'Communication succeeded, but protocol framing could not be identified.',
      verifiedAt,
    };
  }

  if (mappedId === 'unsupported') {
    const label =
      typeof input.candidateProtocol === 'string' && input.candidateProtocol.trim()
        ? input.candidateProtocol.trim()
        : PROTOCOL_DISPLAY_LABELS.unsupported;
    return {
      protocolId: 'unsupported',
      label,
      status: 'unsupported',
      source: 'ecu_exchange',
      dtcFormat: 'unsupported',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: parsed.normalizedHex,
      adapterReportedCapabilities: caps,
      reason: `Negotiated protocol "${label}" is unsupported by standard KurumaDiag decoders.`,
      verifiedAt,
    };
  }

  return {
    protocolId: mappedId,
    label: PROTOCOL_DISPLAY_LABELS[mappedId],
    status: 'identified',
    source: 'ecu_exchange',
    dtcFormat: getDtcFormatForProtocolId(mappedId),
    rawProbeRequest: input.rawProbeRequest,
    rawProbeResponse: parsed.normalizedHex,
    adapterReportedCapabilities: caps,
    verifiedAt,
  };
}
