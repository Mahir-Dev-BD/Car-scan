# `@kurumadiag/adapter-interface`

Hardware-independent adapter, transport, lifecycle, protocol identification, request-queue, and diagnostic safety contracts for KurumaDiag (Milestone 3A).

> **No physical adapter or vehicle communication has been implemented or verified in Milestone 3A.**

## Key Modules

- `types.ts` — `DiagnosticAdapter`, `AdapterInfo` (`adapterKind: 'simulated' | 'physical' | 'unknown'`), `AdapterLifecycleState`, `AdapterError`, and Zod schemas.
- `transport.ts` — `DiagnosticTransport`, `TransportRequest`, `TransportResponse` (separating `transportSuccess` from `ecuClassification`), `TransportCapabilities`, `TransportConnectionMetadata`, and `AdapterEvent` union.
- `lifecycle.ts` — `AdapterLifecycleMachine` enforcing valid transitions across `disconnected`, `connecting`, `connected`, `initializing`, `ready`, `disconnecting`, and `error`, plus `connectionEpoch` protection against stale connections.
- `protocol.ts` — `ProtocolId`, `ProtocolIdentificationResult`, and `identifyProtocolFromProbe` with no silent CAN fallback.
- `requestQueue.ts` — `SerializedRequestQueue` guaranteeing FIFO non-overlapping wire execution, timeouts, `AbortSignal` cancellation, and disconnect/reconnect epoch isolation.
- `commandAllowlist.ts` — `validateSafeDiagnosticRequest` restricting commands to standard OBD-II read operations (`01`, `02`, `03`, `07`, `09`, `0A`) and allowing simulated-only Mode `04` exclusively on `simulated` adapters.
- `TransportBackedAdapter.ts` — Unified `DiagnosticAdapter` implementation composing transport, lifecycle, protocol identification, queue, and safety validation.

## Browser Transport Constraints (Future Milestones)

- **Web Serial**: Requires supported browser implementations, user permission via a user gesture, and a secure context; unavailable on many mobile browsers.
- **Web Bluetooth**: Requires supported browser implementations, user permission/interaction, and a secure context; limited OS/browser availability with **no iOS Safari support**.
