# KurumaDiag — ESP32 Communication Protocol Specification (v1.0.0)

> **Milestone 3B.1 & 3B.2 Status & Scope Notice**
> - **No physical ESP32 firmware, CAN/K-Line physical drivers, Web Serial hardware I/O, WebSocket network I/O, or physical vehicle tests have been implemented or executed.**
> - `packages/adapter-interface/src/esp32/` defines the versioned, hardware-independent JSON communication contract (`v1.0.0`).
> - `packages/simulator/src/MockEsp32Transport.ts` and `MockEsp32Adapter.ts` implement a **software-only** Mock ESP32 Transport that exercises this JSON protocol contract in memory for development and automated testing.

---

## 1. Architecture & System Boundary

KurumaDiag separates diagnostic intelligence from adapter transport hardware:

```text
Browser PWA (KurumaDiag)
  → DiagnosticAdapter / TransportBackedAdapter (@kurumadiag/adapter-interface)
  → ESP32 Communication Protocol Contract (this specification)
  → ESP32 Communication Transport (future Web Serial USB or WebSocket Wi-Fi)
  → ESP32 Firmware (future)
  → External CAN / K-Line Transceiver & Protection Circuitry
  → Vehicle ECU
```

### Responsibility Split

- **Future ESP32 Firmware Responsibilities (Transport Only)**:
  - Transport allowlisted OBD-II diagnostic requests over the physical bus.
  - Manage the physical CAN (TWAI + external transceiver) or K-Line interface and ISO-TP / ISO 9141-2 / KWP2000 framing.
  - Return raw ECU response bytes/hex, ECU source address, timing, and transport status.
  - Report hardware capabilities, link lifecycle, cancellation confirmation, and **truthful protocol identification provenance**.
- **KurumaDiag Responsibilities (All Diagnostic Intelligence)**:
  - SAE J1979 service/PID definitions and engineering unit decoding.
  - Protocol-aware DTC parsing, Mode 09 VIN/CALID validation, and freeze-frame interpretation.
  - Vehicle catalog intelligence, compatibility evidence provenance, IndexedDB persistence, and UI.
  - Diagnostic request safety allowlisting and write-operation blocking.

The ESP32 firmware **must never** decode PIDs, substitute catalog sample values, parse DTC descriptions, or synthesize protocol verification claims from static capability tables.

---

## 2. Protocol Version & Semver Negotiation

- **Current Specification Version**: `1.0.0` (`ESP32_PROTOCOL_VERSION = "1.0.0"`)
- **Supported Versions**: `["1.0.0"]`
- **Versioning Rules**:
  - **MAJOR** (`X.0.0`): Breaking envelope changes, removed/renamed message types, incompatible safety or provenance semantics.
  - **MINOR** (`1.X.0`): Backward-compatible additions (new optional fields or additive message types).
  - **PATCH** (`1.0.X`): Clarifications or strict validation refinements without wire format breaks.
- Every envelope carries a strict semantic version string in `protocolVersion`.
- Negotiation starts with the host sending `hello` listing `preferredProtocolVersions` under a unique handshake `correlationId`.
  - If a mutually supported version exists, the adapter replies with `hello_ack` **followed in order by** `protocol_version_supported`, both carrying the **exact same handshake `correlationId`**.
  - The handshake only transitions to `handshake_complete` after both `hello_ack` and `protocol_version_supported` succeed with matching `correlationId`, a version advertised in `supportedProtocolVersions`, and envelope `protocolVersion` consistency. Unsolicited, duplicate, stale, out-of-order, or mismatched handshake messages are rejected.
  - If no compatible version exists, the adapter replies with `protocol_version_unsupported` carrying `error.code = "UNSUPPORTED_PROTOCOL_VERSION"` and the handshake fails (`HANDSHAKE_FAILED`).
- Unknown fields are rejected at every envelope and payload level (`.strictObject()`).
- Pending control operations (`hello`, `get_adapter_info`, `get_capabilities`, `connect`, `disconnect`, `heartbeat`, `status_request`) carry deterministic deadlines (`expirePendingOperations`) so abandoned requests are removed and late responses for expired correlations are rejected with `REQUEST_TIMEOUT`.

---

## 3. Standard Message Envelope

Every JSON message exchanged between KurumaDiag and the ESP32 adapter uses this envelope:

```json
{
  "protocolVersion": "1.0.0",
  "type": "diagnostic_request",
  "messageId": "diag-1",
  "correlationId": "diag-1",
  "timestamp": "2026-12-02T12:00:00.000Z",
  "payload": {},
  "error": {}
}
```

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `protocolVersion` | `string` (semver) | Yes | Protocol version of this message (`"1.0.0"`). |
| `type` | `Esp32MessageType` | Yes | Discriminator identifying one of the 24 message types. |
| `messageId` | `string` (`1..64` safe chars) | Yes | Unique per-message identifier (`[A-Za-z0-9_.:-]+`). |
| `correlationId` | `string` (`1..64` safe chars) | Conditional | **Required** on all request, response, cancel, timeout, and handshake messages to bind replies deterministically. Optional only on unsolicited `disconnected`, `connection_error`, `status_update`, and `error`. |
| `timestamp` | `string` (ISO-8601 + offset) | Yes | Timestamp when the message was emitted. |
| `payload` | `object` | Yes | Strictly typed payload specific to `type`. |
| `error` | `Esp32ProtocolError` | Conditional | Required on error/timeout/unsupported messages; optional on `diagnostic_response` (required when `transportStatus !== "ok"` or `diagnosticStatus === "negative_ecu"`). |

- Default maximum serialized envelope size: **16,384 bytes (`16 KiB`)** (`ESP32_DEFAULT_MAX_MESSAGE_BYTES`), configurable within `512..65,536` bytes.

---

## 4. Complete Message Type Reference (24 Types)

### 4.1 Handshake & Version Negotiation

| Type | Direction | `correlationId` | Payload & Purpose |
| --- | --- | --- | --- |
| `hello` | Host → ESP32 | Required | Initiates session (`clientName`, `clientVersion`, `preferredProtocolVersions`, `transportChannel`). |
| `hello_ack` | ESP32 → Host | Required | Confirms adapter identity (`adapterId`, `adapterName`, `adapterKind`, `firmwareVersion`, `negotiatedProtocolVersion`, `supportedProtocolVersions`, `maxMessageBytes`). |
| `protocol_version_supported` | ESP32 → Host | Required | Explicit version confirmation (`selectedVersion`, `supportedVersions`). |
| `protocol_version_unsupported` | ESP32 → Host | Required | Rejects incompatible handshake (`requestedVersions`, `supportedVersions`, `reason`) with `error.code = "UNSUPPORTED_PROTOCOL_VERSION"`. |

### 4.2 Adapter Info & Capabilities

| Type | Direction | `correlationId` | Payload & Purpose |
| --- | --- | --- | --- |
| `get_adapter_info` | Host → ESP32 | Required | Requests static identity, firmware version, lifecycle state, and current protocol state (`{}`). |
| `adapter_info` | ESP32 → Host | Required | Returns identity (`adapterId`, `adapterName`, `adapterKind`, `firmwareVersion`, `hardwareRevision`, `transportChannel`, `lifecycleState`, `protocolState`, `isSimulated`). |
| `get_capabilities` | Host → ESP32 | Required | Requests hardware capabilities and protocol state (`{}`). |
| `capabilities` | ESP32 → Host | Required | Returns `Esp32HardwareCapabilities` + `Esp32ProtocolState` (see Section 9). |

### 4.3 Connection & Link Lifecycle

| Type | Direction | `correlationId` | Payload & Purpose |
| --- | --- | --- | --- |
| `connect` | Host → ESP32 | Required | Requests vehicle bus link initialization (`preferredProtocol?`, `timeoutMs?`, `requirePhysicalVerification?`). |
| `connected` | ESP32 → Host | Required | Confirms bus link active (`connectionEpoch`, `transportChannel`, `lifecycleState`, `protocolState`). |
| `disconnect` | Host → ESP32 | Required | Requests orderly teardown of vehicle bus link (`reason?`). |
| `disconnected` | ESP32 → Host | Optional | Confirms or notifies link teardown (`connectionEpoch`, `reason`, `expected`). Aborts any pending request with `ADAPTER_DISCONNECTED`. |
| `connection_error` | ESP32 → Host | Optional | Unsolicited or connection-level failure (`connectionEpoch`, `recoverable`, `lifecycleState`) with required `error`. |

### 4.4 Diagnostic Execution & Cancellation

| Type | Direction | `correlationId` | Payload & Purpose |
| --- | --- | --- | --- |
| `diagnostic_request` | Host → ESP32 | Required | Sends one allowlisted OBD-II request (`requestId === correlationId`, `mode`, `pid?`, `frameNumber?`, `rawBytes`, `rawHex`, `targetEcuAddress?`, `timeoutMs`, `protocolConstraints?`). Single in-flight request only (`maxConcurrentRequests = 1`). |
| `diagnostic_response` | ESP32 → Host | Required | Returns raw ECU bytes and outcome (`requestId === correlationId`, `rawHex`, `rawBytes`, `ecuSourceAddress?`, `durationMs`, `transportStatus`, `diagnosticStatus`, `dataQuality`, `protocolState`, optional `error`). |
| `diagnostic_cancel` | Host → ESP32 | Required | Requests cancellation of `targetRequestId` (`targetRequestId`, `reason?`). |
| `diagnostic_cancelled` | ESP32 → Host | Required | Confirms cancellation outcome (`targetRequestId`, `cancelled`, `wireStopped`, `reason`). |

### 4.5 Status & Health

| Type | Direction | `correlationId` | Payload & Purpose |
| --- | --- | --- | --- |
| `status_request` | Host → ESP32 | Required | Polls current lifecycle, epoch, queue depth, active request ID, and protocol state (`includeProtocolState?`). |
| `status_update` | ESP32 → Host | Optional | Reply to `status_request` or unsolicited status telemetry (`lifecycleState`, `connectionEpoch`, `activeRequestId`, `queueDepth`, `uptimeMs`, `protocolState`). |
| `heartbeat` | Host → ESP32 | Required | Link liveness ping (`sequence`). |
| `heartbeat_ack` | ESP32 → Host | Required | Liveness reply (`sequence`, `lifecycleState`, `uptimeMs`). |

### 4.6 Protocol & Operational Errors

| Type | Direction | `correlationId` | Payload & Purpose |
| --- | --- | --- | --- |
| `error` | ESP32 → Host | Optional | General protocol, framing, or internal error (`relatedMessageId?`, `relatedType?`) with required `error`. |
| `request_timeout` | ESP32 → Host | Required | Explicit request timeout notification (`requestId === correlationId`, `timeoutMs`, `elapsedMs`) with `error.code = "REQUEST_TIMEOUT"`. |
| `unsupported_operation` | ESP32 → Host | Required | Explicit rejection of disallowed/unsupported command (`requestedCommand`, `reason`) with `error.code = "UNSUPPORTED_OPERATION"`. |

---

## 5. Realistic Exchange Examples

### 5.1 Handshake

Host → ESP32:
```json
{
  "protocolVersion": "1.0.0",
  "type": "hello",
  "messageId": "hello-1",
  "correlationId": "hello-1",
  "timestamp": "2026-12-02T12:00:00.000Z",
  "payload": {
    "clientName": "KurumaDiag",
    "clientVersion": "0.1.0",
    "preferredProtocolVersions": ["1.0.0"],
    "transportChannel": "web_serial"
  }
}
```

ESP32 → Host:
```json
{
  "protocolVersion": "1.0.0",
  "type": "hello_ack",
  "messageId": "hello-1-ack",
  "correlationId": "hello-1",
  "timestamp": "2026-12-02T12:00:00.015Z",
  "payload": {
    "adapterId": "esp32-obd-01",
    "adapterName": "KurumaDiag ESP32 Bridge",
    "adapterKind": "physical",
    "firmwareVersion": "1.0.0-spec",
    "negotiatedProtocolVersion": "1.0.0",
    "supportedProtocolVersions": ["1.0.0"],
    "maxMessageBytes": 16384
  }
}
```

### 5.2 CAN Mode 01 PID 0C (Engine RPM)

Host → ESP32:
```json
{
  "protocolVersion": "1.0.0",
  "type": "diagnostic_request",
  "messageId": "diag-4",
  "correlationId": "diag-4",
  "timestamp": "2026-12-02T12:00:01.000Z",
  "payload": {
    "requestId": "diag-4",
    "mode": "01",
    "pid": "0C",
    "rawBytes": [1, 12],
    "rawHex": "01 0C",
    "targetEcuAddress": "7DF",
    "timeoutMs": 2000
  }
}
```

ESP32 → Host:
```json
{
  "protocolVersion": "1.0.0",
  "type": "diagnostic_response",
  "messageId": "resp-4",
  "correlationId": "diag-4",
  "timestamp": "2026-12-02T12:00:01.028Z",
  "payload": {
    "requestId": "diag-4",
    "rawHex": "41 0C 0B B8",
    "rawBytes": [65, 12, 11, 184],
    "ecuSourceAddress": "7E8",
    "durationMs": 28,
    "transportStatus": "ok",
    "diagnosticStatus": "ok",
    "dataQuality": "valid",
    "protocolState": {
      "hardwareCapabilities": ["iso_15765_4_can_11bit_500kbps", "iso_9141_2"],
      "configuredProtocol": "iso_15765_4_can_11bit_500kbps",
      "activeProtocol": "iso_15765_4_can_11bit_500kbps",
      "protocolSource": "physical_communication",
      "verificationStatus": "physically_verified",
      "verifiedAt": "2026-12-02T12:00:00.250Z"
    }
  }
}
```

### 5.3 Valid ECU Negative Response (`7F 01 12`) vs Transport Failure

An ECU negative response proves the physical bus exchange succeeded; it **must not** be reported as `HARDWARE_COMMUNICATION_FAILURE` or `timeout`:

```json
{
  "protocolVersion": "1.0.0",
  "type": "diagnostic_response",
  "messageId": "resp-5",
  "correlationId": "diag-5",
  "timestamp": "2026-12-02T12:00:02.020Z",
  "payload": {
    "requestId": "diag-5",
    "rawHex": "7F 01 12",
    "rawBytes": [127, 1, 18],
    "ecuSourceAddress": "7E8",
    "durationMs": 20,
    "transportStatus": "ok",
    "diagnosticStatus": "negative_ecu",
    "dataQuality": "ecu_error",
    "protocolState": {
      "hardwareCapabilities": ["iso_15765_4_can_11bit_500kbps"],
      "configuredProtocol": "iso_15765_4_can_11bit_500kbps",
      "activeProtocol": "iso_15765_4_can_11bit_500kbps",
      "protocolSource": "physical_communication",
      "verificationStatus": "physically_verified"
    }
  },
  "error": {
    "code": "ECU_NEGATIVE_RESPONSE",
    "category": "ecu",
    "message": "ECU returned negative response 7F 01 12 (subfunctionNotSupported).",
    "recoverable": true,
    "retryable": false
  }
}
```

### 5.4 Timeout & Cancellation

Timeout (`request_timeout`):
```json
{
  "protocolVersion": "1.0.0",
  "type": "request_timeout",
  "messageId": "to-6",
  "correlationId": "diag-6",
  "timestamp": "2026-12-02T12:00:05.000Z",
  "payload": {
    "requestId": "diag-6",
    "timeoutMs": 2000,
    "elapsedMs": 2002
  },
  "error": {
    "code": "REQUEST_TIMEOUT",
    "category": "transport",
    "message": "No ECU response received within 2000ms.",
    "recoverable": true,
    "retryable": true
  }
}
```

Cancellation (`diagnostic_cancel` → `diagnostic_cancelled`):
```json
{
  "protocolVersion": "1.0.0",
  "type": "diagnostic_cancelled",
  "messageId": "canc-ack-7",
  "correlationId": "diag-7",
  "timestamp": "2026-12-02T12:00:06.050Z",
  "payload": {
    "targetRequestId": "diag-7",
    "cancelled": true,
    "wireStopped": true,
    "reason": "Cancelled by caller before bus transmission completed."
  }
}
```

---

## 6. Error Model (12 Typed Codes)

| Code | Category | Recoverable | Retryable | Meaning |
| --- | --- | --- | --- | --- |
| `INVALID_MESSAGE` | `validation` | Yes | No | Malformed JSON, oversized frame, missing `correlationId`, or schema violation. |
| `UNSUPPORTED_PROTOCOL_VERSION` | `protocol` | No | No | Incompatible `protocolVersion` during handshake or message parsing. |
| `HANDSHAKE_FAILED` | `protocol` | No | No | Peer failed `hello` / `hello_ack` negotiation. |
| `REQUEST_TIMEOUT` | `transport` | Yes | Yes | Vehicle ECU did not answer before `timeoutMs`. |
| `REQUEST_CANCELLED` | `transport` | Yes | No | Request aborted via `diagnostic_cancel`. |
| `ADAPTER_DISCONNECTED` | `lifecycle` | Yes | Yes | Serial/Wi-Fi/bus link disconnected while idle or in flight. |
| `ADAPTER_BUSY` | `lifecycle` | Yes | Yes | Overlapping request rejected while single-flight slot is occupied. |
| `UNSUPPORTED_OPERATION` | `safety` | Yes | No | Safety policy or hardware capability rejected requested mode/PID/address. |
| `ECU_NEGATIVE_RESPONSE` | `ecu` | Yes | No | Bus exchange succeeded (`transportStatus: "ok"`), ECU returned `7F ...`. |
| `MALFORMED_ECU_RESPONSE` | `validation` | Yes | Yes | ECU frame failed framing/length integrity checks. |
| `HARDWARE_COMMUNICATION_FAILURE` | `hardware` | Yes | Yes | Bus-off, transceiver fault, K-Line init failure, or link-layer I/O failure. |
| `INTERNAL_ADAPTER_FAILURE` | `hardware` | No | No | Unrecoverable firmware fault inside adapter bridge. |

Error `details` fields automatically strip secret-like keys (`password`, `ssid`, `psk`, `token`, `secret`, `apiKey`, `stack`) so credentials or stack traces are never logged or serialized.

---

## 7. WebSocket over Wi-Fi Framing Specification

- **Frame Mapping**: **One UTF-8 JSON protocol envelope per WebSocket text frame.**
  - Multiple JSON envelopes MUST NOT be concatenated into one WebSocket frame.
  - NDJSON delimiters are unnecessary inside WebSocket frames (`encodeWebSocketJsonFrame` / `decodeWebSocketJsonFrame`).
- **Size Limits**: Maximum `16,384` bytes by default (`65,536` absolute cap); oversized frames fail with `INVALID_MESSAGE`.
- **Network & Security Considerations**:
  - Use authenticated local AP or station mode without embedding Wi-Fi SSIDs/PSKs in diagnostic logs or protocol error payloads.
  - Validate `Origin` and bind carefully on local endpoints; note mixed-content restrictions when an HTTPS-hosted PWA connects to non-TLS `ws://` local IP addresses (requiring `wss://` or loopback `ws://localhost` depending on browser policy).
  - Unexpected WebSocket `close` / `error` must immediately abort pending requests with `ADAPTER_DISCONNECTED`.

---

## 8. Web Serial over USB Framing Specification

- **Frame Mapping**: **Newline-delimited UTF-8 JSON (`\n`, LF)** (`\r\n` tolerated on decode).
- **Stream Buffering (`SerialJsonFrameDecoder`)**:
  - Serial USB chunks arrive in arbitrary byte lengths; partial JSON lines MUST be buffered across `ReadableStream` reads until `\n` arrives.
  - Single reads containing multiple `\n`-delimited lines MUST emit every complete envelope in FIFO order.
  - UTF-8 multi-byte characters split across chunk boundaries are decoded using streaming `TextDecoder` with `fatal: true`.
  - **Strict UTF-8 Rejection & Recovery**: Invalid or truncated UTF-8 byte sequences MUST be rejected with `INVALID_MESSAGE` (never silently replaced with `U+FFFD`), discarding bytes to the next `\n` boundary and recovering cleanly for subsequent valid frames. `reset()` and `flush()` clear all partial line and UTF-8 decoder state between connections.
  - **Memory DoS Protection**: If buffered bytes without `\n` exceed `maxMessageBytes`, the decoder emits `INVALID_MESSAGE`, discards bytes until the next `\n`, and recovers cleanly for subsequent valid messages.
- **Browser Compatibility & Operational Constraints**:
  - **Requires a Chromium-based desktop browser** with Web Serial API support (`navigator.serial`), served over **HTTPS** (or `localhost`), and requires an **explicit user gesture** to grant port access.
  - **iOS Safari does NOT support Web Serial or Web Bluetooth.**
  - Physical USB unplug or stream termination must immediately transition the session to `disconnected` and fail any active request with `ADAPTER_DISCONNECTED`.

---

## 9. Security, Safety & Electrical Hardware Requirements

### 9.1 Software Command Safety Rules

- **Strict SAE J1979 Read Allowlist**: Only standard modes `01`, `02` (frame `0` only), `03`, `07`, `09` (`00`, `02`, `04`), and `0A` are permitted on physical adapters.
- **Mode `04` (Clear DTCs) Strictly Blocked on Physical Hardware**: `Mode 04` is allowed **only** when `adapterKind === "simulated" && isSimulated === true`. Any `Mode 04` request targeting a physical ESP32 adapter—even inside a manually constructed valid JSON envelope—is rejected with `UNSUPPORTED_OPERATION` / `COMMAND_REJECTED` via mandatory context-aware validation (`validateIncomingEsp32DiagnosticRequest`).
- **Independent Firmware Enforcement Required**: Future ESP32 firmware MUST **independently** validate every incoming `diagnostic_request` (mode, PID, frameNumber/subfunction, `rawBytes` vs `rawHex`, `targetEcuAddress`, and Mode `04` prohibition) against the same KurumaDiag safety allowlist **before transmitting any frame onto the vehicle CAN or K-Line bus**—host-side validation alone is never trusted as the sole safety barrier.
- **Target Address Allowlist**: Only standard OBD-II functional/ECM/TCM addresses (`7DF`, `7E0`–`7E7`, `18DB33F1`, `18DAxxF1`, `33`, `10`, `18`) are permitted.
- **Explicitly Prohibited Operations**:
  - No raw AT / ELM327 command passthrough (`ATZ`, `ATSP`, etc.).
  - No arbitrary raw CAN frame injection.
  - No UDS write/control services (`2E`, `27`, `10`, `31`, `34`, `36`, `37`).
  - No ECU programming/flashing, security access, immobilizer commands, or actuator/output tests.
  - No OTA firmware update transport over this diagnostic protocol.

### 9.2 Physical Hardware Safety Notice

**An ESP32 microcontroller alone is NEVER complete or safe to connect directly to a vehicle OBD-II port.** Future hardware designs connecting to a real vehicle MUST include:

1. **External CAN Transceiver**: The ESP32 TWAI controller outputs logic-level TX/RX only and requires an external CAN transceiver (e.g., `SN65HVD230`, `TJA1050`, or `MCP2551`) to drive differential `CAN_H` / `CAN_L`.
2. **Automotive Electrical & Transient Protection**: Load-dump surge suppression, ESD protection, reverse-polarity protection, and 12V/24V automotive power regulation/isolation (OBD-II Pin 16 carries battery voltage with automotive switching transients).
3. **Dedicated K-Line Interface Circuitry (if ISO 9141-2 / KWP2000 is supported)**: 12V-tolerant bidirectional K-Line (and optional L-Line) level-shifting / comparator transceiver hardware; otherwise `klineHardwareAvailable` MUST be `false`.

---

## 10. Hardware Capability & Protocol Provenance Reporting

`capabilities` and `diagnostic_response` messages strictly separate five fields in `Esp32ProtocolState`:

| Field | Meaning |
| --- | --- |
| `hardwareCapabilities` | Protocols supported electrically by firmware + transceiver hardware. |
| `configuredProtocol` | Target protocol requested/configured (or `unknown`). |
| `activeProtocol` | Protocol currently active on the link (or `unknown` / `unsupported`). |
| `protocolSource` | Provenance: `hardware_capability`, `configured`, `physical_communication`, `simulated_mock`, or `unverified`. |
| `verificationStatus` | `unverified`, `physically_verified`, `simulated`, or `failed`. |

### Provenance Enforcement

- `isEsp32ProtocolPhysicallyVerified(state)` returns `true` **only** when:
  - `protocolSource === "physical_communication"`, AND
  - `verificationStatus === "physically_verified"`, AND
  - `activeProtocol` is a concrete protocol (`not "unknown"` and `not "unsupported"`).
- Schema validation (`.superRefine()`) rejects contradictory metadata (for example, claiming `verificationStatus: "physically_verified"` when `protocolSource` is `"hardware_capability"`, `"configured"`, `"simulated_mock"`, or `"unverified"`).
- Advertised `hardwareCapabilities` alone NEVER satisfy physical protocol identification.

---

## 11. Future Firmware Implementation Requirements

When ESP32 firmware is implemented in a future milestone, it must:

1. Enforce `maxConcurrentRequests: 1` (reject overlapping `diagnostic_request` messages with `ADAPTER_BUSY`).
2. Enforce `diagnostic_cancel` preemption and confirm `wireStopped` accurately via `diagnostic_cancelled`.
3. Enforce firmware-level allowlisting matching KurumaDiag's SAE J1979 read-only rules before transmitting onto CAN/K-Line.
4. Preserve raw ECU bytes verbatim without decoding or substituting catalog values.
5. Report `transceiverPresent`, `canSupported`, `klineHardwareAvailable`, and `electricalProtectionDeclared` honestly.

For the full Milestone 3B.3 hardware architecture, MCU/transceiver evaluation, automotive power protection, 17-module ESP-IDF firmware design, and connectivity analysis, see [`docs/esp32-firmware-and-hardware-architecture.md`](./esp32-firmware-and-hardware-architecture.md).

---

## 12. Compatibility & Testing Status

- **Tested in Milestone 3B.1 & 3B.2**:
  - Schema validation for all 24 message types, semver handshake negotiation (`supported` and `unsupported`), strict handshake correlation, correlation tracking (duplicate/out-of-order/unknown/expired detection), cancellation, timeout, disconnect/reconnect recovery, Web Serial NDJSON & WebSocket framing (including strict UTF-8 rejection and recovery), Mode `04` physical rejection, raw/UDS/address safety blocking, capability vs physical provenance checks, negative ECU response vs transport failure separation.
  - Full `MockEsp32Transport` + `MockEsp32Adapter` (`TransportBackedAdapter`) end-to-end protocol exercise, expiration scheduler lifecycle and cleanup, deterministic failure scenarios, and `diagnosticRunner` + IndexedDB session persistence (`adapterKind: 'simulated'`).
- **Not Implemented or Tested**: Physical ESP32 firmware, TWAI/CAN transceiver I/O, K-Line hardware I/O, browser Web Serial hardware drivers, browser WebSocket Wi-Fi drivers, or live vehicle ECU testing.

---

## 13. Mock ESP32 Transport (Milestone 3B.2 — Software-Only)

`MockEsp32Transport` and `MockEsp32Adapter` (`packages/simulator/src/MockEsp32Transport.ts` and `MockEsp32Adapter.ts`) provide a software-only mock adapter bridge that integrates with `DiagnosticTransport` and `TransportBackedAdapter`.

### 13.1 How It Works

1. **Full Protocol Enforcement (No Bypass)**:
   - Every host message (`hello`, `get_adapter_info`, `get_capabilities`, `connect`, `status_request`, `heartbeat`, `diagnostic_request`, `diagnostic_cancel`, `disconnect`) is created via `Esp32ProtocolSession`, serialized via `encodeSerialJsonFrame` (or `encodeWebSocketJsonFrame`), decoded by a `SerialJsonFrameDecoder` (or `decodeWebSocketJsonFrame`), and validated by `parseEsp32Envelope` + `validateIncomingEsp32DiagnosticRequest`.
   - Raw SAE J1979 OBD-II hex generation (`01`, `02`, `03`, `07`, `09`, `0A`, and simulated-only `04`) is delegated inside the simulated ESP32 peer to `SimulatedTransport` and wrapped back into `diagnostic_response` envelopes.
   - `MockEsp32Transport` runs a single active expiration scheduler (`expirationCheckIntervalMs`, calling `Esp32ProtocolSession.expirePendingOperations()`) while active, and cleans up all timers, listeners, and pending promises on `disconnect()` and `dispose()`.
2. **Simulated Identity & Provenance**:
   - Always reports `adapterKind: 'simulated'`, `isSimulated: true`, `electricalProtectionDeclared: false`, `protocolSource: 'simulated_mock'`, and `verificationStatus: 'simulated'` (or `'unverified'` when protocol unknown).
   - Never sets `isPhysicalProtocolVerified` or `isEsp32ProtocolPhysicallyVerified` to `true`, and never claims physical ESP32 or vehicle compatibility.
3. **Selecting in UI & Tests**:
   - **UI**: Use the **Development Adapter (Simulated)** selector in the Dashboard or Diagnostics page to switch between `Simulated ELM327 Adapter` and `Mock ESP32 Bridge Adapter (Simulated)`. Connection progress surfaces `Connecting...`, `Handshaking...`, `Discovering capabilities...`, `Ready`, `Disconnecting...`, and `Error`.
   - **Tests**: Instantiate `new MockEsp32Transport({ vehicleProfile, ... })` or `new MockEsp32Adapter({ vehicleProfile, ... })` and trigger failure scenarios via `setFailureScenario(...)` (`connection_failure`, `handshake_timeout`, `unsupported_protocol_version`, `malformed_json`, `invalid_protocol_envelope`, `invalid_utf8`, `adapter_info_failure`, `capability_discovery_failure`, `diagnostic_timeout`, `delayed_response`, `late_response`, `unexpected_disconnect`).

> **Boundary Reminder**: Passing `MockEsp32Transport` tests verifies KurumaDiag's host-side JSON protocol engine, framing recovery, queue serialization, and safety rules in software—it does **not** establish real ESP32 firmware, transceiver hardware, or vehicle compatibility.
