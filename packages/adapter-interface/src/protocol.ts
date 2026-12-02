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

/**
 * Provenance of protocol identification:
 * - 'simulated': Explicitly simulated protocol negotiation in SimulatedTransport (never a physical ECU exchange).
 * - 'transport_negotiation': Physical bus initialization / link-layer negotiation performed by a transport driver.
 * - 'adapter_negotiated_metadata': Trustworthy adapter-reported negotiated protocol metadata for the active link (e.g. ATDPN).
 * - 'adapter_capability': Static adapter capability list only (NOT sufficient to verify active bus protocol).
 * - 'unverified': Protocol could not be verified or identification failed.
 */
export const ProtocolIdentificationSourceSchema = z.enum([
  'simulated',
  'transport_negotiation',
  'adapter_negotiated_metadata',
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
  reason = 'Protocol has not been identified via valid transport negotiation.'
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

export function isPhysicalProtocolVerified(
  result: ProtocolIdentificationResult
): boolean {
  return (
    result.status === 'identified' &&
    (result.source === 'transport_negotiation' ||
      result.source === 'adapter_negotiated_metadata')
  );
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

export interface PhysicalProtocolIdentificationInput {
  /**
   * Protocol determined by link-layer transport negotiation or active adapter negotiated metadata.
   * Must NOT be populated from a static vehicle catalog or generic capability list.
   */
  negotiatedProtocol: ProtocolId | string | null | undefined;
  evidenceSource:
    | 'transport_negotiation'
    | 'adapter_negotiated_metadata'
    | 'adapter_capability'
    | 'ecu_pid00_only';
  transportSuccess: boolean;
  adapterReportedCapabilities: ProtocolId[];
  rawProbeRequest?: string;
  rawProbeResponse?: string;
  verifiedAt?: string;
}

/**
 * Evaluates physical link-layer protocol identification from a transport driver.
 * Rejects false verification claims based only on static adapter capabilities or a bare Mode 01 PID 00 exchange.
 * Never silently falls back to CAN on failure, unknown, or unsupported responses.
 */
export function identifyPhysicalProtocol(
  input: PhysicalProtocolIdentificationInput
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
      reason: 'Physical protocol negotiation failed at the transport layer; preserving unknown state.',
      verifiedAt,
    };
  }

  if (
    input.evidenceSource === 'adapter_capability' ||
    input.evidenceSource === 'ecu_pid00_only'
  ) {
    return {
      protocolId: 'unknown',
      label: PROTOCOL_DISPLAY_LABELS.unknown,
      status: 'unknown',
      source:
        input.evidenceSource === 'adapter_capability'
          ? 'adapter_capability'
          : 'unverified',
      dtcFormat: 'unknown',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: input.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason:
        input.evidenceSource === 'adapter_capability'
          ? 'Static adapter capability advertisements do not verify the active vehicle protocol.'
          : 'A Mode 01 PID 00 ECU response alone does not identify the physical link-layer protocol.',
      verifiedAt,
    };
  }

  const mappedId =
    typeof input.negotiatedProtocol === 'string' &&
    ProtocolIdSchema.safeParse(input.negotiatedProtocol).success
      ? (input.negotiatedProtocol as ProtocolId)
      : mapProtocolLabelToId(input.negotiatedProtocol);

  if (mappedId === 'unknown') {
    return {
      protocolId: 'unknown',
      label: PROTOCOL_DISPLAY_LABELS.unknown,
      status: 'unknown',
      source: 'unverified',
      dtcFormat: 'unknown',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: input.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason: 'Physical negotiation did not identify an active protocol.',
      verifiedAt,
    };
  }

  if (mappedId === 'unsupported') {
    const label =
      typeof input.negotiatedProtocol === 'string' && input.negotiatedProtocol.trim()
        ? input.negotiatedProtocol.trim()
        : PROTOCOL_DISPLAY_LABELS.unsupported;
    return {
      protocolId: 'unsupported',
      label,
      status: 'unsupported',
      source: input.evidenceSource,
      dtcFormat: 'unsupported',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: input.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason: `Negotiated physical protocol "${label}" is unsupported by standard KurumaDiag decoders.`,
      verifiedAt,
    };
  }

  return {
    protocolId: mappedId,
    label: PROTOCOL_DISPLAY_LABELS[mappedId],
    status: 'identified',
    source: input.evidenceSource,
    dtcFormat: getDtcFormatForProtocolId(mappedId),
    rawProbeRequest: input.rawProbeRequest,
    rawProbeResponse: input.rawProbeResponse,
    adapterReportedCapabilities: caps,
    verifiedAt,
  };
}

export interface SimulatedProtocolIdentificationInput {
  simulatedProtocol: ProtocolId | string | null | undefined;
  rawProbeRequest?: string;
  rawProbeResponse?: string;
  transportSuccess: boolean;
  adapterReportedCapabilities: ProtocolId[];
  verifiedAt?: string;
}

/**
 * Produces a simulated protocol identification result explicitly marked with provenance 'simulated'
 * (never represented as an independent physical ECU verification).
 * Preserves failed, unknown, and unsupported outcomes without assuming CAN.
 */
export function identifySimulatedProtocol(
  input: SimulatedProtocolIdentificationInput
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
      reason: 'Simulated protocol probe failed at transport layer; preserving unknown protocol state.',
      verifiedAt,
    };
  }

  if (input.rawProbeResponse !== undefined) {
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
          'Simulated protocol probe did not return a valid positive frame; preserving unknown state.',
        verifiedAt,
      };
    }
  }

  const mappedId =
    typeof input.simulatedProtocol === 'string' &&
    ProtocolIdSchema.safeParse(input.simulatedProtocol).success
      ? (input.simulatedProtocol as ProtocolId)
      : mapProtocolLabelToId(input.simulatedProtocol);

  if (mappedId === 'unknown') {
    return {
      protocolId: 'unknown',
      label: PROTOCOL_DISPLAY_LABELS.unknown,
      status: 'unknown',
      source: 'unverified',
      dtcFormat: 'unknown',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: input.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason: 'Simulated transport has no negotiated protocol configured; preserving unknown state.',
      verifiedAt,
    };
  }

  if (mappedId === 'unsupported') {
    const label =
      typeof input.simulatedProtocol === 'string' && input.simulatedProtocol.trim()
        ? input.simulatedProtocol.trim()
        : PROTOCOL_DISPLAY_LABELS.unsupported;
    return {
      protocolId: 'unsupported',
      label,
      status: 'unsupported',
      source: 'simulated',
      dtcFormat: 'unsupported',
      rawProbeRequest: input.rawProbeRequest,
      rawProbeResponse: input.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason: `Simulated negotiated protocol "${label}" is unsupported by standard KurumaDiag decoders.`,
      verifiedAt,
    };
  }

  return {
    protocolId: mappedId,
    label: PROTOCOL_DISPLAY_LABELS[mappedId],
    status: 'identified',
    source: 'simulated',
    dtcFormat: getDtcFormatForProtocolId(mappedId),
    rawProbeRequest: input.rawProbeRequest,
    rawProbeResponse: input.rawProbeResponse,
    adapterReportedCapabilities: caps,
    reason: 'Simulated negotiated protocol (not physical link-layer verification).',
    verifiedAt,
  };
}
