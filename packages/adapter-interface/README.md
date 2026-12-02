# `@kurumadiag/adapter-interface`

Hardware-independent adapter, transport, lifecycle, protocol identification, request-queue, and diagnostic safety contracts for KurumaDiag (Milestone 3A / 3A.1).

> **No physical adapter or vehicle communication has been implemented or verified in Milestone 3A / 3A.1.**

## Key Modules

- `types.ts` — `DiagnosticAdapter`, `AdapterInfo` (`adapterKind: 'simulated' | 'physical' | 'unknown'`), `AdapterLifecycleState`, `AdapterError`, and Zod schemas.
- `transport.ts` — `DiagnosticTransport`, `TransportRequest`, `TransportResponse` (separating `transportSuccess` from `ecuClassification`), `TransportCapabilities`, `TransportConnectionMetadata`, and `AdapterEvent` union.
- `lifecycle.ts` — `AdapterLifecycleMachine` enforcing valid transitions across `disconnected`, `connecting`, `connected`, `initializing`, `ready`, `disconnecting`, and `error`, plus `connectionEpoch` protection against stale connections.
- `protocol.ts` — `ProtocolId`, `ProtocolIdentificationResult`, `identifyPhysicalProtocol`, and `identifySimulatedProtocol` separating simulated link negotiation (`source: 'simulated'`) from physical negotiation (`source: 'transport_negotiation' | 'adapter_negotiated_metadata'`), rejecting Mode `01 00` or static capability advertisements as standalone proof of link-layer protocol, with no silent CAN fallback.
- `requestQueue.ts` — `SerializedRequestQueue` guaranteeing intentionally serialized FIFO non-overlapping wire execution (`maxConcurrentRequests = 1`), timeouts, `AbortSignal` cancellation, disconnect/reconnect epoch isolation, and safe recovery when a non-cooperative transport fails to confirm cancellation/timeout.
- `commandAllowlist.ts` — `validateSafeDiagnosticRequest` restricting commands to standard OBD-II read operations (`01`, `02`, `03`, `07`, `09`, `0A`) and allowing simulated-only Mode `04` exclusively on `simulated` adapters.
- `TransportBackedAdapter.ts` — Unified `DiagnosticAdapter` implementation composing transport, lifecycle, protocol identification, intentionally serialized queue (`requiresSerializedQueue: true`, `maxConcurrentRequests: 1`), and safety validation.

## Request Concurrency & Non-Cooperative Transport Recovery

- All diagnostic requests are **intentionally serialized** (`requiresSerializedQueue: true`, `maxConcurrentRequests: 1`) in Milestone 3A / 3A.1; parallel wire requests are not supported.
- If an in-flight transport ignores `AbortSignal` and fails to settle after cancellation or timeout, the caller promise settles immediately, no overlapping wire request is issued in the active epoch, queued callers reject cleanly after the confirmation grace window (`abortConfirmationGraceMs`), and the adapter transitions to `error` until `disconnect()` / fresh `connect()` resets the link.
- Disconnecting detaches the old connection epoch so fresh connections are never blocked and late completions from an older epoch are ignored.

## Browser Transport Constraints (Future Milestones)

- **Web Serial**: Requires supported browser implementations, user permission via a user gesture, and a secure context; unavailable on many mobile browsers.
- **Web Bluetooth**: Requires supported browser implementations, user permission/interaction, and a secure context; limited OS/browser availability with **no iOS Safari support**.
