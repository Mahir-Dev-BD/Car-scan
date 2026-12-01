import { create } from 'zustand';
import type {
  AdapterConnectionState,
  AdapterInfo,
  AdapterLifecycleState,
  DiagnosticAdapter,
  ProtocolIdentificationResult,
} from '@kurumadiag/adapter-interface';
import {
  PRIMARY_SENSOR_PIDS,
  type DecodedPidReading,
  type DiagnosticSession,
  type PidCode,
  type RawDiagnosticExchange,
  type TelemetrySamplePoint,
} from '@kurumadiag/diagnostic-core';
import {
  SIMULATED_JAPANESE_VEHICLES,
  type VehicleProfile,
} from '@kurumadiag/vehicle-data';
import {
  SIMULATION_SCENARIOS,
  SimulatedObdAdapter,
  type FaultInjectionConfig,
  type SimulationScenarioId,
} from '@kurumadiag/simulator';
import { db, DEFAULT_SETTINGS, ensureDatabaseSeeded } from '../db/database';
import {
  pollSingleSensorPid,
  runFullDiagnosticScan,
} from '../services/diagnosticRunner';

export interface AppState {
  initialized: boolean;
  theme: 'light' | 'dark';
  unitSystem: 'metric' | 'imperial';
  pollingIntervalMs: number;
  selectedVehicleId: string;
  scenario: SimulationScenarioId;
  faultInjection: FaultInjectionConfig;
  connectionState: AdapterConnectionState;
  lifecycleState: AdapterLifecycleState;
  adapterInfo: AdapterInfo;
  protocolIdentification: ProtocolIdentificationResult;
  connectionError: string | null;
  isScanning: boolean;
  scanStepLabel: string;
  scanProgressPercent: number;
  isStreamingLive: boolean;
  liveReadings: Partial<Record<PidCode, DecodedPidReading>>;
  liveHistory: TelemetrySamplePoint[];
  currentScanSession: DiagnosticSession | null;
  liveExchanges: RawDiagnosticExchange[];
  lastClearedMessage: string | null;

  initializeApp: () => Promise<void>;
  setTheme: (theme: 'light' | 'dark') => void;
  setUnitSystem: (unitSystem: 'metric' | 'imperial') => void;
  setPollingIntervalMs: (ms: number) => void;
  selectVehicle: (vehicle: VehicleProfile) => Promise<void>;
  setScenario: (scenario: SimulationScenarioId) => void;
  updateFaultInjection: (partial: Partial<FaultInjectionConfig>) => void;
  connectAdapter: () => Promise<void>;
  disconnectAdapter: () => Promise<void>;
  startFullScan: (vehicle: VehicleProfile) => Promise<DiagnosticSession | null>;
  startLiveStream: (vehicle: VehicleProfile) => void;
  stopLiveStream: () => void;
  clearSimulatedDtcs: (vehicle: VehicleProfile) => Promise<void>;
  getAdapter: () => DiagnosticAdapter;
}

const defaultVehicle = SIMULATED_JAPANESE_VEHICLES[0];
const simulatedAdapter = new SimulatedObdAdapter({
  vehicleProfile: defaultVehicle,
  scenario: 'misfire_lean_fault',
  latencyMs: 35,
});

let liveIntervalHandle: ReturnType<typeof setInterval> | null = null;

function applyThemeClass(theme: 'light' | 'dark') {
  if (typeof document !== 'undefined') {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }
}

export const useAppStore = create<AppState>((set, get) => {
  simulatedAdapter.onAdapterEvent((event) => {
    if (event.type === 'lifecycle_changed') {
      set({
        lifecycleState: event.state,
        connectionState: simulatedAdapter.getStatus(),
        adapterInfo: simulatedAdapter.getInfo(),
        protocolIdentification: simulatedAdapter.getProtocolIdentification(),
        connectionError: event.error ? event.error.message : null,
        ...(event.state !== 'ready' && get().isStreamingLive
          ? { isStreamingLive: false }
          : {}),
      });
      if (event.state !== 'ready' && liveIntervalHandle) {
        clearInterval(liveIntervalHandle);
        liveIntervalHandle = null;
      }
    } else if (event.type === 'protocol_identified') {
      set({
        protocolIdentification: event.identification,
        adapterInfo: simulatedAdapter.getInfo(),
      });
    } else if (event.type === 'unexpected_disconnect') {
      get().stopLiveStream();
      set({
        connectionError: event.reason,
        protocolIdentification: simulatedAdapter.getProtocolIdentification(),
        adapterInfo: simulatedAdapter.getInfo(),
      });
    }
  });

  return {
    initialized: false,
    theme: 'light',
    unitSystem: 'metric',
    pollingIntervalMs: 1000,
    selectedVehicleId: defaultVehicle.identity.id,
    scenario: 'misfire_lean_fault',
    faultInjection: {
      injectTimeout: false,
      injectMalformedFrame: false,
      injectEcuError: false,
      forceConnectionFailure: false,
      forceInitializationFailure: false,
      forceProtocolUnknown: false,
      faultProbability: 1,
    },
    connectionState: simulatedAdapter.getStatus(),
    lifecycleState: simulatedAdapter.getLifecycleState(),
    adapterInfo: simulatedAdapter.getInfo(),
    protocolIdentification: simulatedAdapter.getProtocolIdentification(),
    connectionError: null,
    isScanning: false,
    scanStepLabel: '',
    scanProgressPercent: 0,
    isStreamingLive: false,
    liveReadings: {},
    liveHistory: [],
    currentScanSession: null,
    liveExchanges: [],
    lastClearedMessage: null,

    getAdapter: () => simulatedAdapter,

    initializeApp: async () => {
      if (get().initialized) return;
      await ensureDatabaseSeeded();
      const savedSettings = await db.settings.get('default');
      const merged = savedSettings ?? DEFAULT_SETTINGS;
      const vehicle =
        (await db.vehicles.get(merged.selectedVehicleId)) ?? defaultVehicle;
      simulatedAdapter.setVehicleProfile(vehicle);
      applyThemeClass(merged.theme);
      set({
        initialized: true,
        theme: merged.theme,
        unitSystem: merged.unitSystem,
        pollingIntervalMs: merged.pollingIntervalMs,
        selectedVehicleId: vehicle.identity.id,
        adapterInfo: simulatedAdapter.getInfo(),
        protocolIdentification: simulatedAdapter.getProtocolIdentification(),
      });
    },

    setTheme: (theme) => {
      applyThemeClass(theme);
      set({ theme });
      db.settings.update('default', { theme }).catch(() => {});
    },

    setUnitSystem: (unitSystem) => {
      set({ unitSystem });
      db.settings.update('default', { unitSystem }).catch(() => {});
    },

    setPollingIntervalMs: (pollingIntervalMs) => {
      set({ pollingIntervalMs });
      db.settings.update('default', { pollingIntervalMs }).catch(() => {});
      if (get().isStreamingLive) {
        const currentVehicleId = get().selectedVehicleId;
        const v =
          SIMULATED_JAPANESE_VEHICLES.find((x) => x.identity.id === currentVehicleId) ??
          defaultVehicle;
        get().stopLiveStream();
        get().startLiveStream(v);
      }
    },

    selectVehicle: async (vehicle) => {
      const currentLifecycle = get().lifecycleState;
      if (get().isStreamingLive) {
        get().stopLiveStream();
      }
      if (currentLifecycle !== 'disconnected') {
        await simulatedAdapter.disconnect('Vehicle profile switched');
      }
      simulatedAdapter.setVehicleProfile(vehicle);
      simulatedAdapter.resetScenarioDtcs();
      set({
        selectedVehicleId: vehicle.identity.id,
        adapterInfo: simulatedAdapter.getInfo(),
        protocolIdentification: simulatedAdapter.getProtocolIdentification(),
        liveReadings: {},
        liveHistory: [],
        currentScanSession: null,
        liveExchanges: [],
        connectionError: null,
        lastClearedMessage: null,
      });
      await db.settings.update('default', { selectedVehicleId: vehicle.identity.id });
    },

    setScenario: (scenario) => {
      simulatedAdapter.setScenario(scenario);
      set({
        scenario,
        lastClearedMessage: null,
      });
    },

    updateFaultInjection: (partial) => {
      const next = { ...get().faultInjection, ...partial };
      simulatedAdapter.setFaultInjection(next);
      set({ faultInjection: next });
    },

    connectAdapter: async () => {
      const current = get().lifecycleState;
      if (current !== 'disconnected' && current !== 'error') {
        return;
      }
      set({ connectionError: null, lastClearedMessage: null });
      try {
        await simulatedAdapter.connect({ timeoutMs: 2500 });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Failed to connect simulated adapter.';
        set({ connectionError: msg });
      }
    },

    disconnectAdapter: async () => {
      get().stopLiveStream();
      await simulatedAdapter.disconnect();
      set({ connectionError: null });
    },

    startFullScan: async (vehicle) => {
      if (get().lifecycleState !== 'ready') {
        set({
          connectionError:
            'Wait until the simulated OBD-II adapter reaches Ready state before starting a scan.',
        });
        return null;
      }

      set({
        isScanning: true,
        scanStepLabel: 'Initializing scan...',
        scanProgressPercent: 5,
        lastClearedMessage: null,
      });

      try {
        const scenarioLabel = SIMULATION_SCENARIOS[get().scenario].label;
        const { session } = await runFullDiagnosticScan(
          simulatedAdapter,
          vehicle,
          scenarioLabel,
          (stepLabel, percent) => {
            set({ scanStepLabel: stepLabel, scanProgressPercent: percent });
          }
        );

        const readingMap: Partial<Record<PidCode, DecodedPidReading>> = {};
        for (const r of session.pidReadings) {
          readingMap[r.pid] = r;
        }

        set((state) => ({
          isScanning: false,
          scanStepLabel: 'Scan complete',
          scanProgressPercent: 100,
          currentScanSession: session,
          liveReadings: { ...state.liveReadings, ...readingMap },
          liveHistory: [
            ...state.liveHistory,
            ...session.telemetrySeries,
          ].slice(-180),
          liveExchanges: [
            ...session.rawExchanges,
            ...state.liveExchanges,
          ].slice(0, 60),
        }));

        return session;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Diagnostic scan failed';
        set({
          isScanning: false,
          connectionError: message,
        });
        return null;
      }
    },

    startLiveStream: (vehicle) => {
      if (get().lifecycleState !== 'ready') {
        set({
          connectionError:
            'Connect the simulated adapter until Ready before starting live telemetry.',
        });
        return;
      }
      if (liveIntervalHandle) {
        clearInterval(liveIntervalHandle);
      }

      const pollOnce = async () => {
        if (get().lifecycleState !== 'ready') {
          get().stopLiveStream();
          return;
        }
        const batchReadings: Partial<Record<PidCode, DecodedPidReading>> = {};
        const newPoints: TelemetrySamplePoint[] = [];
        const newExchanges: RawDiagnosticExchange[] = [];

        for (const pid of PRIMARY_SENSOR_PIDS) {
          if (get().lifecycleState !== 'ready') break;
          try {
            const { reading, exchange } = await pollSingleSensorPid(
              simulatedAdapter,
              pid,
              vehicle
            );
            batchReadings[pid] = reading;
            newExchanges.push(exchange);
            if (reading.quality === 'valid' && reading.value !== null) {
              newPoints.push({
                timestamp: reading.timestamp,
                pid: reading.pid,
                value: reading.value,
                unit: reading.unit,
              });
            }
          } catch {
            // Adapter disconnected or cancelled mid-poll
          }
        }

        set((state) => ({
          liveReadings: { ...state.liveReadings, ...batchReadings },
          liveHistory: [...state.liveHistory, ...newPoints].slice(-180),
          liveExchanges: [...newExchanges, ...state.liveExchanges].slice(0, 60),
        }));
      };

      set({ isStreamingLive: true });
      void pollOnce();
      liveIntervalHandle = setInterval(() => {
        void pollOnce();
      }, get().pollingIntervalMs);
    },

    stopLiveStream: () => {
      if (liveIntervalHandle) {
        clearInterval(liveIntervalHandle);
        liveIntervalHandle = null;
      }
      set({ isStreamingLive: false });
    },

    clearSimulatedDtcs: async (vehicle) => {
      if (get().lifecycleState !== 'ready') return;
      const info = simulatedAdapter.getInfo();
      if (info.adapterKind !== 'simulated' || !info.isSimulated) {
        set({
          connectionError:
            'Mode 04 DTC clearing is restricted to simulated adapters in Milestone 3A.',
        });
        return;
      }

      const res = await simulatedAdapter.sendRequest({
        mode: '04',
        rawCommand: '04',
        timeoutMs: 1500,
      });

      const exchange: RawDiagnosticExchange = {
        id: `ex-clear-${Date.now()}`,
        timestamp: res.receivedAt,
        mode: '04',
        pidOrSubfunction: '00',
        requestHex: res.requestHex,
        responseHex: res.rawHex,
        quality: res.status === 'ok' ? 'valid' : 'ecu_error',
        durationMs: res.durationMs,
        note: 'Simulated Mode 04 clear (in-memory simulator only)',
      };

      set((state) => ({
        liveExchanges: [exchange, ...state.liveExchanges].slice(0, 60),
        lastClearedMessage:
          res.rawHex === '44'
            ? 'Simulated Mode 04 clear acknowledged (44). Stored & pending simulated DTCs cleared; re-scan to confirm.'
            : `Simulated Mode 04 returned: ${res.rawHex}`,
      }));

      await get().startFullScan(vehicle);
    },
  };
});
