import { z } from 'zod';
import { ObdServiceModeSchema } from '@kurumadiag/diagnostic-core';
import {
  getDtcFormatForProtocolId,
  PROTOCOL_DISPLAY_LABELS,
  ProtocolIdSchema,
  type ProtocolId,
  type ProtocolIdentificationResult,
} from '../protocol';
import { AdapterKindSchema } from '../types';

export const ESP32_CONCRETE_PROTOCOLS = [
  'iso_15765_4_can_11bit_500kbps',
  'iso_15765_4_can_29bit_500kbps',
  'iso_15765_4_can_11bit_250kbps',
  'iso_15765_4_can_29bit_250kbps',
  'iso_9141_2',
  'iso_14230_4_kwp2000',
] as const;

export const Esp32ConcreteProtocolSchema = z.enum(ESP32_CONCRETE_PROTOCOLS);
export type Esp32ConcreteProtocol = z.infer<typeof Esp32ConcreteProtocolSchema>;

export const Esp32TransportChannelSchema = z.enum([
  'web_serial',
  'websocket_wifi',
]);
export type Esp32TransportChannel = z.infer<typeof Esp32TransportChannelSchema>;

export const Esp32ProtocolSourceSchema = z.enum([
  'hardware_capability',
  'configured',
  'physical_communication',
  'simulated_mock',
  'unverified',
]);
export type Esp32ProtocolSource = z.infer<typeof Esp32ProtocolSourceSchema>;

export const Esp32ProtocolVerificationStatusSchema = z.enum([
  'unverified',
  'physically_verified',
  'simulated',
  'failed',
]);
export type Esp32ProtocolVerificationStatus = z.infer<
  typeof Esp32ProtocolVerificationStatusSchema
>;

export const Esp32HardwareCapabilitiesSchema = z.strictObject({
  adapterId: z.string().trim().min(1).max(64),
  adapterName: z.string().trim().min(1).max(128),
  adapterKind: AdapterKindSchema,
  firmwareVersion: z.string().trim().min(1).max(64),
  hardwareRevision: z.string().trim().min(1).max(64),
  canSupported: z.boolean(),
  klineHardwareAvailable: z.boolean(),
  transceiverPresent: z.boolean(),
  electricalProtectionDeclared: z.boolean(),
  supportedProtocols: z.array(Esp32ConcreteProtocolSchema),
  supportedServices: z.array(ObdServiceModeSchema),
  supportedTransports: z.array(Esp32TransportChannelSchema).min(1),
  supportsCancellation: z.boolean(),
  supportsHeartbeat: z.boolean(),
  maxMessageBytes: z.number().int().min(512).max(65536),
  maxConcurrentRequests: z.literal(1),
  notes: z.string().trim().max(512).optional(),
}).superRefine((caps, ctx) => {
  const hasCanProtocol = caps.supportedProtocols.some((p) =>
    p.startsWith('iso_15765_4_can')
  );
  if (hasCanProtocol && !caps.canSupported) {
    ctx.addIssue({
      code: 'custom',
      message: 'supportedProtocols cannot list CAN protocols when canSupported is false.',
      path: ['supportedProtocols'],
    });
  }
  const hasKlineProtocol = caps.supportedProtocols.some(
    (p) => p === 'iso_9141_2' || p === 'iso_14230_4_kwp2000'
  );
  if (hasKlineProtocol && !caps.klineHardwareAvailable) {
    ctx.addIssue({
      code: 'custom',
      message:
        'supportedProtocols cannot list ISO 9141-2 or KWP2000 when klineHardwareAvailable is false.',
      path: ['supportedProtocols'],
    });
  }
  if ((hasCanProtocol || hasKlineProtocol) && !caps.transceiverPresent) {
    ctx.addIssue({
      code: 'custom',
      message:
        'Vehicle bus protocols cannot be declared supported when transceiverPresent is false.',
      path: ['transceiverPresent'],
    });
  }
  if (caps.adapterKind === 'physical' && caps.supportedServices.includes('04')) {
    ctx.addIssue({
      code: 'custom',
      message:
        'Physical adapter capabilities must not advertise Mode 04 DTC clearing support in KurumaDiag.',
      path: ['supportedServices'],
    });
  }
});

export type Esp32HardwareCapabilities = z.infer<typeof Esp32HardwareCapabilitiesSchema>;

/**
 * Explicit separation between advertised hardware capabilities, configured protocol,
 * active link protocol, provenance source, and verification status.
 *
 * Contradictory claims (such as claiming `physically_verified` from `hardware_capability`,
 * `configured`, `simulated_mock`, or `unverified` provenance) are strictly rejected.
 */
export const Esp32ProtocolStateSchema = z.strictObject({
  hardwareCapabilities: z.array(Esp32ConcreteProtocolSchema),
  configuredProtocol: ProtocolIdSchema,
  activeProtocol: ProtocolIdSchema,
  protocolSource: Esp32ProtocolSourceSchema,
  verificationStatus: Esp32ProtocolVerificationStatusSchema,
  evidenceNote: z.string().trim().max(512).optional(),
  verifiedAt: z.iso.datetime({ offset: true }).optional(),
}).superRefine((state, ctx) => {
  if (state.verificationStatus === 'physically_verified') {
    if (state.protocolSource !== 'physical_communication') {
      ctx.addIssue({
        code: 'custom',
        message:
          'verificationStatus "physically_verified" requires protocolSource "physical_communication".',
        path: ['verificationStatus'],
      });
    }
    if (state.activeProtocol === 'unknown' || state.activeProtocol === 'unsupported') {
      ctx.addIssue({
        code: 'custom',
        message:
          'verificationStatus "physically_verified" requires a concrete activeProtocol.',
        path: ['activeProtocol'],
      });
    }
  }

  if (
    state.protocolSource === 'hardware_capability' ||
    state.protocolSource === 'configured' ||
    state.protocolSource === 'unverified'
  ) {
    if (state.verificationStatus === 'simulated') {
      ctx.addIssue({
        code: 'custom',
        message: `protocolSource "${state.protocolSource}" cannot claim verificationStatus "simulated".`,
        path: ['verificationStatus'],
      });
    }
  }

  if (state.protocolSource === 'simulated_mock' && state.verificationStatus !== 'simulated') {
    ctx.addIssue({
      code: 'custom',
      message:
        'protocolSource "simulated_mock" must report verificationStatus "simulated".',
      path: ['verificationStatus'],
    });
  }
});

export type Esp32ProtocolState = z.infer<typeof Esp32ProtocolStateSchema>;

export function createUnverifiedEsp32ProtocolState(
  hardwareCapabilities: Esp32ConcreteProtocol[] = [],
  configuredProtocol: ProtocolId = 'unknown',
  evidenceNote = 'Protocol has not been verified through physical ECU communication.'
): Esp32ProtocolState {
  return {
    hardwareCapabilities: [...hardwareCapabilities],
    configuredProtocol,
    activeProtocol: 'unknown',
    protocolSource: 'unverified',
    verificationStatus: 'unverified',
    evidenceNote,
  };
}

/**
 * Returns true ONLY when the active protocol was verified through actual physical
 * communication on the vehicle bus—never from static capability lists or config alone.
 */
export function isEsp32ProtocolPhysicallyVerified(state: Esp32ProtocolState): boolean {
  return (
    state.verificationStatus === 'physically_verified' &&
    state.protocolSource === 'physical_communication' &&
    state.activeProtocol !== 'unknown' &&
    state.activeProtocol !== 'unsupported'
  );
}

/**
 * Maps an ESP32 protocol state report into KurumaDiag's hardware-independent
 * ProtocolIdentificationResult while strictly preserving provenance honesty.
 */
export function esp32ProtocolStateToIdentificationResult(
  state: Esp32ProtocolState,
  options?: {
    rawProbeRequest?: string;
    rawProbeResponse?: string;
  }
): ProtocolIdentificationResult {
  const caps: ProtocolId[] = [...state.hardwareCapabilities];

  if (state.verificationStatus === 'failed') {
    return {
      protocolId: 'unknown',
      label: PROTOCOL_DISPLAY_LABELS.unknown,
      status: 'failed',
      source: 'unverified',
      dtcFormat: 'unknown',
      rawProbeRequest: options?.rawProbeRequest,
      rawProbeResponse: options?.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason:
        state.evidenceNote ??
        'ESP32 physical bus negotiation failed; preserving unknown protocol state.',
      verifiedAt: state.verifiedAt,
    };
  }

  if (state.protocolSource === 'simulated_mock') {
    const protocolId = state.activeProtocol;
    if (protocolId === 'unknown') {
      return {
        protocolId: 'unknown',
        label: PROTOCOL_DISPLAY_LABELS.unknown,
        status: 'unknown',
        source: 'unverified',
        dtcFormat: 'unknown',
        rawProbeRequest: options?.rawProbeRequest,
        rawProbeResponse: options?.rawProbeResponse,
        adapterReportedCapabilities: caps,
        reason:
          state.evidenceNote ??
          'Simulated ESP32 mock has no active protocol configured.',
        verifiedAt: state.verifiedAt,
      };
    }

    return {
      protocolId,
      label: PROTOCOL_DISPLAY_LABELS[protocolId],
      status: protocolId === 'unsupported' ? 'unsupported' : 'identified',
      source: 'simulated',
      dtcFormat: getDtcFormatForProtocolId(protocolId),
      rawProbeRequest: options?.rawProbeRequest,
      rawProbeResponse: options?.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason:
        state.evidenceNote ??
        'Simulated mock protocol state (not physical vehicle bus verification).',
      verifiedAt: state.verifiedAt,
    };
  }

  if (!isEsp32ProtocolPhysicallyVerified(state)) {
    const source =
      state.protocolSource === 'hardware_capability'
        ? 'adapter_capability'
        : 'unverified';
    return {
      protocolId: 'unknown',
      label: PROTOCOL_DISPLAY_LABELS.unknown,
      status: state.activeProtocol === 'unsupported' ? 'unsupported' : 'unknown',
      source,
      dtcFormat: state.activeProtocol === 'unsupported' ? 'unsupported' : 'unknown',
      rawProbeRequest: options?.rawProbeRequest,
      rawProbeResponse: options?.rawProbeResponse,
      adapterReportedCapabilities: caps,
      reason:
        state.evidenceNote ??
        (state.protocolSource === 'hardware_capability'
          ? 'Advertised ESP32 hardware capabilities do not verify the active vehicle protocol.'
          : state.protocolSource === 'configured'
            ? 'Configured target protocol has not been verified through physical vehicle communication.'
            : 'Active vehicle protocol has not been physically verified.'),
      verifiedAt: state.verifiedAt,
    };
  }

  return {
    protocolId: state.activeProtocol,
    label: PROTOCOL_DISPLAY_LABELS[state.activeProtocol],
    status: 'identified',
    source: 'transport_negotiation',
    dtcFormat: getDtcFormatForProtocolId(state.activeProtocol),
    rawProbeRequest: options?.rawProbeRequest,
    rawProbeResponse: options?.rawProbeResponse,
    adapterReportedCapabilities: caps,
    reason: state.evidenceNote,
    verifiedAt: state.verifiedAt,
  };
}
