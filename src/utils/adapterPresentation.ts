import type {
  AdapterInfo,
  AdapterLifecycleState,
  ProtocolIdentificationResult,
} from '@kurumadiag/adapter-interface';
import type { SessionAdapterKind } from '@kurumadiag/diagnostic-core';

import type { MockEsp32ConnectionStage } from '@kurumadiag/simulator';

export function formatLifecycleLabel(
  state: AdapterLifecycleState,
  adapterKind: AdapterInfo['adapterKind'],
  detailedStage?: MockEsp32ConnectionStage | AdapterLifecycleState
): string {
  const kindTag =
    adapterKind === 'simulated'
      ? 'Simulated'
      : adapterKind === 'physical'
      ? 'Physical'
      : 'Unknown Adapter';

  if (state === 'connecting' && detailedStage === 'handshaking') {
    return `${kindTag} · Handshaking...`;
  }
  if (state === 'connecting' && detailedStage === 'discovering_capabilities') {
    return `${kindTag} · Discovering capabilities...`;
  }

  switch (state) {
    case 'disconnected':
      return `${kindTag} · Disconnected`;
    case 'connecting':
      return `${kindTag} · Connecting...`;
    case 'connected':
      return `${kindTag} · Connected`;
    case 'initializing':
      return `${kindTag} · Initializing...`;
    case 'ready':
      return `${kindTag} · Ready`;
    case 'disconnecting':
      return `${kindTag} · Disconnecting...`;
    case 'error':
      return `${kindTag} · Error`;
  }
}

export function formatTransportLabel(transport: AdapterInfo['transport']): string {
  switch (transport) {
    case 'simulated':
      return 'Simulated In-Memory Transport';
    case 'web_serial':
      return 'Web Serial';
    case 'web_bluetooth':
      return 'Web Bluetooth';
    case 'bridge':
    case 'esp32_bridge':
      return 'External Bridge';
    case 'wifi_tcp':
      return 'Wi-Fi TCP';
    case 'unknown':
    default:
      return 'Unknown Transport';
  }
}

export function formatAdapterKindLabel(kind: AdapterInfo['adapterKind']): string {
  switch (kind) {
    case 'simulated':
      return 'Simulated adapter';
    case 'physical':
      return 'Physical adapter';
    case 'unknown':
    default:
      return 'Unknown adapter';
  }
}

export interface SessionAdapterKindInput {
  adapterKind?: SessionAdapterKind;
  isSimulated?: boolean;
  adapterInfo?: {
    adapterKind?: SessionAdapterKind;
    isSimulated?: boolean;
  };
}

export function resolveSessionAdapterKind(
  session: SessionAdapterKindInput
): SessionAdapterKind {
  const candidate = session.adapterKind ?? session.adapterInfo?.adapterKind;
  if (candidate === 'simulated' || candidate === 'physical' || candidate === 'unknown') {
    return candidate;
  }
  if (session.isSimulated === true || session.adapterInfo?.isSimulated === true) {
    return 'simulated';
  }
  // Never infer physical hardware merely from isSimulated === false
  return 'unknown';
}

export function formatSessionAdapterKindLabel(session: SessionAdapterKindInput): string {
  return formatAdapterKindLabel(resolveSessionAdapterKind(session));
}

export function formatProtocolStatusText(
  identification: ProtocolIdentificationResult
): string {
  switch (identification.status) {
    case 'identified':
      return identification.source === 'simulated'
        ? `Simulated: ${identification.label}`
        : `Identified: ${identification.label}`;
    case 'unsupported':
      return `Unsupported: ${identification.label}`;
    case 'failed':
      return 'Unknown (Identification Failed)';
    case 'unknown':
    default:
      return 'Unknown (Not Verified)';
  }
}
