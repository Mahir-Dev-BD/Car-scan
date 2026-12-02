import type {
  AdapterInfo,
  AdapterLifecycleState,
  ProtocolIdentificationResult,
} from '@kurumadiag/adapter-interface';

export function formatLifecycleLabel(
  state: AdapterLifecycleState,
  adapterKind: AdapterInfo['adapterKind']
): string {
  const kindTag =
    adapterKind === 'simulated'
      ? 'Simulated'
      : adapterKind === 'physical'
      ? 'Physical'
      : 'Unknown Adapter';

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
      return 'Simulated Adapter';
    case 'physical':
      return 'Physical Adapter';
    case 'unknown':
    default:
      return 'Unknown Adapter Type';
  }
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
