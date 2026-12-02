# `@kurumadiag/simulator`

In-memory simulated OBD-II transport and adapter built on `@kurumadiag/adapter-interface` (Milestone 3A).

> **No physical adapter or vehicle communication has been implemented or verified in Milestone 3A.** All exchanges are deterministic in-memory simulations.

## Architecture

- `SimulatedTransport` implements `DiagnosticTransport` and generates raw SAE J1979 hexadecimal responses (`01`, `02`, `03`, `04` simulation-only, `07`, `09`, `0A`), simulated protocol negotiation (`source: 'simulated'`, never represented as physical ECU link verification), fault injections (`injectTimeout`, `injectMalformedFrame`, `injectEcuError`, `forceConnectionFailure`, `forceInitializationFailure`, `forceProtocolUnknown`), and `simulateUnexpectedDisconnect()`.
- `SimulatedObdAdapter` extends `TransportBackedAdapter` backed by `SimulatedTransport`, so all simulated diagnostics exercise the exact same lifecycle state machine, intentionally serialized request queue, protocol status model, and safety allowlist planned for future physical transports.
