# KurumaDiag — Commercial OBD-II Adapter & Full-System Diagnostic Architecture (Milestone 3C.1)

> **Milestone 3C.1 Status & Scope Notice**
> - **Architecture and research specification only.** No physical adapter drivers, Bluetooth/Web Serial/Wi-Fi hardware connections, ELM327/STN command implementations, J2534 bridges, or OEM diagnostic protocols have been implemented in this milestone.
> - **Strategic Direction:** KurumaDiag is transitioning its physical hardware strategy away from custom ESP32 hardware development toward **commercially manufactured OBD-II diagnostic adapters**, beginning with reliable read-only standard engine diagnostics and progressing toward multi-ECU full-vehicle diagnostics (ECM, TCM, ABS/ESC, SRS, BCM, cluster, EPS, HVAC, Hybrid/EV).
> - **Preserved Foundation:** The existing `DiagnosticTransport`, `TransportBackedAdapter`, `AdapterLifecycleMachine`, `SerializedRequestQueue`, `ProtocolIdentificationResult`, `validateSafeDiagnosticRequest`, `SimulatedTransport`, `MockEsp32Transport`, and historical ESP32 specifications (`docs/esp32-communication-protocol.md`, `docs/esp32-firmware-and-hardware-architecture.md`) remain intact.
> - **Evidence Discipline:** Verified architectural facts and documented product behaviors are explicitly separated from assumptions, unverified claims, and open unknowns. No component pricing, local availability, unverified SDK claims, or vehicle compatibility guarantees are fabricated.

---

## 1. Existing Architecture Baseline (Verified in Repository)

Inspection of the existing codebase confirms the following production-ready abstractions that commercial adapter integrations must build upon without duplication:

- **Transport & Adapter Boundary (`packages/adapter-interface`):**
  - `DiagnosticTransport` defines `connect()`, `disconnect()`, `send(TransportRequest)`, `identifyProtocol()`, `getMetadata()`, `getCapabilities()`, `getStatus()`, and `onEvent()`.
  - `TransportBackedAdapter` wraps any `DiagnosticTransport` with `AdapterLifecycleMachine` (7 states: `disconnected`, `connecting`, `connected`, `initializing`, `ready`, `disconnecting`, `error`), connection-epoch isolation (`connectionEpoch`), `SerializedRequestQueue` (`requiresSerializedQueue: true`, `maxConcurrentRequests: 1`), `AbortSignal` propagation, and `validateSafeDiagnosticRequest()`.
  - `AdapterKind` preserves three explicit classifications: `'simulated'`, `'physical'`, and `'unknown'` (no inference of physical hardware from `!isSimulated`).
  - `ProtocolIdentificationResult` enforces explicit provenance (`'simulated'`, `'transport_negotiation'`, `'adapter_negotiated_metadata'`, `'adapter_capability'`, `'unverified'`) and explicitly rejects claiming physical verification from static capability lists or a bare Mode `01 PID 00` exchange (`identifyPhysicalProtocol`).
- **Diagnostic Execution & Decoding (`packages/diagnostic-core`, `src/services/diagnosticRunner.ts`):**
  - `diagnosticRunner.ts` operates strictly against `DiagnosticAdapter` and treats ECU responses as raw hex frames decoded in TypeScript via `@kurumadiag/diagnostic-core` (modes `01`, `02`, `03`, `07`, `09`, `0A`; Mode `04` simulated-only).
  - Currently assumes a single primary powertrain target (`vehicle.capabilities.ecuAddress`) and SAE J1979 services.
- **Vehicle Intelligence & Persistence (`packages/vehicle-data`, `src/db/database.ts`, `src/store/useAppStore.ts`):**
  - Separates `VehicleIdentity` (including Japanese frame numbers vs standard ISO 3779 VINs), `EcuProfileRecord`, `DiagnosticCapabilityProfileRecord`, `ManufacturerSpecificAvailability`, and `CompatibilityEvidenceRecord` (`simulated_example`, `unverified`, `partially_verified`, `verified`).
  - Dexie v6 IndexedDB persists sessions with explicit `adapterKind`, `protocolIdentificationStatus`, `rawExchanges`, and decoded payloads.

---

## 2. Commercial OBD-II Adapter Categories & Technical Evaluation

Commercial OBD-II interfaces do **not** share a single communication protocol, buffer model, initialization sequence, or licensing model. Each category below is evaluated strictly on documented architecture, distinguishing genuine manufacturer-backed implementations from clones.

### 2.1 Category 1: ELM327-Compatible Adapters

- **Genuine vs. Clone Distinction:**
  - **Genuine ELM327** (Elm Electronics, PIC-based interpreter chips such as legacy v1.4b and later v2.2/v2.3 OEM IC sales; Elm Electronics ceased direct retail chip sales as an independent consumer business, and **never released a "v1.5"**).
  - **"v1.5" Clones (typically PIC18F25K80):** Usually unauthorized binary copies of genuine v1.4b firmware; often support standard `AT` commands (`ATZ`, `ATE0`, `ATSP`, `ATSH`, `ATAL`, `ATPPS`, `ATCF`/`ATCM`) and ISO-TP multi-frame CAN reasonably well, though build quality, crystal accuracy, and transceiver protection vary widely across unbranded shells.
  - **"v2.1" / Low-Cost ARM/STM32/CH340 Clones:** Incomplete clean-room re-implementations of the AT command set; frequently omit or fake commands (`ATPPS`, `ATR1`, `ATCF`, `ATCM`, `ATAL`), truncate commands >2 bytes, misreport `ATI`, drop multi-frame ISO-TP responses, or lock up with `BUFFER FULL` / `CAN ERROR`.
- **Integration Profile:**
  - **Communication Interface:** Virtual serial ASCII stream (`\r`-terminated commands, `>` prompt delimiter) over USB-UART (`CP2102`/`CH340`/`FTDI`), Bluetooth Classic SPP (`RFCOMM`), BLE GATT (vendor-specific UART service), or raw Wi-Fi TCP socket (commonly `192.168.0.10:35000`).
  - **Supported Physical Protocols (Genuine/Full Implementation):** ISO 15765-4 CAN (11/29-bit, 500/250 kbps), ISO 14230-4 KWP2000, ISO 9141-2, SAE J1850 PWM/VPW. Many cheap clones omit J1850 or have defective K-Line timing.
  - **Supported OBD-II Services & Raw Access:** Adapter acts as an ASCII-to-bus bridge; raw SAE J1979 hex frames and custom CAN headers (`ATSH`, `ATCAF0`/`ATCAF1`, `ATH1`) are possible on genuine/good PIC18F25K80 units, limited to 8-byte CAN payloads (or short ISO-TP buffers).
  - **Request/Response & Reconnection:** Half-duplex command/prompt (`>`), single request at a time; slow `AT` reset (`ATZ` ~500–1000 ms), manual `ATDPN` protocol query (`adapter_negotiated_metadata`), fragile wake/sleep recovery on clones.
  - **SDK / Docs / Licensing:** Publicly documented Elm Electronics AT command datasheet (no proprietary runtime SDK required; permissive to write clean-room host drivers against published AT syntax).
  - **Browser Compatibility:** USB-serial variants work in Desktop Chrome/Edge (Web Serial) and recent Chrome on Android (USB OTG / Bluetooth RFCOMM); BLE variants require vendor-specific GATT UUID discovery (Web Bluetooth on Desktop/Android, unsupported on iOS Safari); Wi-Fi TCP variants **cannot** connect from a browser PWA directly.
  - **Known Limitations:** Small hardware RAM buffer (`BUFFER FULL` on busy buses), no CAN-FD, no automatic MS-CAN/SW-CAN pin switching without manual toggle switches, severe clone fragmentation.
  - **Manufacturer-Specific Diagnostics:** **Limited/Fragile.** Possible only on verified genuine or full-AT PIC units for single-bus CAN/K-Line read queries (`ATSH` + UDS); blocked on incomplete clones and impossible for non-standard pins (Pins 3/11, 1, etc.) without hardware modification.

### 2.2 Category 2: STN-Based Adapters (OBD Solutions Silicon)

- **Genuine vs. Clone Distinction:**
  - Genuine **OBD Solutions STN11xx / STN21xx / STN22xx** ICs (16-bit PIC24/dsPIC-class architecture, e.g., STN1110, STN1170, STN2120, STN2230, STN2255) run authenticated proprietary firmware updatable via bootloader. Some third-party adapters use genuine STN chips under OEM licensing; counterfeit "STN" claims must be verified via `STDI` / `STI` / `STMFR` / `STSN` responses rather than `ATI` alone.
- **Integration Profile:**
  - **Communication Interface:** High-speed UART (`STSBR` up to multi-Mbps where supported by transceiver/bridge) bridged via USB, Bluetooth SPP/MFi, or BLE GATT; supports both legacy `AT` commands and OBD Solutions' extended `ST` command set (`\r` / `>` framing).
  - **Supported Physical Protocols:** All legislated OBD-II protocols plus (depending on STN part & external transceiver matrix) Ford MS-CAN, GM SW-CAN, SAE J1939, and CAN-FD on newer STN22xx-series designs where equipped.
  - **Supported OBD-II Services & Raw Access:** Full SAE J1979 plus large-payload raw ISO-TP / CAN / KWP framing (`STPX`, advanced hardware filters `STCAFCP` / `STFAC`, larger TX/RX buffers up to ~4 KB).
  - **Request/Response & Reconnection:** Deterministic command/prompt protocol, fast baud switching, reliable low-power sleep/wake rules (`STSLEEP`, `STSLCS`, voltage/UART wake), explicit `ST` error tokens.
  - **SDK / Docs / Licensing:** Officially documented in the **OBDLink / STN Family Reference and Programming Manual (FRPM)** published by OBD Solutions; no separate paid runtime license to send `AT`/`ST` commands to a purchased STN-based adapter, though firmware images are proprietary to OBD Solutions.
  - **Browser Compatibility:** Same physical-layer transport rules as Category 1 depending on host interface (USB Serial vs BLE GATT vs BT Classic RFCOMM vs Wi-Fi).
  - **Known Limitations:** `ST` protocol extensions are vendor-specific to STN silicon (cannot be assumed on generic ELM327 devices); UART baud switching (`STSBR`) over browser Web Serial or BLE must be tested carefully so host port reconfiguration stays synchronized.
  - **Manufacturer-Specific Diagnostics:** **Yes (Transport-Capable).** Hardware buffering, precise `STPX` long-frame ISO-TP handling, and hardware filter rules support UDS multi-ECU diagnostics when paired with valid vehicle ECU/service definitions.

### 2.3 Category 3: OBDLink Adapters (ScanTool.net / OBD Solutions Retail Line)

- **Product Line Separation:**
  - **OBDLink SX / EX (USB):** Wired USB-to-UART (`FTDI` on EX/SX; EX uses STN2230-class core with **electronic MS-CAN switching** on Pins 3/11).
  - **OBDLink LX (Bluetooth Classic):** SPP-only Bluetooth for Android/Windows (no Apple MFi, no BLE).
  - **OBDLink MX+ (Bluetooth Classic + MFi):** Supports **Apple MFi (`iAP2`)** + Android/Windows SPP, plus internal electronic **MS-CAN & SW-CAN** multiplexers.
  - **OBDLink CX (BLE):** Dedicated **Bluetooth Low Energy (GATT)** designed primarily for iOS/Android BLE apps (no SW-CAN/MS-CAN multiplexer; optimized for BLE throughput rather than heavy MS-CAN flashing).
- **Integration Profile:**
  - **Communication Interface:** USB Virtual COM Port (`EX`/`SX`), Bluetooth Classic SPP/iAP2 (`LX`/`MX+`), or BLE GATT (`CX`). Uses verified genuine STN `AT` + `ST` ASCII protocol.
  - **Supported Physical Protocols:** Standard OBD-II CAN, ISO 9141-2, KWP2000, J1850; **MX+** adds electronic MS-CAN & SW-CAN; **EX** adds electronic MS-CAN; **CX** focuses on CAN + standard OBD-II (verify exact protocol matrix per SKU datasheet).
  - **Supported OBD-II Services & Raw Access:** Complete standard OBD-II plus full raw CAN/ISO-TP/UDS access via `AT` + `ST` (`STPX`, `STCAFCP`, `STP` protocol forcing, `ATDPN`).
  - **Request/Response & Reconnection:** Industry-reference stability, hardware BatterySaver sleep/wake, authentic hardware serial/ID (`STDI`, `STSN`), safe bus fault recovery.
  - **SDK / Docs / Licensing:** Governed by official **OBD Solutions FRPM**; commercial OEM/MFi integration on iOS native apps requires Apple MFi certification/PPID disclosure if publishing an MFi accessory app (whereas BLE `CX` avoids MFi hardware licensing).
  - **Browser Compatibility:**
    - `EX`/`SX` (USB): Excellent Desktop Chrome/Edge Web Serial; Android Chrome USB OTG in recent Chrome builds (requires FTDI latency tuning where OS permits).
    - `MX+`/`LX` (BT Classic SPP): Android Chrome Web Serial (Bluetooth RFCOMM) / Desktop Chrome Web Serial; **blocked in iOS Safari** (iAP2/MFi requires native iOS app, not browser).
    - `CX` (BLE): Desktop & Android Chrome via Web Bluetooth (requires verified GATT UUIDs); **blocked in iOS Safari** natively.
  - **Known Limitations:** Higher unit cost than generic adapters; `MX+` MFi Classic transport still cannot run inside iOS Safari; `EX` still relies on OS FTDI VCP drivers on Windows/macOS.
  - **Manufacturer-Specific Diagnostics:** **Yes (High Capability).** Especially `EX` and `MX+` for multi-bus/multi-ECU UDS diagnostics when paired with verified OEM DID/routine databases.

### 2.4 Category 4: vLinker Adapters (Vgate Series)

- **Genuine vs. Clone & SKU Fragmentation:**
  - Genuine **Vgate vLinker** (`FS USB`, `FS Bluetooth`, `MC+`, `FD+`, `BM+`, `MS`) devices implement an **ELM327 + STN-compatible (`AT` + `ST`)** command interpreter on modern 32-bit/high-buffer hardware (supporting ~2–4 KB buffers and electronic MS-CAN switching on `FS`/`FD`/`MC`). Counterfeit or mislabeled Vgate units exist on open marketplaces; firmware identity (`STI`/`STDI`/`ATI`) should be logged explicitly.
- **Integration Profile:**
  - **Communication Interface:**
    - `vLinker FS USB`: Wired USB via **FTDI VCP** (requires low-latency timer, e.g., `2 ms`, for optimal throughput).
    - `vLinker MC+ / FD+ / BM+ / FS BT`: Dual-mode Bluetooth Classic (`SPP` on Android/PC) + **BLE GATT** (transparent UART-over-BLE characteristics; often exposes distinct Android vs iOS BLE advertising/naming behavior).
  - **Supported Physical Protocols:** ISO 15765-4 CAN, ISO 9141-2, KWP2000, J1850 (model-dependent), plus **MS-CAN** (`FS`, `FD+`, `MC+`) and **SW-CAN** on `MC+` (confirm per exact SKU).
  - **Supported OBD-II Services & Raw Access:** Full SAE J1979 plus raw ISO-TP/CAN header targeting and long frames (`STPX`/large USART buffer).
  - **Request/Response & Reconnection:** Supports `AT` + `ST` command set; BLE models require **GATT MTU negotiation** (e.g., 247–512 bytes where supported by host) and CCCD (`0x2902`) notifications; SPP models use `\r`/`>` stream.
  - **SDK / Docs / Licensing:** Vgate markets compatibility with third-party apps (FORScan, BimmerCode, Car Scanner) and `AT`/`ST` compatibility, but **does not publish a single public high-level Web SDK or universal open BLE UUID spec across all firmware revisions**—GATT Service/TX/RX UUIDs must be verified per target model/firmware from official Vgate integration contacts or hardware probing before coding.
  - **Browser Compatibility:** `FS USB` works cleanly with Desktop Web Serial; `MC+`/`FD+` BLE works with Desktop/Android Chrome Web Bluetooth once exact GATT UUIDs are verified, while SPP works on recent Chrome Android Web Serial RFCOMM. **No native iOS Safari support.**
  - **Known Limitations:** Exact BLE GATT UUIDs and dual-mode BT quirks vary across vLinker models/firmware batches; requires explicit per-model verification rather than assuming one generic UUID.
  - **Manufacturer-Specific Diagnostics:** **Yes (Model-Dependent).** `FS USB`, `FD+`, and `MC+` have sufficient buffer and electronic CAN-bus switching for UDS/multi-ECU read diagnostics when backed by proper vehicle definitions.

### 2.5 Category 5: USB Commercial OBD-II Interfaces (Non-Wireless Dedicated PC Hardware)

This category spans two fundamentally different architectures that **must not be conflated**:
1. **USB Interpreter Cables (`OBDLink EX/SX`, `vLinker FS USB`, FTDI K+DCAN / ELM-USB):**
   - Expose a Virtual COM Port (FTDI/CP2102/CDC) speaking ASCII `AT`/`ST` (or legacy raw K-Line bit-bang/pass-through UART on K+DCAN cables).
   - **Browser Compatible:** Yes, directly via **Desktop Web Serial** (`navigator.serial`), with `OBDLink EX` and `vLinker FS USB` offering reliable hardware flow control and `AT`/`ST` protocol support.
2. **Raw CAN / Engineering USB Interfaces (`PEAK PCAN-USB`, `Kvaser Leaf`, `CANable / Lawicel SLCAN`, `Tactrix Openport 2.0`):**
   - Expose **raw CAN frames** (SLCAN, SocketCAN on Linux, vendor C/DLL APIs like `PCAN-Basic`) or **SAE J2534 PassThru DLLs** rather than an OBD-II interpreter.
   - **Host Software Burden:** The host application itself must implement ISO 15765-2 (ISO-TP segmentation, flow control, `N_As`/`N_Bs`/`N_Cr` timers) and K-Line 5-baud/fast-init timing in host/bridge code.
   - **Browser Compatibility:** **Mostly incompatible with direct browser APIs** (`PCAN-USB` / `Kvaser` / `Openport 2.0` use proprietary USB bulk/interrupt protocols and OS DLLs/kernel drivers, requiring a **local companion bridge**; only `SLCAN` CDC devices like CANable could theoretically use Web Serial, requiring full ISO-TP in JS).
   - **Licensing & Docs:** `PCAN-Basic` / `SocketCAN` / `Tactrix J2534` are well documented for native C/C++/Python/Windows DLLs, **not** Web APIs.

### 2.6 Category 6: Professional Multi-System Diagnostic Interfaces

Includes commercial workshop VCI ecosystems (**Autel MaxiVCI / MaxiFlash, Launch DBScar / SmartLink, Topdon Phoenix / RLink, Bosch KTS, Snap-on, DrewTech CarDAQ-Plus**):

- **Architectural Split:**
  1. **Standardized Pass-Thru Mode (SAE J2534-1 / J2534-2, TMC RP1210, ISO 13400 DoIP):** Windows DLL API (`PassThruOpen`, `PassThruConnect`, `PassThruWriteMsgs`, `PassThruReadMsgs`, `PassThruIoctl`). Supports multiple CAN channels, CAN-FD, DoIP (Ethernet), K-Line, and programmable pin multiplexing (J2534-2).
  2. **Closed Proprietary VCI Mode (Autel/Launch/Topdon tablet dongles):** Encrypted/authenticated protocol between the manufacturer's Android/Linux diagnostic tablet and its paired VCI hardware.
- **SDK / Docs / Licensing:**
  - **Closed VCIs:** No public third-party SDK; communication is proprietary, encrypted, and tied to paid annual tool subscriptions and security-gateway (SGW) server tokens.
  - **J2534 PassThru:** SAE J2534-1/-2 API specification is public, and hardware drivers install as Windows 32-bit/64-bit DLLs (`HKLM\SOFTWARE\PassThruSupport.04.04`). However, a browser PWA **cannot load native Windows DLLs directly**—a native local companion service is mandatory.
- **Browser Compatibility:** **None directly.** Requires a desktop/local native companion bridge (`J2534 -> Localhost WebSocket/HTTP`) on Windows (or SocketCAN/DoIP on Linux).
- **Manufacturer-Specific Diagnostics:** **Yes (Hardware Capable)**—but hardware alone does not provide OEM diagnostic meanings (DTC tables, UDS DIDs, SGW unlock keys, or active test routines still belong to OEM/licensed software).

### 2.7 Category 7: OEM-Specific Diagnostic Interfaces

Includes dealer/factory interfaces and suites such as **Toyota Techstream / GTS+ (e.g., Mongoose-Plus Toyota / Bosch VCI), Honda i-HDS, Nissan Consult III+, Subaru SSM-III/IV, Mitsubishi MUT-III SE, Mazda IDS/MDARS**:

- **Architecture & Licensing:**
  - Modern OEM PC suites (including Toyota Techstream/GTS+ and Honda i-HDS) increasingly support validated **SAE J2534-1/-2 PassThru** VCIs alongside legacy factory-branded VCIs.
  - Factory diagnostics rely on encrypted/authenticated OEM software installations, **time-limited or token-based paid OEM subscriptions** (hourly/daily/annual), OEM server authentication for SecurityAccess (`0x27`), immobilizer pairing, and calibration downloads.
- **Integration Boundary for KurumaDiag:**
  - KurumaDiag **must not** attempt to bypass OEM security gateways, crack factory subscriptions, ship copyrighted OEM calibration/definition files, or falsely emulate dealer tools.
  - Legitimate future integration in this tier would only occur via **approved J2534 companion bridge transport** (strictly read-only diagnostics unless explicit safety/authorization architecture exists) or clean external workflow handoff where a shop already holds valid OEM licensing.

---

## 3. Commercial Adapter Comparison Matrix

| Category | Wire Interfaces | Physical Protocols | Command / API Model | Raw Hex Access | Direct Browser PWA Support | SDK / Public Docs | Mfg-Specific Capability | Key Risk / Limitation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **1. ELM327-Compatible** | USB-UART, BT SPP, BLE GATT, Wi-Fi TCP | CAN 11/29 (500/250k), K-Line, J1850 *(varies wildly on clones)* | ASCII `AT` (`\r` / `>`) | Limited (`ATSH`, small buffers; broken on bad clones) | USB/BT-RFCOMM (Desktop/Android); BLE (vendor UUID); **No Wi-Fi TCP** | Elm Electronics AT datasheet (clones undocumented) | Very limited; fails on many clones & extra pins | Severe clone fragmentation (`v2.1` bugs, `BUFFER FULL`) |
| **2. STN-Based (Silicon)** | High-speed UART -> USB, BT, BLE | CAN, ISO9141, KWP, J1850, MS-CAN/SW-CAN/CAN-FD (SKU-dep.) | ASCII `AT` + `ST` (`STPX`, `STDI`, `STSBR`) | High (~4 KB buffers, hardware filters) | Via USB Web Serial or BLE/RFCOMM (no Wi-Fi TCP) | Official OBD Solutions **FRPM** | **Yes** (multi-frame UDS ready if pins/defs match) | `ST` syntax specific to genuine STN; baud sync care needed |
| **3. OBDLink (EX/SX/LX/MX+/CX)** | `EX/SX`: FTDI USB; `LX/MX+`: SPP/MFi; `CX`: BLE | Standard OBD-II + electronic MS-CAN (`EX/MX+`) + SW-CAN (`MX+`) | Verified genuine `AT` + `ST` | High (verified buffers & filtering) | `EX/SX`: Web Serial; `LX/MX+`: Android RFCOMM only; `CX`: Web BT; **No iOS Safari** | Official OBD Solutions **FRPM**; Apple MFi required for iOS `MX+` native | **Yes** (strongest consumer base for multi-ECU UDS) | `MX+` needs MFi on iOS; `EX` wired only; higher cost |
| **4. vLinker (FS / MC+ / FD+ / BM+)** | `FS`: FTDI USB; `+`: BT Classic + BLE GATT | CAN, ISO9141, KWP, J1850, MS-CAN (`FS/FD+/MC+`) | `AT` + `ST`-compatible superset | High (up to ~2–4 KB buffers) | `FS USB`: Web Serial; BLE: Web BT (needs verified GATT UUIDs); **No iOS Safari** | AT/ST compatible; **no single open unified SDK/UUID spec** | **Yes** (model-dependent; `FS USB`/`MC+` good UDS transport) | GATT UUIDs/dual-BT naming vary by SKU/firmware; requires probing |
| **5. USB Commercial (Raw/Engineering)** | Proprietary USB Bulk / VCP (`SLCAN`, `PCAN`, `Openport`) | Raw CAN / CAN-FD / LIN / J2534 (`SLCAN` CAN-only) | `SLCAN` ASCII, or native C/DLL (`PCAN-Basic`, `SocketCAN`) | Raw frame access (host must run ISO-TP) | `SLCAN` only via Web Serial; **PCAN/Openport require native bridge** | Mature native C/DLL/Linux docs (not Web APIs) | **Yes** (raw frame / PassThru access) | Host must implement ISO-TP; OS kernel/DLL drivers required |
| **6. Professional Multi-System VCIs** | USB, Wi-Fi, BT -> Tablet or Windows PC | CAN, CAN-FD, DoIP, K-Line, multi-pin J2534-2 mux | **J2534-1/-2 DLL** (open standard) OR encrypted tablet VCI | Full via J2534 DLL; **locked** on closed VCIs | **None directly** (mandatory local native companion bridge) | SAE J2534 spec public; Autel/Launch/Topdon VCI closed | **Yes** (with external/licensed diagnostic data) | Closed VCIs lock API; J2534 needs Windows DLL bridge |
| **7. OEM-Specific Interfaces** | USB / Ethernet (DoIP) / Factory Wi-Fi VCI | All brand physical layers + DoIP + Security Gateways | J2534 DLL / proprietary factory VCI driver | Restricted inside OEM suites | **None directly** | Factory portals (paid OEM subscriptions / NDA) | **Full OEM** (inside licensed OEM software) | Strict licensing, cost, SGW tokens, out of read-only scope |

---

## 4. Vendor-Independent Adapter Integration Architecture

KurumaDiag **must not** build a single "universal adapter transport" that assumes all devices speak ELM327 `AT` commands. Doing so would break on `STN`/`OBDLink` extensions, `BLE` GATT chunking, `SLCAN`, or future `J2534` local bridge protocols, and would obscure device provenance.

Instead, every physical integration implements the existing `DiagnosticTransport` contract (`packages/adapter-interface/src/transport.ts`) and is wrapped by `TransportBackedAdapter`:

```text
KurumaDiag Diagnostic Core & UI (src/, @kurumadiag/diagnostic-core)
  │  Uses DiagnosticAdapter / TransportBackedAdapter ONLY
  ▼
TransportBackedAdapter (@kurumadiag/adapter-interface)
  ├── AdapterLifecycleMachine (7 states, connectionEpoch isolation)
  ├── SerializedRequestQueue (FIFO, maxConcurrentRequests: 1, AbortSignal)
  ├── validateSafeDiagnosticRequest() (Strict allowlist + physical Mode 04 block)
  └── DiagnosticTransport Interface (Vendor-Independent Boundary)
        ├── SimulatedTransport (@kurumadiag/simulator)
        ├── MockEsp32Transport (@kurumadiag/simulator — software protocol testbed)
        ├── [Future] Elm327SerialTransport (AT-only, strict clone-quirk guardrails)
        ├── [Future] StnSerialTransport (AT + ST framing, STDI/STI chip verification)
        ├── [Future] ObdLinkTransport (EX/SX Web Serial; CX/MX+ via BLE/RFCOMM/bridge)
        ├── [Future] VLinkerTransport (FS USB Web Serial; MC+/FD+ verified BLE GATT)
        ├── [Future] CompanionBridgeTransport (Localhost WS/IPC -> J2534 / Wi-Fi TCP / Raw USB)
        └── [Future] OemApprovedBridgeTransport (Controlled read-only J2534 pass-thru)
```

### Key Integration Rules

1. **Dedicated Protocol Dialect & Framing per Transport:**
   - `Elm327SerialTransport` uses conservative `AT` initialization (`ATZ`, `ATE0`, `ATL0`, `ATS0`, `ATH1`, `ATSP0`), tracks genuine vs. suspicious `ATI` responses, and handles `NO DATA`, `STOPPED`, `BUFFER FULL`, `CAN ERROR`, `?` deterministically.
   - `StnSerialTransport` / `ObdLinkTransport` / `VLinkerTransport` explicitly verify `STDI`/`STI` identity before enabling `ST` commands (`STP`, `STCAFCP`, extended buffers), rather than assuming every ELM-like dongle supports `ST`.
   - `CompanionBridgeTransport` translates `DiagnosticTransport` calls to a local native helper (for `J2534`, raw `Wi-Fi TCP :35000`, `PCAN`/`SocketCAN`, or iOS native MFi/BLE) without exposing OS drivers to browser UI layers.
2. **Metadata & Provenance Preservation:**
   - Every transport populates `TransportConnectionMetadata` honestly:
     - `adapterKind: 'physical'` ONLY for verified physical hardware connections (`'unknown'` if unclassified; `'simulated'` strictly for simulators).
     - `isSimulated: false` only when physical hardware is active.
     - Exact `transportId`, `transportType` (`web_serial`, `web_bluetooth`, `bridge`, `unknown`), `adapterName`, and queried `firmwareVersion`.
   - `identifyProtocol()` must map `ATDPN` / `STP` / J2534 active channel state into `ProtocolIdentificationResult` with `source: 'adapter_negotiated_metadata'` or `'transport_negotiation'`—**never** inferring physical protocol from vehicle catalog defaults or Mode `01 00` responses alone, and preserving `unknown` / `unsupported` / `failed` cleanly.
3. **Request Serialization & Cancellation Integrity:**
   - All commercial transports inherit `TransportBackedAdapter`'s `SerializedRequestQueue` (`maxConcurrentRequests: 1`), `connectionEpoch` guard, and `abortConfirmationGraceMs` wedged-wire detection so a stalled Bluetooth or USB adapter cannot overlap frames or corrupt a subsequent reconnect.

---

## 5. Full-System Diagnostic Architecture (Progressive Evolution)

Moving beyond single-ECU engine diagnostics requires separating **what the vehicle catalog thinks exists** from **what physical hardware actually discovers and verifies at runtime**.

### 5.1 Architectural Layer Separation

1. **Vehicle Identity Layer (`VehicleIdentity`):** VIN (ISO 3779), Japanese domestic frame number (`NZE161-...`), chassis/model series, market (`JDM`, `BD_IMPORT`, `GLOBAL`). Identity aids candidate lookup; it never certifies hardware compatibility.
2. **Physical Transport Layer (`DiagnosticTransport`):** Manages USB/BLE/Bridge I/O, framing, timeouts, and adapter health (`Elm327`, `OBDLink`, `vLinker`, `J2534`).
3. **Link-Layer Protocol Layer (`ProtocolIdentificationResult`):** Active physical bus parameters (`iso_15765_4_can_11bit_500kbps`, `29bit_500kbps`, `250kbps`, `iso_9141_2`, `iso_14230_4_kwp2000`, future `ms_can`, `sw_can`, `can_fd`, `doip`).
4. **ECU Discovery & Addressing Layer (Future `@kurumadiag/ecu-discovery`):**
   - Functional broadcast (`7DF` / `18DB33F1`) and targeted physical request/response RX ID pairs (`7E0`/`7E8`, `7E1`/`7E9`, `7B0`/`7B8`, OEM 11-bit/29-bit ranges) routed through the active adapter's bus-switching capabilities (e.g., HS-CAN vs MS-CAN).
5. **Diagnostic Protocol Layer:** Distinguishes legislated **SAE J1979 / ISO 15031** (Modes `01–0A`), **ISO 14229-1 UDS** (`0x10` DiagnosticSessionControl read-only `0x01`/`0x03`, `0x19` ReadDTCInformation, `0x22` ReadDataByIdentifier), and **ISO 14230 KWP2000** (`0x18`/`0x21`).
6. **ECU-Specific Capability & Service Layer:** Records per-ECU verified session type, supported UDS/OBD services, and supported DTC status masks discovered dynamically from the ECU.
7. **Live Parameter & Manufacturer-Specific Definition Layer:** Separates standard SAE J1979 PIDs from OEM/UDS DIDs (`0x22 F190`, hybrid battery pack cell/inverter DIDs, ABS wheel speed DIDs), gated strictly by compatibility provenance and license rights.
8. **Evidence & Compatibility Status Layer (`CompatibilityEvidenceRecord`):** Links each ECU, protocol, and DID claim to concrete evidence (`iso_sae_standard`, `manufacturer_public_doc`, `field_observation`) and test status (`unverified`, `partially_verified`, `verified`).

### 5.2 Runtime ECU Verification State Model

**Hard Invariant:** KurumaDiag must **never** display an ECU or vehicle system (ABS, SRS, TCM, BCM, Hybrid) as supported merely because a static `VehicleProfile` lists it. Every discovered module must track six explicit runtime milestones independently:

| Runtime Verification Stage | Meaning | Example Evidence |
| --- | --- | --- |
| **1. `ecuDetected`** | An ECU physical CAN/K-Line response frame was observed on the bus at a specific address (e.g., `7E8`, `7B0`). | Valid non-empty response frame from RX ID during probe/broadcast. |
| **2. `communicationSuccessful`** | Targeted request/response framing (including ISO-TP multi-frame if needed) completed without timeout or malformed frame errors. | Clean positive or valid standard negative (`7F ...`) ECU exchange. |
| **3. `identificationRetrieved`** | Module hardware/software/calibration identifiers retrieved (Mode `09` VIN/CALID or UDS DIDs `F187`/`F189`/`F190`/`F195`). | Verified ASCII/hex identifier bytes stored with raw exchange record. |
| **4. `servicesSupported`** | Which diagnostic modes/services the ECU actually accepted (`01`, `03`, `09`, `0x19`, `0x22`, etc.) vs rejected (`NRC 0x11` ServiceNotSupported). | Observed positive replies vs `7F <sid> 11` / `12` responses. |
| **5. `parametersSupported`** | Which PIDs (`01 00/20/40...`) or UDS DIDs the ECU advertises or accepts without `NRC 0x31` (RequestOutOfRange). | Decoded bitmask + per-DID acceptance probe result. |
| **6. `parametersRetrieved`** | Actual valid engineering values decoded during the current session, separated from `unsupported`, `timeout`, or `ecu_error` items. | Stored `DecodedPidReading` / future `DecodedDidReading` with raw hex provenance. |

---

## 6. Phased Diagnostic Development Roadmap

Development proceeds strictly sequentially—later phases do not bypass safety gates or fabricate unverified ECU support:

| Phase | Target Scope | Primary Adapters / Transport | Safety & Verification Gate |
| --- | --- | --- | --- |
| **Phase 1: Standard OBD-II Engine Diagnostics** | Read-only SAE J1979 (`01`, `02` frame `0`, `03`, `07`, `09` `00/02/04`, `0A`) on primary powertrain (`7DF` / `7E0->7E8`), link verification, raw hex audit logging. | `ObdLink EX`/`SX` or `vLinker FS USB` (Desktop Web Serial first), then `ObdLink CX` / `vLinker MC+` BLE. | Mode `04` disabled on physical adapters; existing `validateSafeDiagnosticRequest` intact; field verification logs on real CAN vehicles. |
| **Phase 2: Enhanced Engine Diagnostics & Additional PIDs** | Extended SAE J1979 PID blocks (`01 20/40/60`), O2/fuel-trim/misfire counters, multi-frame ISO-TP handling, OBD-II Mode `06` read-only monitor test results (if added to allowlist). | Verified `STN` / `OBDLink` / `vLinker` transports (`ATAL`, large buffers, multi-frame CAN). | Schema-validated read-only decoders; no write modes; explicit unsupported PID handling. |
| **Phase 3: Multi-ECU Discovery & Manufacturer-Specific Read Diagnostics** | Targeted multi-address discovery (`7E0..7E7`, extended addresses), UDS read-only (`0x10 01/03` non-programming sessions, `0x19` ReadDTCInformation, `0x22` ReadDataByIdentifier), 6-stage ECU runtime state model. | `OBDLink EX/MX+`, `vLinker FS/MC+`, or `J2534` companion bridge where extra buses (MS-CAN/SW-CAN) exist. | Strict UDS read-only allowlist (still blocking `0x27`, `0x2E`, `0x2F`, `0x31`, `0x34..0x37`); per-ECU evidence logging. |
| **Phase 4: ABS, SRS, Transmission, BCM & Chassis Systems** | Non-powertrain ECUs (`TCM`, `ABS/VSC`, `SRS Airbag`, `EPS`, `BCM`, `Cluster`, `HVAC`), dual-bus pin switching (`EX/MX+/FS`) and OEM/J2534-2 multi-channel support. | `OBDLink EX/MX+`, `vLinker FS/MC+`, and `J2534-2` local companion bridge. | Extra caution on `SRS`/braking buses: strictly passive/read-only queries, zero bus flooding, clear ECU verification badges. |
| **Phase 5: Hybrid & EV Diagnostics (Where Supported)** | High-voltage battery management (`HV ECU`), inverter/converter temps, State of Charge (`SOC`), cell block voltages, MG1/MG2 data (crucial for JDM/BD Toyota Aqua/Prius/Corolla Axio/Fielder hybrids). | Verified `STN` (`OBDLink`/`vLinker`) or `J2534` bridges capable of multi-frame UDS `0x22` / Mode `21` Toyota hybrid read commands. | Read-only isolation; no HV service/disconnect routines; explicit per-chassis verification evidence (no generic hybrid assumptions). |
| **Phase 6: Advanced Bidirectional Functions (Gated Future Milestone)** | Service resets, EPB retract, ABS bleed, steering angle calibration, or Mode `04` clear on physical hardware. | Verified high-reliability USB/`J2534`/`STN` hardware only (never unstable wireless clones). | **Requires separate dedicated safety & authorization milestone:** explicit user confirmation UX, battery voltage stability gating, vehicle standstill checks, and validated per-model procedures. |

---

## 7. PWA Connectivity Strategy & Browser Platform Reality

A browser-based PWA cannot access raw OS sockets or arbitrary Bluetooth Classic profiles uniformly. **Universal cross-browser hardware compatibility must not be promised.**

| Connectivity Path | Desktop Chrome / Edge | Android Chrome | iOS Safari (WebKit) | Architectural Assessment for KurumaDiag |
| --- | --- | --- | --- | --- |
| **Web Serial (`navigator.serial`) — USB** | **Supported** (HTTPS/localhost, user gesture) | **Supported in recent Chrome Android** (USB OTG host + native Serial milestones) | **Unsupported** | **Best Phase 1 path** for `OBDLink EX/SX` and `vLinker FS USB`. Requires handling DTR/RTS lines carefully and OS VCP drivers (FTDI). |
| **Web Serial — Bluetooth Classic RFCOMM** | **Supported** (paired SPP port / Chrome BT RFCOMM) | **Supported in Chrome Android (~v138+)** for paired BT Classic SPP | **Unsupported** | Promising path for paired BT Classic `OBDLink LX/MX+` and `vLinker MC+` on Android Chrome without native wrappers, pending field testing. |
| **Web Bluetooth (`navigator.bluetooth`) — BLE GATT** | **Supported** (HTTPS, user gesture) | **Supported** (Android 6.0+, location/BT perms) | **Unsupported natively** *(only third-party wrapper browsers like Bluefy)* | Viable for `OBDLink CX` and BLE `vLinker MC+/FD+/BM+`, provided exact GATT Service/TX/RX UUIDs and MTU chunking are verified. |
| **Direct Wi-Fi OBD-II Adapters (TCP `:35000` / `ws://`)** | **Blocked** (no browser raw TCP sockets; `ws://` blocked on `https://` PWA as Mixed Content) | **Blocked** (same raw TCP & Mixed Content rules) | **Blocked** | **Cannot connect directly from a browser PWA** to standard commercial Wi-Fi ELM327 adapters. Requires a local bridge app. |
| **Local Companion Bridge (`localhost` WS/IPC)** | **Supported** (Windows/macOS/Linux helper daemon) | **Possible** (Android companion app -> `localhost` WS) | **Blocked/Impractical** in standard Safari background lifecycle | **Mandatory** for `SAE J2534` PassThru DLLs, `PCAN`/`SocketCAN`, OEM suites, and legacy Wi-Fi TCP (`:35000`) adapters. |
| **Native Mobile Wrapper (Capacitor / React Native / Swift)** | N/A | Optional (unifies BLE/SPP/USB if needed) | **Required for reliable iOS production** (`CoreBluetooth` BLE or `ExternalAccessory` MFi) | Only way to deliver reliable first-class iOS physical diagnostics (`OBDLink CX` via CoreBluetooth or `MX+` via MFi certification). |

---

## 8. Safety, Security & Compatibility Verification Strategy

### 8.1 Safety & Security Hard Guardrails (Preserved Across Commercial Hardware)

KurumaDiag's existing `validateSafeDiagnosticRequest` (`packages/adapter-interface/src/commandAllowlist.ts`) remains the mandatory baseline:

- **Physical Read-Only Enforcement (Phases 1–5):**
  - `adapterKind === 'physical'` and `adapterKind === 'unknown'` **strictly block Mode `04`**, arbitrary raw commands, ELM327 `AT` command pass-through from upper layers, UDS `SecurityAccess` (`0x27`), ECU programming/flashing (`0x34`, `0x36`, `0x37`), immobilizer/key routines, `WriteDataByIdentifier` (`0x2E`), and `InputOutputControl` (`0x2F` actuator tests).
- **Adapter Command Isolation:**
  - Low-level `AT`/`ST` initialization commands (`ATZ`, `ATE0`, `ATSP`, `ATSH`, `STPX`) live **strictly inside the concrete `DiagnosticTransport` driver**—application UI, session inputs, and vehicle profiles must **never** pass unvalidated strings directly to an adapter's serial/BLE stream (preventing AT command injection or accidental pin switching/bus-off disruption).
- **Adapter Integrity & Clone Protection:**
  - During initialization, physical transports must record `STI`/`STDI`/`ATI` responses and reject/flag adapters exhibiting erratic framing, truncated responses, or unsafe buffer-overflow behavior rather than silently guessing decoded values.

### 8.2 Compatibility Verification Strategy

To uphold KurumaDiag's strict provenance model (`packages/vehicle-data`):
1. **Default State:** All catalog entries remain `simulated_example` or `unverified` until physical hardware logs exist.
2. **Evidence Promotion (`partially_verified` / `verified`):** Requires structured physical test evidence linked via `CompatibilityEvidenceRecord`:
   - Exact adapter hardware/firmware identity (`adapterName`, `firmwareVersion`, `adapterKind: 'physical'`).
   - Verified `ProtocolIdentificationResult` (`source: 'transport_negotiation' | 'adapter_negotiated_metadata'`).
   - Archived raw request/response hex exchanges proving which ECUs, services, and PIDs/DIDs succeeded vs. returned negative responses (`7F`).
3. **Market Discipline (`JDM` / `BD_IMPORT`):** Reconditioned Japanese imports in Bangladesh frequently differ from export `GLOBAL` models (e.g., pre-2008 Toyota JOBD, non-standard Mode `09` frame numbers instead of 17-char VINs, hybrid-specific ECUs). Verification evidence must record exact chassis series (`NZE161`, `NHP10`, `ZC83S`, etc.) and model year rather than generalizing by brand name.

---

## 9. Risks & Unresolved Engineering Decisions

1. **ELM327 Clone Market Fragmentation:** Low-cost adapters labeled "v1.5" or "v2.1" vary unpredictably even under identical plastic casings; relying on cheap clones for multi-frame Mode `09` VIN / Mode `03` DTCs or future UDS carries high field failure risk.
2. **BLE GATT Fragmentation & MTU Variability:** Unlike USB serial, vLinker/OBD BLE adapters use vendor-specific GATT UUIDs and packet chunking; exact UUIDs and stable MTU negotiation (`>20` bytes) must be empirically validated per SKU before committing to Web Bluetooth support.
3. **Android Chrome Web Serial Maturity vs. Driver Stability:** Chrome Android's Web Serial over USB OTG and Bluetooth RFCOMM is relatively recent (`~2025–2026`) and still requires real-device validation across Android OEM Bluetooth stacks and USB-C OTG power draw limits.
4. **iOS Safari Hardware Lockout:** Apple WebKit provides no Web Bluetooth or Web Serial; supporting iPhones/iPads physically will later require either a native iOS wrapper (`CoreBluetooth` for `OBDLink CX` / BLE `vLinker`) or an Apple MFi-certified app (`OBDLink MX+`).
5. **Local Companion Bridge UX & Distribution:** Supporting `SAE J2534` PassThru, `PCAN`, or `Wi-Fi TCP` adapters requires an installable desktop/mobile companion binary—introducing OS code-signing, installer, and `localhost` CORS/TLS considerations.
6. **JDM Pre-OBD-II & Proprietary Protocols:** Older Japanese domestic vehicles (especially pre-2008 K-Line / JOBD / DDL / SSM-I) may not respond to standard ISO 15765-4 / SAE J1979 probing even with high-end commercial adapters.
7. **UDS Licensing & Proprietary Definitions:** Expanding into Phases 3–5 (ABS/SRS/HV) requires sourced, legally clean ECU/DID definitions; hardware capability alone does not supply proprietary factory parameter maps.

---

## 10. Recommended First Commercial Adapter Category & Next Milestone

### 10.1 Recommended First Physical Target

1. **Primary Phase 1 Recommendation: USB Commercial `STN`-Based Adapter (`OBDLink EX` or `OBDLink SX`, with `vLinker FS USB` as an acceptable secondary `STN`-compatible alternative)**
   - **Justification:**
     - **Deterministic Transport:** Wired USB via **Web Serial API** on Desktop Chrome/Edge eliminates BLE GATT UUID uncertainty, MTU chunking bugs, Bluetooth pairing drop-offs, and Wi-Fi Mixed Content/TCP blockers.
     - **Genuine Interpreter & Buffering:** `OBDLink` (`STN`) hardware has authoritative official documentation (`FRPM`), large ISO-TP buffers (crucial for multi-frame Mode `09` VIN/CALID and Mode `03` DTCs), reliable protocol reporting (`ATDPN` / `STP`) for KurumaDiag's provenance model, and built-in hardware protection.
     - **Future-Proofing:** `OBDLink EX` and `vLinker FS USB` include electronic MS-CAN switching, allowing the exact same bench hardware to scale into Phase 3–4 multi-bus diagnostics later without changing hardware.
2. **Second-Stage Wireless Target (After Wired Phase 1 is Stable):** **BLE / Dual-Mode `STN`-Compatible Adapter (`OBDLink CX` for BLE, `OBDLink LX`/`MX+` or verified `vLinker MC+` for Android RFCOMM/BLE)** once BLE GATT UUIDs and Android Web Serial RFCOMM behavior are verified on actual hardware.
3. **Explicit Non-Recommendation for Initial Target:** Do **not** target generic `$5` "ELM327 v2.1" clones or Wi-Fi TCP (`:35000`) dongles as the Phase 1 reference hardware due to severe clone command bugs, `BUFFER FULL` instability, and total lack of direct browser TCP socket access.

### 10.2 Recommended Next Implementation Milestone

- **Milestone 3C.2 — Phase 1 Commercial USB `STN`/`ELM327` Transport & Framing Architecture (Software Contracts + Bench Verification Harness):**
  - Implement pure, testable `AT`/`ST` response parsing, `ATDPN` protocol provenance mapping, `STDI`/`ATI` chip classification, and `Elm327SerialTransport` / `StnSerialTransport` implementations behind `DiagnosticTransport` using a mocked `SerialPort` stream test harness first, followed by controlled physical bench testing with verified `OBDLink EX`/`SX` or `vLinker FS USB` hardware.
