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
  MockEsp32Adapter,
  SIMULATION_SCENARIOS,
  SimulatedObdAdapter,
  type FaultInjectionConfig,
  type MockEsp32ConnectionStage,
  type SimulationScenarioId,
} from '@kurumadiag/simulator';
import { db, DEFAULT_SETTINGS, ensureDatabaseSeeded } from '../db/database';
import {
  pollSingleSensorPid,
  runFullDiagnosticScan,
} from '../services/diagnosticRunner';

export type DevAdapterType = 'simulated_elm327' | 'mock_esp32';

export interface DevAdapterOption {
  id: DevAdapterType;
  label: string;
  description: string;
}

export const DEV_ADAPTER_OPTIONS: DevAdapterOption[] = [
  {
    id: 'simulated_elm327',
    label: 'Simulated ELM327 Adapter',
    description: 'Direct in-memory OBD-II simulator (software only).',
  },
  {
    id: 'mock_esp32',
    label: 'Mock ESP32 Bridge Adapter (Simulated)',
    description:
      'Software-only Mock ESP32 transport exercising the versioned JSON protocol (no real hardware).',
  },
];

export interface AppState {
  initialized: boolean;
  theme: 'light' | 'dark';
  unitSystem: 'metric' | 'imperial';
  pollingIntervalMs: number;
  selectedVehicleId: string;
  scenario: SimulationScenarioId;
  faultInjection: FaultInjectionConfig;
  adapterType: DevAdapterType;
  detailedConnectionStage: MockEsp32ConnectionStage | AdapterLifecycleState;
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
  selectAdapterType: (adapterType: DevAdapterType) => Promise<void>;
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

type ManagedSimAdapter = SimulatedObdAdapter | MockEsp32Adapter;

const defaultVehicle = SIMULATED_JAPANESE_VEHICLES[0];
let activeAdapter: ManagedSimAdapter = new SimulatedObdAdapter({
  vehicleProfile: defaultVehicle,
  scenario: 'misfire_lean_fault',
  latencyMs: 35,
});

let activeAdapterCleanup: (() => void) | null = null;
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
  const bindAdapterListeners = (adapter: ManagedSimAdapter) => {
    activeAdapterCleanup?.();
    const unsubEvent = adapter.onAdapterEvent((event) => {
      if (adapter !== activeAdapter) return;
      if (event.type === 'lifecycle_changed') {
        const detailed =
          adapter instanceof MockEsp32Adapter
            ? adapter.getDetailedStage()
            : event.state;
        set({
          lifecycleState: event.state,
          detailedConnectionStage:
            event.state === 'ready' ||
            event.state === 'disconnected' ||
            event.state === 'disconnecting' ||
            event.state === 'error'
              ? event.state
              : detailed,
          connectionState: adapter.getStatus(),
          adapterInfo: adapter.getInfo(),
          protocolIdentification: adapter.getProtocolIdentification(),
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
          adapterInfo: adapter.getInfo(),
        });
      } else if (event.type === 'unexpected_disconnect') {
        get().stopLiveStream();
        set({
          detailedConnectionStage: 'error',
          connectionError: event.reason,
          protocolIdentification: adapter.getProtocolIdentification(),
          adapterInfo: adapter.getInfo(),
        });
      }
    });

    const unsubStage =
      adapter instanceof MockEsp32Adapter
        ? adapter.onDetailedStageChange((stage) => {
            if (adapter !== activeAdapter) return;
            set({ detailedConnectionStage: stage });
          })
        : () => {};

    activeAdapterCleanup = () => {
      unsubEvent();
      unsubStage();
    };
  };

  bindAdapterListeners(activeAdapter);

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
    adapterType: 'simulated_elm327',
    detailedConnectionStage: activeAdapter.getLifecycleState(),
    connectionState: activeAdapter.getStatus(),
    lifecycleState: activeAdapter.getLifecycleState(),
    adapterInfo: activeAdapter.getInfo(),
    protocolIdentification: activeAdapter.getProtocolIdentification(),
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

    getAdapter: () => activeAdapter,

    initializeApp: async () => {
      if (get().initialized) return;
      await ensureDatabaseSeeded();
      const savedSettings = await db.settings.get('default');
      const merged = savedSettings ?? DEFAULT_SETTINGS;
      const vehicle =
        (await db.vehicles.get(merged.selectedVehicleId)) ?? defaultVehicle;
      activeAdapter.setVehicleProfile(vehicle);
      applyThemeClass(merged.theme);
      set({
        initialized: true,
        theme: merged.theme,
        unitSystem: merged.unitSystem,
        pollingIntervalMs: merged.pollingIntervalMs,
        selectedVehicleId: vehicle.identity.id,
        adapterInfo: activeAdapter.getInfo(),
        protocolIdentification: activeAdapter.getProtocolIdentification(),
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

    selectAdapterType: async (nextType) => {
      if (nextType === get().adapterType) {
        return;
      }
      if (get().isStreamingLive) {
        get().stopLiveStream();
      }
      if (activeAdapter.getLifecycleState() !== 'disconnected') {
        await activeAdapter.disconnect('Switched development adapter profile').catch(() => {});
      }
      activeAdapterCleanup?.();
      activeAdapterCleanup = null;
      if (activeAdapter instanceof MockEsp32Adapter) {
        activeAdapter.dispose();
      }

      const currentVehicle = activeAdapter.getVehicleProfile();
      const currentScenario = get().scenario;
      const currentFaults = get().faultInjection;

      activeAdapter =
        nextType === 'mock_esp32'
          ? new MockEsp32Adapter({
              vehicleProfile: currentVehicle,
              scenario: currentScenario,
              latencyMs: 25,
              faultInjection: currentFaults,
            })
          : new SimulatedObdAdapter({
              vehicleProfile: currentVehicle,
              scenario: currentScenario,
              latencyMs: 35,
              faultInjection: currentFaults,
            });

      bindAdapterListeners(activeAdapter);

      set({
        adapterType: nextType,
        lifecycleState: activeAdapter.getLifecycleState(),
        detailedConnectionStage: activeAdapter.getLifecycleState(),
        connectionState: activeAdapter.getStatus(),
        adapterInfo: activeAdapter.getInfo(),
        protocolIdentification: activeAdapter.getProtocolIdentification(),
        connectionError: null,
        lastClearedMessage: null,
      });
    },

    selectVehicle: async (vehicle) => {
      const currentLifecycle = get().lifecycleState;
      if (get().isStreamingLive) {
        get().stopLiveStream();
      }
      if (currentLifecycle !== 'disconnected') {
        await activeAdapter.disconnect('Vehicle profile switched');
      }
      activeAdapter.setVehicleProfile(vehicle);
      activeAdapter.resetScenarioDtcs();
      set({
        selectedVehicleId: vehicle.identity.id,
        adapterInfo: activeAdapter.getInfo(),
        protocolIdentification: activeAdapter.getProtocolIdentification(),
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
      activeAdapter.setScenario(scenario);
      set({
        scenario,
        lastClearedMessage: null,
      });
    },

    updateFaultInjection: (partial) => {
      const next = { ...get().faultInjection, ...partial };
      activeAdapter.setFaultInjection(next);
      set({ faultInjection: next });
    },

    connectAdapter: async () => {
      const current = get().lifecycleState;
      if (current !== 'disconnected' && current !== 'error') {
        return;
      }
      set({ connectionError: null, lastClearedMessage: null });
      try {
        await activeAdapter.connect({ timeoutMs: 2500 });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Failed to connect simulated adapter.';
        set({ connectionError: msg });
      }
    },

    disconnectAdapter: async () => {
      get().stopLiveStream();
      await activeAdapter.disconnect();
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
          activeAdapter,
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
              activeAdapter,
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
      const info = activeAdapter.getInfo();
      if (info.adapterKind !== 'simulated' || !info.isSimulated) {
        set({
          connectionError:
            'Mode 04 DTC clearing is restricted to simulated adapters in Milestone 3A.',
        });
        return;
      }

      const res = await activeAdapter.sendRequest({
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
