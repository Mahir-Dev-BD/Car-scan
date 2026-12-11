# KurumaDiag — Japanese Automotive Diagnostic Platform (Milestone 3B.2)

KurumaDiag is an offline-capable Progressive Web Application (PWA) and modular TypeScript workspace for OBD-II automotive diagnostics and vehicle compatibility intelligence, targeting Japanese domestic (`JDM`), Bangladeshi reconditioned import (`BD_IMPORT`), and international export (`GLOBAL`) vehicles.

> **Important Scope & Simulation Notice**
> - **No physical adapter, ESP32 firmware, or physical vehicle communication has been implemented or verified.**
> - All diagnostic exchanges, ECU responses, DTCs, freeze-frame snapshots, protocol identifications, and seeded vehicle fixtures remain **simulated** in-memory via `SimulatedTransport` / `SimulatedObdAdapter` and the software-only `MockEsp32Transport` / `MockEsp32Adapter`.
> - Physical Web Serial hardware drivers, WebSocket Wi-Fi network drivers, Web Bluetooth drivers, ESP32 firmware, OEM proprietary protocols, UDS write routines, and AI fault diagnosis are **not** implemented.
> - Sample vehicle profiles are development fixtures (`simulated_example`) or user-entered unverified profiles (`unverified`) and do **not** represent verified real-world compatibility claims.

## Architecture

Diagnostic execution flows through a hardware-independent adapter and transport pipeline:

```text
Diagnostic Runner (src/services/diagnosticRunner.ts)
  → DiagnosticAdapter / TransportBackedAdapter (@kurumadiag/adapter-interface)
  → Safety Allowlist + SerializedRequestQueue + AdapterLifecycleMachine
  → DiagnosticTransport (@kurumadiag/adapter-interface)
  → SimulatedTransport (@kurumadiag/simulator) [or future physical Web Serial / Web BLE / Bridge transport]
```

### Packages

- `src/` — React 19 + TypeScript + Vite + Tailwind CSS v4 + Zustand + TanStack Query + Dexie v3 (IndexedDB) + Apache ECharts + Workbox PWA frontend, including Vehicle Discovery (`My Garage`), Compatibility Detail (`/garage/:id`), and live lifecycle/protocol state indicators.
- `packages/adapter-interface` — Hardware-independent `DiagnosticTransport` and `DiagnosticAdapter` contracts, `TransportBackedAdapter`, 7-state `AdapterLifecycleMachine`, FIFO `SerializedRequestQueue` with epoch isolation and `AbortSignal` cancellation, explicit `ProtocolIdentificationResult` probes, Zod schemas, and read-only OBD-II command safety allowlisting.
- `packages/simulator` — `SimulatedTransport` / `SimulatedObdAdapter` plus `MockEsp32Transport` / `MockEsp32Adapter` (software-only ESP32 bridge simulation exercising the versioned ESP32 JSON protocol, framing decoders, correlation, expiration, and deterministic failure scenarios) with vehicle physics, fault injection, unexpected disconnect simulation, and simulation-only Mode `04` clearing.
- `packages/diagnostic-core` — Raw hex frame validation, SAE J1979 Mode `01`/`02`/`03`/`07`/`0A`/`09` decoders, structured PID `01` monitor readiness decoder, ISO 3779 VIN vs non-standard identifier validation, protocol-aware DTC decoding without implicit CAN assumptions, and Zod schemas.
- `packages/vehicle-data` — Normalized vehicle intelligence model separating Manufacturers (all 9 Japanese brands), Models, Generations, Model-Year Ranges, Market Variants (`JDM`, `BD_IMPORT`, `GLOBAL`), Engine/Transmission/ECU Configurations, Diagnostic Capability Profiles, and Compatibility Evidence provenance.
- `backend/` — Minimal FastAPI + Pydantic + PostgreSQL session scaffold (`GET /api/health`).

## Adapter Lifecycle State Machine

`AdapterLifecycleMachine` enforces explicit state transitions and connection-epoch isolation (`connectionEpoch`) so stale connection attempts cannot overwrite newer connections:

```text
disconnected → connecting → connected → initializing → ready → disconnecting → disconnected
                     ↘          ↘            ↘           ↘            ↘
                                              error ──────────────────→ connecting / disconnecting / disconnected
```

- Requests are blocked whenever lifecycle state is not `ready`.
- Duplicate `connect()` calls while connecting, initializing, ready, or disconnecting are rejected with `INVALID_TRANSITION`.
- All requests are **intentionally serialized** (`requiresSerializedQueue: true`, `maxConcurrentRequests: 1`) through `SerializedRequestQueue`; parallel wire requests are not supported.
- Pending and queued requests are aborted immediately with `DISCONNECTED_DURING_REQUEST` on explicit disconnect or unexpected transport drop.
- If an in-flight transport ignores `AbortSignal` and fails to settle after cancellation or timeout, caller promises settle immediately, overlapping physical wire requests remain blocked, the adapter transitions safely to `error` after the confirmation grace window, and disconnecting/reconnecting unblocks fresh connections while discarding stale old-epoch completions.
- Transport-level failures (`TIMEOUT`, `CANCELLED`, `NOT_CONNECTED`, `DISCONNECTED_DURING_REQUEST`, `TRANSPORT_ERROR`) remain strictly separated from valid communication exchanges that return ECU negative responses (`7F ...`) or malformed ECU frames.

## Protocol Identification

`ProtocolIdentificationResult` represents:

- `ISO 15765-4 CAN (11-bit, 500 kbps)`
- `ISO 15765-4 CAN (29-bit, 500 kbps)`
- `ISO 15765-4 CAN (11-bit, 250 kbps)`
- `ISO 15765-4 CAN (29-bit, 250 kbps)`
- `ISO 9141-2`
- `ISO 14230-4 KWP2000`
- `Unknown`
- `Unsupported`

Protocol identification strictly separates provenance:
- **Simulated** (`source: 'simulated'`): `SimulatedTransport` explicitly simulates a negotiated link protocol and never claims it was independently verified by an ECU exchange.
- **Physical** (`source: 'transport_negotiation' | 'adapter_negotiated_metadata'`): Future physical drivers must rely on actual transport bus negotiation or trustworthy adapter-reported negotiated protocol metadata—never static adapter capabilities (`adapter_capability`) or a bare Mode `01 00` response alone.
- Failed, timed-out, or unrecognized probes preserve `Unknown` or `Unsupported` and never silently fall back to CAN.

## Safety & Read-Only Constraints

`validateSafeDiagnosticRequest` enforces a strict allowlist of standard SAE J1979 OBD-II requests (`01`, `02`, `03`, `07`, `09`, `0A`) and rejects arbitrary raw commands, AT injections, UDS write routines, security access, and raw CAN frames. Mode `04` DTC clearing is strictly restricted to adapters whose metadata declares `adapterKind: 'simulated'` and `isSimulated: true`.

## Future Browser Hardware Transport Constraints

The transport contract is designed to accommodate future Web Serial, Web Bluetooth, and external bridge transports without changing `diagnosticRunner.ts`:

- **Web Serial** (future): Requires supported Chromium-based desktop browser implementations, explicit user permission via a user-initiated gesture, and a secure HTTPS context in deployment; it is not universally available across browsers or mobile platforms.
- **Web Bluetooth** (future): Requires supported browser implementations, explicit user permission and user interaction, and a secure HTTPS context; browser and OS support is limited, and **iOS Safari is not supported**.

## What Is Simulated vs Physically Tested

- **Simulated & unit-tested**: Transport lifecycle transitions, serialized FIFO request queueing, cancellation, timeouts, disconnect-while-pending, unexpected disconnect recovery, protocol identification probes (including unknown/unsupported states), safety command allowlist enforcement, ESP32 communication protocol v1.0.0 schemas/framing/session correlation contracts, software-only `MockEsp32Transport` protocol flow and failure scenarios, raw-hex OBD-II decoders, IndexedDB persistence, and simulator scenarios.
- **Not implemented or tested**: Any physical OBD-II adapter, ESP32 firmware, TWAI/CAN transceiver, K-Line hardware, browser Web Serial/WebSocket/Web Bluetooth I/O, or real vehicle ECU communication.

## Hardware & Adapter Architecture Documentation (Milestones 3B.1 – 3C.1)

- [`docs/commercial-adapter-architecture.md`](./docs/commercial-adapter-architecture.md) — Milestone 3C.1 commercial OBD-II adapter evaluation (ELM327, STN, OBDLink, vLinker, USB, J2534/Pro, OEM), vendor-independent `DiagnosticTransport` integration design, multi-ECU full-system diagnostic architecture, PWA connectivity analysis, and Phase 1–6 roadmap (architecture & research only; no physical drivers implemented).
- [`docs/esp32-communication-protocol.md`](./docs/esp32-communication-protocol.md) — Versioned ESP32 JSON communication protocol specification (`packages/adapter-interface/src/esp32/`) and software-only `MockEsp32Transport` / `MockEsp32Adapter` bridge (`packages/simulator/src/MockEsp32Transport.ts`). You can switch between `Simulated ELM327 Adapter` and `Mock ESP32 Bridge Adapter (Simulated)` in the Dashboard or Diagnostics pages.
- [`docs/esp32-firmware-and-hardware-architecture.md`](./docs/esp32-firmware-and-hardware-architecture.md) — Historical Milestone 3B.3 ESP32 hardware and firmware architecture specification (preserved for reference; no firmware or hardware drivers implemented).

## Prerequisites & Package Manager

This repository uses **`bun`** (`bun.lock` is committed at the repository root). Avoid generating `package-lock.json` or `pnpm-lock.yaml` so the lockfile stays consistent.

- Bun `>= 1.1`
- Python `>= 3.11` (optional, only if running the `backend/` FastAPI scaffold)

## Installation & Running

```bash
bun install --frozen-lockfile
bun run dev
bun run test
bun run lint
bun run build
```

## Backend Scaffold (Optional)

See [`backend/README.md`](./backend/README.md) for FastAPI setup and running `uvicorn app.main:app --reload --port 8000`.
