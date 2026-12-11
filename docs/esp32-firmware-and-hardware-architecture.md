# KurumaDiag — ESP32 Firmware Architecture and Hardware Specification (Milestone 3B.3)

> **Milestone 3B.3 Status & Scope Notice**
> - **Architecture and specification milestone only.** No ESP32 firmware, C/C++ drivers, hardware schematics, PCB manufacturing files (Gerber/BOM), browser Web Serial/WebSocket drivers, or physical vehicle tests have been implemented or executed in this milestone.
> - **Reference Contract:** All protocol behaviors documented here must conform strictly to KurumaDiag's existing `v1.0.0` ESP32 JSON protocol (`packages/adapter-interface/src/esp32/`), safety allowlist (`packages/adapter-interface/src/commandAllowlist.ts`), and software reference implementation (`packages/simulator/src/MockEsp32Transport.ts`).
> - **Evidence Separation:** Throughout this document, **Confirmed Repository Contracts / Silicon Characteristics** are explicitly separated from **Design Assumptions, Unresolved Decisions, and Rough Market Estimates**.

---

## 1. Confirmed Specifications vs. Design Assumptions

| Category | Confirmed (Verified in Repo or Vendor Architecture) | Design Assumption / Pending Physical Verification |
| --- | --- | --- |
| **Wire Protocol** | `v1.0.0` JSON envelope (`24` message types), strict schema (`.strictObject()`), `maxMessageBytes` default `16384` (bounds `512..65536`), `maxConcurrentRequests: 1`. | Actual UART/USB CDC throughput and Wi-Fi WebSocket frame latency under sustained polling on target hardware. |
| **Framing** | Web Serial: UTF-8 JSON terminated by `\n` (strict UTF-8, `fatal: true`). Wi-Fi WebSocket: 1 UTF-8 JSON envelope per frame. | USB CDC buffer sizing and DMA watermark tuning on ESP-IDF to avoid partial-frame stalls under high-rate bursts. |
| **Diagnostic Safety** | Read-only modes `01`, `02` (`frameNumber: 0`), `03`, `07`, `09` (`00`, `02`, `04`), `0A`; Mode `04` blocked on `physical`/`unknown` adapters; `rawBytes === rawHex`; strict `targetEcuAddress` regex; `timeoutMs` `100..30000`. | Firmware flash-protection / secure-boot / debug-interface lockdown mechanisms for production units. |
| **Protocol Provenance** | `physically_verified` requires `protocolSource: "physical_communication"` and a concrete `activeProtocol`; static capabilities/config never verify a vehicle bus. | Physical bus negotiation timings across diverse Japanese domestic (`JDM`), reconditioned (`BD_IMPORT`), and global ECUs. |
| **MCU Silicon** | Classic ESP32, ESP32-S3, and ESP32-C3 integrate 2.4 GHz Wi-Fi and an internal TWAI (CAN 2.0A/2.0B controller) peripheral (no built-in transceiver). | Exact GPIO pin assignments per chosen PCB revision, thermal margin in enclosed OBD-II dongles, and RF antenna clearance. |
| **Vehicle Compatibility** | Standard SAE J1979 / ISO 15765-4 CAN and future ISO 9141-2 / ISO 14230-4 K-Line definitions exist in `ProtocolId`. | **Not guaranteed across all Japanese vehicles.** Pre-OBD-II and proprietary JDM protocols (JOBD, SSM-I, DDL-1/2, MUT-II) are out of scope unless verified later. |
| **Automotive Electrical** | OBD-II Pin 16 provides unswitched nominal 12 V battery supply; Pins 4/5 are chassis/signal ground; Pins 6/14 are CANH/CANL; Pin 7 is K-Line. | Exact load-dump clamping, cold-crank hold-up, and ISO 7637-2 / ISO 16750-2 compliance cannot be claimed without lab surge testing. |
| **Pricing (BDT)** | *None confirmed.* | All BDT component prices in Section 13 are rough estimates requiring local supplier verification in Dhaka/Bangladesh. |

---

## 2. Target Hardware Evaluation & Microcontroller Recommendation

### 2.1 Variant Comparison (Classic ESP32 vs. ESP32-S3 vs. ESP32-C3)

> **Critical Hardware Facts:**
> 1. **TWAI is a Controller Only:** The ESP32 TWAI (Two-Wire Automotive Interface) peripheral implements the ISO 11898-1 data-link controller logic (`TX`/`RX` digital logic signals at 3.3 V) — it does **not** include a physical differential CAN transceiver. An external CAN transceiver IC (Section 4) is mandatory.
> 2. **Do Not Assume Uniform Board Pinouts or USB Hardware:** Different third-party dev boards expose different strapping pins, PSRAM pins, and USB-to-UART chips. Pin assignments must be validated against the exact module datasheet and board schematic before fabrication.

| Criterion | Classic ESP32 (`ESP32-WROOM-32` / DevKitC) | **ESP32-S3** (`ESP32-S3-DevKitC-1` / WROOM-1 N8R2 or N16R8) | ESP32-C3 (`ESP32-C3-DevKitM-1` / SuperMini) |
| --- | --- | --- | --- |
| **CPU Architecture** | Dual-core Xtensa LX6 (up to 240 MHz) | Dual-core Xtensa LX7 (up to 240 MHz) | Single-core 32-bit RISC-V (up to 160 MHz) |
| **Internal SRAM / PSRAM** | 520 KB SRAM; no PSRAM on standard WROOM-32 (WROVER adds PSRAM) | 512 KB SRAM + widely available 2 MB–8 MB Octal/Quad PSRAM (`N8R2` / `N16R8`) | 400 KB SRAM; no PSRAM |
| **Flash (Typical)** | 4 MB | 8 MB–16 MB | 4 MB |
| **Wi-Fi** | 2.4 GHz 802.11b/g/n | 2.4 GHz 802.11b/g/n | 2.4 GHz 802.11b/g/n |
| **Native USB** | **None.** Requires external USB-UART bridge (`CP2102`, `CH340`, `FT232`). | **Native USB-OTG Full-Speed + integrated USB-Serial-JTAG** (often dual USB-C ports on DevKitC-1). | **Integrated USB-Serial-JTAG** (native CDC serial + JTAG; no full USB-OTG host). |
| **TWAI (CAN) Controller** | 1x TWAI controller (CAN 2.0A/B, up to 1 Mbps, no CAN-FD). | 1x TWAI controller (CAN 2.0A/B, up to 1 Mbps, no CAN-FD). | 1x TWAI controller (CAN 2.0A/B, up to 1 Mbps, no CAN-FD). |
| **GPIO & Pin Constraints** | 34 GPIOs; GPIO34–39 are input-only; GPIO6–11 used by SPI flash; strapping pins (GPIO0, 2, 5, 12, 15). | Up to 45 GPIOs; GPIO19/20 reserved for USB D-/D+; Octal PSRAM variants reserve GPIO33–37; strapping pins (GPIO0, 3, 45, 46). | Fewer GPIOs (~22); USB uses GPIO18/19; strapping pins (GPIO2, 8, 9) restrict clean expansion with CAN + K-Line + LEDs. |
| **Ecosystem (ESP-IDF / Tooling)** | Very mature (`driver/twai.h`, FreeRTOS, mbedTLS, Arduino/ESP-IDF v5.x). | Mature first-class ESP-IDF v5.x support (`driver/twai.h`, TinyUSB, mbedTLS, JTAG debug). | Mature ESP-IDF v5.x support, though single-core CPU shares Wi-Fi/TLS and bus ISRs. |
| **Bangladesh Availability & Cost** | **Highest local stock** in Dhaka hobbyist/electronics markets; lowest board cost. | **Available** via Dhaka robotics/import suppliers at moderate cost; check exact flash/PSRAM variant (`N8R2` vs `N16R8`). | **Widely available** (especially SuperMini clones) at low cost; clone quality varies noticeably. |
| **Key Hardware Limitations** | External UART bridge baud bottlenecks & clone CH340 driver quirks; higher sleep power on older silicon revs; ADC non-linearity. | Larger module footprint; Octal PSRAM reserves GPIO33–37; 3.3 V GPIO only; no CAN-FD. | Tight RAM ceiling once Wi-Fi + TLS (`wss://`) + `cJSON` (16 KB frames) + ISO-TP run together; single core adds jitter risk to bit-timed K-Line init; fewer spare GPIOs. |

### 2.2 Recommendation

- **Recommended Primary Architecture Target:** **ESP32-S3** (e.g., `ESP32-S3-WROOM-1-N8R2` / `ESP32-S3-DevKitC-1` for bench prototyping, migrating to a bare `ESP32-S3-WROOM-1` module on custom PCBs).
  - **Reasoning:**
    1. **Dual-core separation:** FreeRTOS can pin Wi-Fi/TCP/WebSocket/TLS tasks to Core 0 while reserving Core 1 for deterministic CAN TWAI/ISO-TP, K-Line timing, safety enforcement, and request timeouts.
    2. **Native USB + Debug Separation:** Integrated USB-Serial-JTAG alongside USB-OTG eliminates external USB-UART bridge bottlenecks (`115200`/`921600` baud framing limits) for Web Serial and lets developers debug logs over JTAG/UART while keeping the protocol channel clean.
    3. **Memory Headroom:** 512 KB internal SRAM plus 2–8 MB PSRAM ensures safe handling of `16 KB` protocol envelopes (`ESP32_DEFAULT_MAX_MESSAGE_BYTES`), multi-frame ISO-TP reassembly, and future TLS (`mbedTLS` / `wss://`) session buffers without OOM pressure.
- **Pragmatic Secondary / Bench Fallback:** **Classic ESP32 (`ESP32-WROOM-32`)** is an acceptable cost-sensitive fallback for early bench experiments in Bangladesh if local ESP32-S3 stock is delayed, provided an external UART bridge (`CP2102` preferred over cheap `CH340` clones) is used and PSRAM is not required for TLS.
- **Not Recommended as Primary Target:** **ESP32-C3** is discouraged for the main production adapter because its single core, 400 KB SRAM ceiling, and restricted GPIO count leave minimal margin when running Wi-Fi + TLS WebSocket + strict JSON validation + future K-Line timing concurrently.

---

## 3. System Hardware Block Diagram

```text
+---------------------------------------------------------------------------------------------------+
|                                   VEHICLE OBD-II J1962 CONNECTOR                                  |
|  Pin 16: VBAT (12V nom, 6-28V faults)   Pin 4: Chassis GND   Pin 5: Signal GND                    |
|  Pin 6: CANH   Pin 14: CANL             Pin 7: K-Line (Stage 2)   Pin 15: L-Line (Opt Stage 2)    |
+-------+-------------------------+-------------------+--------------------------+------------------+
        |                         |                   |                          |
        v                         v                   v                          v
+-------------------------------+ | +----------------------------------+ +--------------------------+
| AUTOMOTIVE POWER & PROTECTION | | | STAGE 1: CAN PHYSICAL INTERFACE  | | STAGE 2: K-LINE EXPANSION|
| - Fuse / PPTC Overcurrent     | | | - Automotive CAN TVS Diode Array | | (Modular / Populated Opt)|
| - Reverse Polarity (P-MOSFET  | | | - Common-Mode Choke + Split Cap  | | - Transient Protection   |
|   or Ideal Diode; Schottky    | | | - NO permanent 120R terminator!  | | - 510 Ohm VBAT Pull-up   |
|   for bench proto only)       | | | - Transceiver: TJA1051T/3 (5V    | | - L9637D / MC33660 IC    |
| - Automotive Load-Dump TVS    | | |   bus + 3.3V VIO) or MCP2562     | | - 3.3V UART + L-Line Out |
| - Pi Filter & Bulk Hold-Up    | | |   (SN65HVD230 bench proto only)  | |   (Never direct GPIO!)   |
| - Wide-Vin Buck (40-60V -> 5V)| | +-----------------+----------------+ +------------+-------------+
| - 3.3V LDO/Buck + Star GND    | |                   | TXD, RXD, STBY/S             | UART TX/RX, EN
+-------+-----------------------+ |                   | (3.3V Logic + Boot Pull-up)  | (3.3V Logic)
        | 3.3V (ESP) & 5V (VIO/Bus)                   v                              v
        +------------------------>+-----------------------------------------------------------------+
                                  |                  ESP32-S3 SoC (3.3V Domain)                     |
                                  |  - TWAI Controller (ISO 11898-1 CAN 2.0A/B)                     |
                                  |  - UART Peripheral (Future K-Line)                              |
                                  |  - Hardware BOD + Task Watchdog + Status LEDs + Mode Button     |
                                  |  - Native USB CDC (Web Serial) / 2.4 GHz Wi-Fi (WebSocket)      |
                                  +--------------------------+---------------------------+----------+
                                                             | USB-C (NDJSON)            | Wi-Fi WS
                                                             v                           v
                                                    +-------------------------------------------+
                                                    |    KurumaDiag Browser PWA (Host Engine)   |
                                                    +-------------------------------------------+
```

---

## 4. CAN Hardware Subsystem (Stage 1 — ISO 15765-4)

### 4.1 CAN Transceiver Evaluation

| Feature | **SN65HVD230** (TI) | **TJA1051T/3** (NXP) — *Recommended* | **MCP2562** (Microchip) — *Second Source* |
| --- | --- | --- | --- |
| **Supply Voltage (Bus Side)** | `3.3 V` single supply | `4.5 V – 5.5 V` (`VCC`) | `4.5 V – 5.5 V` (`VDD`) |
| **Logic I/O Level (`VIO`)** | `3.3 V` | **`3.3 V` compatible via `VIO` pin (`2.8–5.5 V`)** *(Note: plain `TJA1051T` without `/3` lacks `VIO` and outputs `5 V` RXD!)* | **`1.8 V – 5.5 V` via dedicated `VIO` pin** |
| **Standby / Silent Behavior** | Pin 8 (`Rs`): ground = high-speed, resistor = slope control, `VCC` = listen-only/low-current standby. | Pin 8 (`S`): high = Silent mode (transmitter disabled, RX active, ultra-low bus disturbance); low = Normal mode. | Pin 8 (`STBY`): high = Standby (low power, TX disabled); low = Normal mode. |
| **Bus Pin Fault Protection** | Lower absolute maximum bus fault tolerance (`-2 V` to `+7 V` nominal continuous on some grades; vulnerable to 12 V/24 V shorts without heavy external clamping). | High automotive robustness (`±58 V` bus-pin fault tolerance on automotive `TJA1051` family, strong ESD, TXD dominant timeout). | High bus-pin fault tolerance (`-40 V` to `+40 V` / ESD rated), TXD permanent-dominant timeout. |
| **Automotive Suitability** | **Bench / low-voltage prototype only.** Cheap modules are widely available in BD, often using remark/clone ICs. | **Production-conscious automotive primary choice.** Requires `5 V` + `3.3 V` rails, readily available as SOIC-8 (`TJA1051T/3`). | **Production-conscious automotive alternative** if `TJA1051T/3` stock is constrained. |

- **Critical Logic-Level Rule:** Never use a 5 V-only transceiver (such as `MCP2551` or non-`/3` `TJA1051T`) directly tied to ESP32 GPIOs—a 5 V `RXD` output exceeds the ESP32-S3's 3.6 V absolute maximum pin rating. Always specify **`TJA1051T/3`** (or **`MCP2562`**) with `VIO` connected to the `3.3 V` ESP32 rail.

### 4.2 TWAI Interface & Bus-Side Protection

- **Digital Interface (3.3 V domain):**
  - `ESP32 TWAI_TX` -> `TXD` (with a `10 kΩ` pull-up to `3.3 V` so TXD never floats dominant during bootloader reset).
  - `ESP32 TWAI_RX` <- `RXD` (direct 3.3 V CMOS connection via `VIO`).
  - `ESP32 GPIO_CAN_SILENT` -> `S` / `STBY` (with an external `10 kΩ` pull-up to `3.3 V` so the transceiver boots in **Silent/Standby mode** and cannot inject spurious frames onto the vehicle CAN bus during power-up, flash, or brownout).
- **Bus-Side Interface (`CANH` / `CANL`):**
  - `CANH` -> Split-termination/filtering (optional RF decoupling) -> Common-mode choke (CAN-rated ~51–100 µH) -> Automotive bidirectional CAN TVS diode array (e.g., `PESD1CAN` / `NUP2105L` class, low capacitance `< 30 pF` to preserve 500 kbps signal integrity) -> OBD-II **Pin 6 (`CANH`)** and **Pin 14 (`CANL`)**.
  - **Unsafe Practice Prohibited:** Never wire ESP32 pins directly to OBD-II pins, and never deploy a vehicle-connected adapter without transient clamping and silent-on-boot transceiver control.

### 4.3 Why the Adapter MUST NOT Permanently Add a 120 Ω Termination Resistor

- A standard ISO 11898 / ISO 15765-4 vehicle CAN bus already has **two `120 Ω` termination resistors** installed permanently inside vehicle modules at opposite ends of the main trunk (`120 Ω || 120 Ω = 60 Ω` nominal differential load).
- An OBD-II diagnostic adapter connects as a **short high-impedance stub**, **not** an end-of-trunk node.
- Installing a permanent `120 Ω` resistor inside the adapter puts a third `120 Ω` resistor in parallel (`60 Ω || 120 Ω = 40 Ω`), overloading ECU CAN transceivers, reducing differential voltage swing, distorting signal edges, and potentially triggering vehicle communication DTCs or limp behavior.
- **Requirement:** Do **not** populate a permanent `120 Ω` resistor between `CANH` and `CANL`. For **isolated lab bench testing** (e.g., single desktop ECU simulator without an existing terminated harness), provide an **unpopulated `120 Ω` footprint or clearly labeled `BENCH TERM` jumper** left **OPEN by default**.

---

## 5. K-Line Expansion Architecture (Stage 2 — ISO 9141-2 & ISO 14230-4 KWP2000)

Stage 2 legacy support is isolated into a **modular physical-layer expansion block** (either a plug-in daughterboard header or an unpopulated secondary PCB area) so Stage 1 CAN bring-up remains simple and low-risk.

### 5.1 K-Line Transceiver Evaluation & Electrical Rules

| Criterion | **L9637D** (ST) — *Recommended* | **MC33660** (NXP) | **Si9243AEY** (Vishay) |
| --- | --- | --- | --- |
| **Bus Voltage Support** | Up to ~36–40 V battery (`VS`) | Wide automotive `VBAT` | Wide automotive `VBAT` |
| **Logic Interface** | `3.3 V` / `5 V` (`VCC`) UART `TX`/`RX` | `5 V` typical (requires divider/shifter for 3.3 V ESP32!) | `VDD` (`4.5–5.5 V`, needs level translation to 3.3 V ESP32!) |
| **Protection** | Integrated thermal shutdown, short-circuit current limiting, reverse-battery protection. | Fault-protected single-wire K-Line transceiver. | Over-temperature & short-to-battery protection. |
| **Notes** | Very common in automotive OBD-II adapters; `VCC` accepts `3.3 V` directly on `L9637D` (verify datasheet `VCC` min/max when finalizing schematic). | Older automotive part; requires careful `5 V` -> `3.3 V` RX level shifting. | Higher unit cost; requires `5 V` logic interface translation. |

- **Mandatory Physical-Layer Rules:**
  1. **Never connect ESP32 GPIOs directly to 12 V K-Line (Pin 7) or L-Line (Pin 15)**—not even via simple resistor dividers (no load-dump survivability, fails ISO threshold hysteresis, and risks destroying the SoC).
  2. **510 Ω Pull-up Resistor:** ISO 9141-2 / ISO 14230-4 specifies a `510 Ω` pull-up resistor from K-Line to `VBAT` (rated appropriately for continuous short-to-ground power dissipation, e.g., switchable via high-side MOSFET or `>= 0.5 W` pulse-rated, plus series protection).
  3. **Optional L-Line (Pin 15):** Older ISO 9141-2 vehicles require synchronized 5-baud wakeup on both K-Line and L-Line (unidirectional TX-only driver from MCU through a protected open-collector stage).
  4. **Deterministic Timing:** 5-baud initialization (`200 ms` per bit = ~2.0 s handshake) and KWP2000 fast-init (`25 ms` low / `25 ms` high) plus P1/P2/P3/P4 inter-byte timings must use hardware timers / dedicated UART ISR handling isolated from Wi-Fi task jitter.
  5. **Truthful Capability Flag:** Firmware must report `klineHardwareAvailable: false` and exclude `iso_9141_2` and `iso_14230_4_kwp2000` from `supportedProtocols` whenever the K-Line module is unpopulated or fails hardware presence checks.

---

## 6. Automotive Power & Protection Subsystem

### 6.1 Automotive Electrical Environment Risks (OBD-II Pin 16)

- **Normal Operating Range:** `11.5 V – 14.8 V` (engine off vs. alternator charging).
- **Cold-Crank Sag:** Drops down to `~6 V` (or lower on weak batteries) during starter engagement.
- **Jump-Start / 24 V Fault:** Exposure up to `24 V – 28 V` continuously during accidental jump-starts or commercial systems.
- **Load Dump & Inductive Transients:** High-energy positive spikes (up to `40 V – 60 V+` suppressed or higher unsuppressed) and negative switching ringing from relays, ignition coils, and alternators.
- **Ground Handling (Pin 4 Chassis vs. Pin 5 Signal Ground):** Maintain a disciplined single-point star ground reference; avoid creating a low-impedance bridge across Pin 4 and Pin 5 that forces vehicle chassis starter/alternator current through the adapter PCB (use current-limiting/ferrite isolation or return primary buck power on Pin 4 while referencing precision signals cleanly, verifying no ground-offset conflict with CAN/K-Line).

### 6.2 Recommended Power Chain (Input -> Regulated Rails)

```text
OBD Pin 16 (VBAT)
  -> [PPTC Resettable Fuse]
  -> [Reverse Polarity: P-MOSFET + Gate Zener (or Ideal Diode)]
  -> [Automotive TVS Clamp (e.g., SMBJ28A/SM8S class) + Pi LC Filter + Bulk Cap]
  -> [Wide-Vin Automotive Buck Converter (Vin >= 42-60V -> 5.0V @ >= 1A)]
       |--> 5.0V Rail --> CAN Transceiver VCC (TJA1051T/3)
       |--> [Low-Noise 3.3V LDO or High-Eff Buck (5.0V -> 3.3V @ >= 800mA)]
             |--> 3.3V Rail --> ESP32-S3 + Transceiver VIO + Status LEDs
```

- **Why Switching Buck + 3.3 V Regulator (Never Direct LDO):** At `14.4 V` input and `300–500 mA` peak Wi-Fi TX bursts, a linear `3.3 V` LDO (like an `AMS1117-3.3`) dissipates `(14.4 - 3.3) * 0.4 = 4.4 W`, causing immediate thermal shutdown or catastrophic short-circuit to the MCU, and will fail instantly on `24 V+` transients. A high-voltage switching buck (`>= 42–60 V` rating) keeps heat dissipation minimal across `6–28 V`.
- **Sleep / Standby Current & Ignition-Off Battery Drain:** OBD-II Pin 16 is **always-hot** on most vehicles. An active ESP32 Wi-Fi AP draws `~90–250 mA`, which can discharge a small JDM compact battery (`35–45 Ah`, e.g., Toyota Aqua/Vitz/Corolla auxiliary or main 12 V battery) if left plugged in for several days.
  - **Production Requirement:** Implement an idle timeout (e.g., `5–15 min` without client activity or CAN bus traffic) transitioning ESP32 into deep sleep (`< 100 µA`), placing CAN transceiver in standby (`< 20 µA`), and selecting an ultra-low quiescent current (`Iq < 50 µA`) buck converter—or adding a physical power switch on prototype enclosures.
- **Brownout & Safe Power-Down:** Configure ESP32 hardware Brownout Detector (`BOD`, e.g., `~2.8–3.0 V`), keep transceiver `S/STBY` pulled passive by hardware resistor during MCU reset/BOD, and avoid flash/NVS writes during active diagnostic loops so sudden dongle unplugging cannot corrupt firmware state.

### 6.3 Prototype Bench vs. Production Qualification Boundary

- **Prototype Bench Status:** Sufficient for `12 V` current-limited lab power supplies and controlled desktop CAN/ECU simulators when built with fuses, reverse-polarity protection, TVS diodes, and `40 V+` buck converters.
- **Production Qualification Gap:** A schematic alone does **not** achieve automotive compliance. Production deployment requires accredited verification against **ISO 7637-2** (conducted transients/load dump), **ISO 16750-2** (voltage dips/jumps/thermal shock), **ESD (IEC 61000-4-2 / ISO 10605)**, and **AEC-Q100 / AEC-Q200** qualified component BOMs. **Do not claim automotive standards compliance prior to lab test certification.**

---

## 7. Firmware Architecture & Module Dependency Diagram

**Recommended Firmware Stack:** **ESP-IDF v5.x (C/C++ on FreeRTOS)** using native `driver/twai.h`, `esp_http_server` (WebSocket), TinyUSB / `driver/usb_serial_jtag.h`, `cJSON` (with strict unknown-key & depth checking), `mbedTLS`, and ESP Task Watchdog (`TWDT`).

### 7.1 Firmware Module Catalog (17 Modules)

| # | Module | Primary Responsibility |
| --- | --- | --- |
| 1 | **HAL (`hal_*`)** | Configures pins, TWAI peripheral, UART, USB Serial/JTAG/OTG, Wi-Fi/Netif, hardware timers, BOD, and NVS flash access. |
| 2 | **Transport Comms (`transport_comms`)** | Abstracts USB Serial byte stream and Wi-Fi WebSocket frames behind a uniform RX/TX ring-buffer interface enforcing `maxMessageBytes`. |
| 3 | **JSON Protocol Parser & Framing (`protocol_codec`)** | Enforces strict UTF-8 decoding, `\n` NDJSON framing (Serial) or 1-envelope-per-frame (WS), strict object parsing (rejecting unknown keys), and oversized frame discard + boundary recovery. |
| 4 | **Handshake & Version Negotiation (`handshake_mgr`)** | Handles `hello` -> `hello_ack` + `protocol_version_supported` (using exact matching `correlationId` and `negotiatedProtocolVersion`) or `protocol_version_unsupported`. |
| 5 | **Adapter Info (`adapter_info_svc`)** | Answers `get_adapter_info` with `adapter_info` (`adapterKind: "physical"`, `adapterId`, `firmwareVersion`, `hardwareRevision`, `maxMessageBytes`, current `protocolState`). |
| 6 | **Capability Discovery (`capability_svc`)** | Answers `get_capabilities` with truthful hardware flags (`canSupported`, `klineHardwareAvailable`, `transceiverPresent`, `electricalProtectionDeclared`, `maxConcurrentRequests: 1`, `supportedProtocols`, `supportedServices`). |
| 7 | **Connection Lifecycle (`lifecycle_mgr`)** | Manages adapter session state (`uninitialized` -> `handshake_complete` -> `connecting` -> `connected` -> `disconnected` / `error`), increments `connectionEpoch`, runs physical bus negotiation on `connect`, and aborts active jobs on `disconnect`. |
| 8 | **CAN Physical Layer (`twai_driver`)** | Configures TWAI bit timing (`500 kbps` / `250 kbps`), 11-bit/29-bit acceptance filters, transceiver silent/normal GPIO, error counters (`TEC`/`REC`), and bus-off recovery. |
| 9 | **ISO-TP (`isotp_engine`)** | Implements ISO 15765-2 Single Frame (`SF`), First Frame (`FF`), Flow Control (`FC`), and Consecutive Frame (`CF`) segmentation/reassembly with `N_As`/`N_Bs`/`N_Cr` timeouts and bounded RX buffers. |
| 10 | **OBD-II Service Handler (`obd_handler`)** | Dispatches validated allowlisted SAE J1979 commands over the active bus layer, captures verbatim `rawResponseBytes`/`rawResponseHex`, `ecuAddress`, and `responseTimeMs`, and classifies `7F` negative responses vs. bus failures without decoding PIDs/DTCs. |
| 11 | **K-Line Extension Interface (`kline_ext`)** | Abstract bus-driver vtable for future Stage 2 ISO 9141-2 / ISO 14230-4 UART + 5-baud/fast-init implementation; returns `UNSUPPORTED_OPERATION` when `klineHardwareAvailable === false`. |
| 12 | **Request Queue (`diag_arbiter`)** | Enforces strict single-in-flight serialization (`maxConcurrentRequests: 1`), immediately rejecting overlapping `diagnostic_request` envelopes with `ADAPTER_BUSY`. |
| 13 | **Cancellation & Timeouts (`cancel_timeout_mgr`)** | Binds `timeoutMs` (`100..30000`) timers per active request, emits `request_timeout` on expiry, handles `diagnostic_cancel`, halts ISO-TP/bus waiting, and reports truthful `wireStopped` in `diagnostic_cancelled`. |
| 14 | **Heartbeat & Status (`health_monitor`)** | Responds to `heartbeat` (`heartbeat_ack` with monotonic uptime) and `status_request` (`status_update`), and emits unsolicited `status_update` / `connection_error` on physical bus loss. |
| 15 | **Safety Policy (`safety_policy`)** | **Independent firmware-side gatekeeper**: validates allowlisted modes/PIDs, hard-blocks Mode `04` on physical firmware, verifies `rawBytes === rawHex`, enforces `targetEcuAddress` regex, and blocks raw CAN/AT/UDS/security/flashing. |
| 16 | **Logging & Diagnostics (`diag_log`)** | Records bounded internal ring-buffer fault counters and strips sensitive fields (`password`, `secret`, `token`, `ssid`, `psk`, `auth`, etc.) from any error metadata sent on wire. |
| 17 | **Watchdog & Recovery (`watchdog_mgr`)** | Feeds FreeRTOS `TWDT` across critical tasks, resets stuck bus states, transitions transceiver to silent mode on fault, and triggers deterministic recovery/disconnect. |

### 7.2 Module Dependency & FreeRTOS Task Architecture

```text
+--------------------------- Core 0 (Comms & Protocol) ---------------------------+
|  Transport Comms (USB Serial NDJSON / Wi-Fi WebSocket)                          |
|       |                                                                         |
|       v                                                                         |
|  JSON Protocol Parser & Framing  <--->  Logging & Diagnostics                   |
|       |                                                                         |
|       +--> Handshake & Version Negotiation                                      |
|       +--> Adapter Info  |  Capability Discovery  |  Heartbeat & Status         |
|       +--> Connection Lifecycle  <--->  Watchdog & Recovery                     |
|       +--> Safety Policy  --->  Request Queue (maxConcurrentRequests = 1)       |
+---------------------------------------+-----------------------------------------+
                                        | FreeRTOS Queue / Event Group
                                        v
+--------------------------- Core 1 (Bus & Real-Time) ----------------------------+
|  Cancellation & Timeouts  <--->  OBD-II Service Handler (Raw Bytes Only)        |
|                                       |                                         |
|                        +--------------+--------------+                          |
|                        v                             v                          |
|                 ISO-TP Engine               K-Line Extension Interface          |
|                        |                    (Stage 2 Stub / Future Driver)      |
|                        v                             |                          |
|               CAN Physical Layer (TWAI)              |                          |
|                        |                             |                          |
|                        +--------------+--------------+                          |
|                                       v                                         |
|                                      HAL                                        |
+---------------------------------------------------------------------------------+
```

---

## 8. Protocol Compatibility Matrix (`v1.0.0`)

Every message must conform strictly to `packages/adapter-interface/src/esp32/messages.ts` (`ESP32_MESSAGE_TYPES`).

### 8.1 Message Matrix (All 24 Envelope Types)

| Direction | Message `type` | Mandatory `correlationId` | Firmware Action & Response Contract |
| --- | --- | --- | --- |
| Host -> ESP32 | `hello` | Yes | Validate `preferredProtocolVersions`; select mutually supported version (`"1.0.0"`). |
| ESP32 -> Host | `hello_ack` | Yes (matches `hello`) | First handshake response; `protocolVersion` must equal `negotiatedProtocolVersion`. |
| ESP32 -> Host | `protocol_version_supported` | Yes (matches `hello`) | Must immediately follow `hello_ack` with identical `correlationId` & `selectedVersion`. |
| ESP32 -> Host | `protocol_version_unsupported` | Yes (matches `hello`) | Returned instead of `hello_ack` if no mutual version exists (`error.code = UNSUPPORTED_PROTOCOL_VERSION`). |
| Host -> ESP32 | `get_adapter_info` | Yes | Requires completed handshake; returns identity, `adapterKind: "physical"`, `firmwareVersion`, `protocolState`. |
| ESP32 -> Host | `adapter_info` | Yes (matches request) | Payload carries strict `.strictObject()` metadata matching negotiated capabilities. |
| Host -> ESP32 | `get_capabilities` | Yes | Requires completed handshake; queries truthful hardware flags and supported protocols/services. |
| ESP32 -> Host | `capabilities` | Yes (matches request) | `canSupported`, `klineHardwareAvailable`, `transceiverPresent`, `maxConcurrentRequests: 1`, no `'04'` for physical. |
| Host -> ESP32 | `connect` | Yes | Initiates physical bus negotiation (`preferredProtocol`, `timeoutMs`); returns `connected` or `connection_error`. |
| ESP32 -> Host | `connected` | Yes (matches `connect`) | Increments `connectionEpoch`; emits truthful `protocolState`. |
| Host -> ESP32 | `diagnostic_request` | Yes (`requestId`) | Must run Safety Policy + `diag_arbiter` (`1` active); executes bus TX/RX; returns `diagnostic_response`. |
| ESP32 -> Host | `diagnostic_response` | Yes (matches `requestId`) | Returns verbatim `rawResponseHex` & `rawResponseBytes`, `outcomeStatus`, `dataQuality`, `ecuAddress`, `protocolState`. |
| Host -> ESP32 | `diagnostic_cancel` | Yes (`targetRequestId`) | Requests abort of matching active diagnostic operation; emits `diagnostic_cancelled` (or `diagnostic_response` if already completed). |
| ESP32 -> Host | `diagnostic_cancelled` | Yes (`targetRequestId`) | Confirms cancellation, accurate `wireStopped` boolean, and `REQUEST_CANCELLED`. |
| Host -> ESP32 | `heartbeat` | Yes | Liveness ping carrying `sequence`; updates idle-sleep watchdog timer. |
| ESP32 -> Host | `heartbeat_ack` | Yes (matches `heartbeat`) | Echoes `sequence` + monotonic `uptimeMs` + active `connectionEpoch`. |
| Host -> ESP32 | `status_request` | Yes | Requests immediate lifecycle snapshot (`includeProtocolState`). |
| ESP32 -> Host | `status_update` | Conditional* | Sent in reply to `status_request` (with `correlationId`) or unsolicited on bus/link changes. |
| Host -> ESP32 | `disconnect` | Yes | Aborts any active bus exchange, places transceiver in silent mode, resets session bus link. |
| ESP32 -> Host | `disconnected` | Conditional* | Confirms clean disconnect (`correlationId` when replying to `disconnect`; optional if link dropped). |
| ESP32 -> Host | `connection_error` | Optional | Sent when `connect` fails (`correlationId` attached) or physical link drops unrecoverably. |
| ESP32 -> Host | `request_timeout` | Yes (matches `requestId`) | Emitted when a `diagnostic_request` exceeds `timeoutMs` (`error.code = REQUEST_TIMEOUT`). |
| ESP32 -> Host | `unsupported_operation` | Yes (matches request) | Emitted when an operation or service (e.g. Mode `04` or unpopulated K-Line) is blocked (`UNSUPPORTED_OPERATION`). |
| ESP32 -> Host | `error` | Optional | Generic protocol/framing error envelope (`INVALID_MESSAGE`, `ADAPTER_BUSY`, `INTERNAL_ADAPTER_FAILURE`, etc.). |

*\*`disconnected`, `connection_error`, `status_update`, and `error` allow optional `correlationId` when unsolicited; all other 20 message types require `correlationId`.*

### 8.2 Wire Error, Edge-Case & Provenance Rules

| Condition | Required Firmware Behavior |
| --- | --- |
| **Unknown `type`** | Reject frame; emit `error` with `INVALID_MESSAGE` (echo `correlationId` if safely parsed). |
| **Unsupported `protocolVersion`** | Pre-handshake `hello`: emit `protocol_version_unsupported` (`UNSUPPORTED_PROTOCOL_VERSION`). Post-handshake mismatch: reject with `UNSUPPORTED_PROTOCOL_VERSION` or `INVALID_MESSAGE`. |
| **Unknown / Extra JSON Fields** | Strictly reject (`.strictObject()` parity) with `INVALID_MESSAGE`; never silently ignore unrecognized safety-relevant keys. |
| **Malformed JSON or Invalid UTF-8** | Reject immediately with `INVALID_MESSAGE`; on Serial NDJSON, discard remaining bytes until next `\n` without breaking subsequent valid frames. |
| **Oversized Frame (`> maxMessageBytes`)** | Stop buffering immediately before heap exhaustion, discard remainder to delimiter/frame end, emit `INVALID_MESSAGE`. |
| **Duplicate / Stale / Out-of-Order `correlationId`** | Never re-execute bus commands for duplicate `correlationId`; reject out-of-order requests (e.g., `diagnostic_request` before `connect` -> `ADAPTER_DISCONNECTED`/`INVALID_MESSAGE`, overlapping `diagnostic_request` -> `ADAPTER_BUSY`). |
| **Protocol Provenance Honesty** | Report `protocolSource: "physical_communication"` and `verificationStatus: "physically_verified"` **only** after real physical link initialization + ECU response succeeds. Otherwise report `unverified` / `failed` with `activeProtocol: "unknown"` (or `"unsupported"`). Never fabricate physical verification from `hardwareCapabilities` or `configuredProtocol`. |

---

## 9. Diagnostic Safety Architecture (Independent Firmware Enforcement)

Browser-side validation is **not** a security boundary for physical hardware. A custom script, browser extension, or stale session could attempt to inject unsafe commands over Web Serial or WebSocket. Therefore, the ESP32 firmware **Safety Policy module** must independently validate every `diagnostic_request` before queueing any CAN or K-Line transmission:

1. **Strict Read-Only Service Allowlist (Matching `commandAllowlist.ts`):**
   - **Mode `01` (Current Powertrain Data):** Allowlisted PIDs only: `00`, `01`, `04`, `05`, `0B`, `0C`, `0D`, `0F`, `10`, `11` (`frameNumber` forbidden).
   - **Mode `02` (Freeze Frame Data):** Allowlisted PIDs (`00`, `02`, `04`, `05`, `0B`, `0C`, `0D`, `0F`, `10`, `11`) and **`frameNumber === 0` only** (`02 <PID> 00`).
   - **Mode `03` (Confirmed DTCs):** Exact 1-byte command `03` (no PID/subfunction).
   - **Mode `07` (Pending DTCs):** Exact 1-byte command `07`.
   - **Mode `09` (Vehicle Info):** Read-only PIDs `00`, `02`, `04` only.
   - **Mode `0A` (Permanent DTCs):** Exact 1-byte command `0A`.
2. **Mode `04` Hard-Disabled on Physical Firmware:**
   - Firmware must **reject Mode `04` (Clear DTCs)** unconditionally (`UNSUPPORTED_OPERATION` via `unsupported_operation` or `error`) and must **never** list `'04'` in `capabilities.supportedServices`.
3. **Explicit Blocking of Dangerous & Unsupported Operations:**
   - Reject arbitrary raw CAN frames, ELM327 `AT` commands, UDS diagnostic session control (`0x10`), ECU reset (`0x11`), SecurityAccess (`0x27`), WriteDataByIdentifier (`0x2E`), InputOutputControlByIdentifier (`0x2F` actuator tests), RoutineControl (`0x31`), ECU programming/flashing (`0x34`, `0x36`, `0x37`), and communication control (`0x28`, `0x85`).
4. **Payload, Addressing & Timeout Bounds:**
   - `rawBytes` length `1..3`, each integer `0..255`, matching `rawHex` (`/^[0-9A-F]{2}( [0-9A-F]{2}){0,2}$/`) **byte-for-byte**.
   - `targetEcuAddress` (when provided) must match standard OBD-II functional/physical addresses only: `/^(?:7DF|7E[0-7]|18DB33F1|18DA[0-9A-F]{2}F1|33|10|18)$/`.
   - `timeoutMs` bounded strictly to `100..30000 ms`.
   - Enforce `maxConcurrentRequests: 1` and ISO-TP buffer size caps so malformed/flooded ECU frames cannot overflow ESP32 heap.

---

## 10. Protocol Support Strategy & Compatibility Boundaries

### 10.1 Staged Implementation Plan

- **Stage 1 (Primary CAN Bus — ISO 15765-4):**
  - Support `iso_15765_4_can_11bit_500kbps` (most common post-2008 OBD-II CAN), `iso_15765_4_can_29bit_500kbps`, `iso_15765_4_can_11bit_250kbps`, and `iso_15765_4_can_29bit_250kbps`.
  - Implement ISO-TP (ISO 15765-2) for multi-frame Mode `03`/`07`/`0A` DTC lists and Mode `09` VIN responses (`FF` + `FC` + `CF`).
  - During `connect`, execute disciplined bus discovery: passive listen check (avoid colliding with active bus) -> candidate bitrate/ID detection -> explicit SAE J1979 probe -> verify valid ECU response before setting `protocolSource: "physical_communication"` and `verificationStatus: "physically_verified"`.
- **Stage 2 (Legacy K-Line Expansion — ISO 9141-2 & ISO 14230-4 KWP2000):**
  - Target `iso_9141_2` and `iso_14230_4_kwp2000` only after Stage 1 CAN hardware/firmware is stable and the modular K-Line physical transceiver is installed and validated.

### 10.2 Honest Scope Disclaimer (Japanese Domestic / Reconditioned Vehicles)

- **KurumaDiag does NOT claim universal compatibility across Japanese vehicles.**
- Many pre-2008 or domestic-market (`JDM` / `BD_IMPORT`) Japanese vehicles (e.g., early Toyota JOBD/SDL, older Nissan DDL-1/DDL-2, legacy Honda/Subaru/Mitsubishi proprietary protocols, or non-OBD-II hybrid sub-ECUs) use proprietary electrical pins, non-standard baud rates, or OEM-specific commands not covered by standard ISO 15765-4 / SAE J1979.
- When a vehicle does not respond cleanly to standard protocol probes, firmware must preserve `activeProtocol: "unknown"` or `"unsupported"` rather than guessing or claiming support.

---

## 11. Connectivity Strategy & Browser PWA Transport Constraints

KurumaDiag's `v1.0.0` protocol is transport-independent, supporting NDJSON over USB Serial and single-envelope text frames over Wi-Fi WebSockets. However, real browser enforcement introduces strict platform constraints:

| Transport Option | Desktop Chrome / Edge | Android Chrome | iOS Safari | Key Engineering & Browser Constraints |
| --- | --- | --- | --- | --- |
| **USB Serial (Web Serial API)** | **Supported** (`HTTPS` or `localhost`, requires user click gesture) | **Unsupported natively** | **Unsupported** | Best determinism & lowest latency for desktop/laptop diagnostics; requires native USB CDC (`ESP32-S3`) or signed OS drivers (`CP2102`/`CH340`). |
| **Wi-Fi SoftAP + WebSocket (`ws://` / `wss://`)** | **Supported (with caveats*)** | **Supported (with caveats*)** | **Supported (with caveats*)** | **Critical Mixed-Content Blocker:** KurumaDiag as an installable PWA runs over `https://`. Modern browsers **block `ws://192.168.4.1` insecure WebSockets from an `https://` page**, and self-signed `wss://` certs fail unless manually trusted or proxied; SoftAP also disconnects the phone from mobile/Wi-Fi internet (verify cellular data fallback behavior per OS). |
| **Wi-Fi Station (STA) + Local LAN WebSocket** | **Supported (with caveats*)** | **Supported (with caveats*)** | **Supported (with caveats*)** | Useful for workshop bench testing on a shared router/hotspot; faces the same `https://` -> `ws://` Mixed Content & Private Network Access (`PNA`) restrictions, plus mDNS/IP discovery friction. |

### 11.1 The `https://` PWA vs. Local ESP32 WebSocket Problem (Unresolved Design Constraint)

- **Fact:** Service Workers and PWA installation require **`https://`** (except `http://localhost`).
- **Fact:** Browsers block unencrypted `ws://` connections from `https://` origins, and embedding a public-CA private key inside ESP32 flash is insecure.
- **Architectural Implication:**
  - **Desktop:** USB Web Serial (`navigator.serial`) avoids TLS/Mixed-Content issues completely and should be the **Stage 1 primary desktop bring-up channel**.
  - **Mobile Wi-Fi (`Android Chrome` / `iOS Safari`):** Before implementing production Wi-Fi transport, an explicit architectural choice is required among: (a) user-trusted local TLS/self-signed cert flow (`wss://`), (b) native/Capacitor wrapper or local bridge relay, or (c) controlled local-origin deployment model for workshop use. No mobile browser `ws://` compatibility is claimed today.

---

## 12. Prototype vs. Production Requirements, Risks, & Roadmap

### 12.1 Prototype Bench vs. Production-Conscious Build

| Area | Prototype / Bench Bring-Up | Production-Conscious Automotive Target |
| --- | --- | --- |
| **MCU Module** | `ESP32-S3-DevKitC-1` (N8R2/N16R8) | Custom PCB with `ESP32-S3-WROOM-1` module + PCB/external keepout antenna |
| **CAN Transceiver** | `TJA1051T/3` breakout (or `SN65HVD230` strictly for 3.3 V lab bench only) | `TJA1051T/3` (or `MCP2562`) + common-mode choke + automotive CAN TVS + boot silent pull-up |
| **Power Supply** | Lab 12 V PSU / USB 5 V + automotive buck module + Schottky diode + fuse | P-MOSFET/ideal-diode reverse polarity + automotive load-dump TVS + `42–60 V` AEC buck + `3.3 V` LDO + deep-sleep control |
| **Termination** | Jumper-selectable `120 Ω` for standalone bench ECU only (OPEN on vehicles) | No permanent `120 Ω` terminator; high-impedance stub |
| **Enclosure & Connector** | Open bench / 3D-printed housing + wired J1962 pigtail | Strain-relieved overmolded J1962 plug, thermal venting, vibration damping |
| **Compliance Claims** | Bench protocol verification only | Accredited ISO 7637-2 / ISO 16750-2 / ESD / FCC-BTRC RF / vehicle test matrix |

### 12.2 Technical Risks & Unresolved Engineering Decisions

1. **HTTPS PWA <-> Local ESP32 WebSocket Security Model:** Resolving `https://` mixed-content blocking for `ws://` vs. `wss://` certificate trust UX on Android Chrome and iOS Safari.
2. **Ignition-Off Parasitic Battery Drain:** Finalizing hardware wake-on-CAN / voltage-sense auto-sleep circuitry before leaving adapters plugged into customer cars.
3. **JDM / Bangladeshi Reconditioned Vehicle Diversity:** Many `BD_IMPORT` vehicles pre-2008 or hybrid models may use non-OBD-II protocols or multi-ECU functional `7DF` responses requiring strict ISO-TP multi-ECU RX buffer routing.
4. **USB CDC / Serial Behavior Across OSes:** Verifying Web Serial VID/PID permissions, line-ending behavior, and DTR/RTS auto-reset suppression (so opening Web Serial from Chrome does **not** inadvertently reboot the ESP32 into bootloader mode!).
5. **K-Line 5-Baud & L-Line Precision:** Confirming whether ESP32-S3 UART break/GPIO bit-bang meets ISO 9141-2 `±5 ms` timing tolerances reliably while FreeRTOS Wi-Fi interrupts are active.

### 12.3 Future Implementation Roadmap

1. **Milestone 3C (Bench Hardware & USB Bring-Up):** Assemble ESP32-S3 + `TJA1051T/3` + protection circuit on bench; implement `HAL`, `protocol_codec`, `handshake_mgr`, `safety_policy`, `twai_driver`, and `isotp_engine` in ESP-IDF; test over USB Web Serial against a bench CAN ECU simulator (never modifying safety restrictions).
2. **Milestone 3D (Browser Web Serial Transport):** Implement `WebSerialEsp32Transport` in KurumaDiag matching `DiagnosticTransport` and `MockEsp32Transport` contracts.
3. **Milestone 3E (Wi-Fi Transport & Power Management):** Solve `wss://`/PWA connectivity model, implement `WebSocketEsp32Transport`, and validate sleep/brownout behavior.
4. **Milestone 3F (Stage 2 K-Line Module & Field Validation):** Add modular `L9637D` K-Line hardware, implement `kline_ext`, and execute structured compatibility evidence capture for verified vehicle models.

---

## 13. Estimated Prototype Component Budget (BDT)

> **Important Budget Disclaimer:**
> The prices below are **rough, non-binding prototype estimates in Bangladeshi Taka (BDT)** for single-unit local/hobbyist sourcing. **None of these values are verified supplier quotes or live stock guarantees**; current availability and pricing must be verified with local Dhaka/Bangladesh electronics suppliers before purchasing.

| Subsystem | Component / Item | Qty | Rough Est. Unit Cost (BDT) | Notes / Verification Required |
| --- | --- | --- | --- | --- |
| **Compute** | ESP32-S3-DevKitC-1 (N8R2/N16R8) *(or classic ESP32 WROOM-32 fallback)* | 1 | `900 – 1,500` *(450–700 fallback)* | Verify genuine Espressif module, flash/PSRAM size, and dual USB-C routing. |
| **Stage 1 CAN** | `TJA1051T/3` or `MCP2562` IC/breakout *(or `SN65HVD230` lab bench module)* | 1 | `250 – 550` *(150–300 bench)* | Verify `VIO` 3.3 V support (`TJA1051T/3`, not plain `TJA1051T`). |
| **CAN Protection** | CAN TVS diode (`PESD1CAN` / `NUP2105L` eq.) + common-mode choke + passives | 1 set | `150 – 350` | Specialized SMD automotive parts may require order lead time. |
| **Power & Protection** | Automotive wide-Vin Buck (`40V+ -> 5V`), `3.3V` LDO, P-MOSFET/Schottky, SMBJ TVS, PPTC, caps | 1 set | `400 – 850` | Verify true `>= 40V` Vin rating (avoid 24V/28V max hobbyist LM2596 clones). |
| **Vehicle Connector** | J1962 OBD-II 16-pin Male Connector + shielded pigtail cable | 1 | `300 – 650` | Confirm all required pins populated (`4, 5, 6, 7, 14, 15, 16`). |
| **Prototyping** | Perfboard / custom proto PCB, headers, USB-C data cable, enclosure | 1 set | `350 – 750` | Add bench `120 Ω` jumper block for isolated simulator use only. |
| **Stage 1 Subtotal** | **CAN-Only Prototype Bench Build** | — | **`~2,350 – 4,650 BDT`** | Excludes shipping, multimeter/oscilloscope/CAN analyzer test tools. |
| **Stage 2 K-Line (Opt)** | `L9637D` IC, `510 Ω` pulse-rated pull-up, MOSFET/passives, header | 1 set | `300 – 700` | Optional Stage 2 module; verify genuine ST `L9637D` availability. |
| **Combined Est. Total** | **Stage 1 + Stage 2 Bench Prototype** | — | **`~2,650 – 5,350 BDT`** | Rough planning estimate only; verify current BD supplier pricing. |
