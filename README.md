# KurumaDiag — Japanese Automotive Diagnostic Platform (Milestone 2)

KurumaDiag is an offline-capable Progressive Web Application (PWA) and modular TypeScript workspace for OBD-II automotive diagnostics and vehicle compatibility intelligence, targeting Japanese domestic (`JDM`), Bangladeshi reconditioned import (`BD_IMPORT`), and international export (`GLOBAL`) vehicles.

> **Important Scope & Simulation Notice**
> - All diagnostic exchanges, ECU responses, DTCs, freeze-frame snapshots, and seeded vehicle fixtures in Milestones 1–2 are **simulated** in-memory via `@kurumadiag/simulator`.
> - Physical OBD-II hardware adapters (Bluetooth, Web Serial, ESP32), AI fault diagnosis, and manufacturer-specific proprietary ECU protocols are **not** implemented in this milestone.
> - Sample vehicle profiles are development fixtures (`simulated_example`) or user-entered unverified profiles (`unverified`) and do **not** represent verified real-world vehicle compatibility claims.

## Architecture

- `src/` — React 19 + TypeScript + Vite + Tailwind CSS v4 + Zustand + TanStack Query + Dexie v3 (IndexedDB) + Apache ECharts + Workbox PWA frontend, including cascading Vehicle Discovery (`My Garage`) and Vehicle Compatibility Detail views (`/garage/:id`).
- `packages/diagnostic-core` — Raw hex frame validation, SAE J1979 Mode `01`/`02`/`03`/`07`/`0A`/`09` decoders, structured PID `01` monitor readiness decoder, ISO 3779 VIN vs non-standard identifier validation, and Zod schemas.
- `packages/vehicle-data` — Normalized vehicle intelligence model separating Manufacturers (all 9 Japanese brands), Models, Generations, Model-Year Ranges, Market Variants (`JDM`, `BD_IMPORT`, `GLOBAL`), Engine Configurations, Transmission Configurations, ECU Profiles, Diagnostic Capability Profiles, and Compatibility Evidence provenance, plus `classifyVehicleIdentifier` and `discoverVehicleVariants`.
- `packages/adapter-interface` — Transport-agnostic `DiagnosticAdapter` contract.
- `packages/simulator` — Deterministic `SimulatedObdAdapter` with fault-injection controls (timeouts, malformed frames, ECU `7F` negative responses, connection failures).
- `backend/` — Minimal FastAPI + Pydantic + PostgreSQL session scaffold (`GET /api/health`).

## Prerequisites & Package Manager

This repository uses **`bun`** (`bun.lock` is committed at the repository root). Avoid generating `package-lock.json` or `pnpm-lock.yaml` so the lockfile stays consistent.

- Bun `>= 1.1` (or Node.js `>= 20` if running scripts after dependencies are installed)
- Python `>= 3.11` (optional, only if running the `backend/` FastAPI scaffold)

## Installation & Running

Install workspace dependencies using Bun:

```bash
bun install
```

Start the development server (port `3000`):

```bash
bun run dev
```

Run tests, type-checking, and production build:

```bash
bun run test
bun run lint
bun run build
```

*(If running in an environment where `node_modules` is already populated, `npm test`, `npm run lint`, and `npm run build` execute the same `vitest run`, `tsc --noEmit`, and `vite build` scripts defined in `package.json`.)*

## Backend Scaffold (Optional)

See [`backend/README.md`](./backend/README.md) for FastAPI setup and running `uvicorn app.main:app --reload --port 8000`.
