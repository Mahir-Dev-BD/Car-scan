import React, { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { PWAInstallButton } from '../components/pwa/PWAInstallButton';
import {
  useDiagnosticSessions,
  useGarageVehicles,
  useResetDatabaseMutation,
} from '../hooks/useDiagnosticQueries';
import { useAppStore } from '../store/useAppStore';

export const SettingsPage: React.FC = () => {
  const theme = useAppStore((s) => s.theme);
  const unitSystem = useAppStore((s) => s.unitSystem);
  const pollingIntervalMs = useAppStore((s) => s.pollingIntervalMs);
  const faultInjection = useAppStore((s) => s.faultInjection);

  const setTheme = useAppStore((s) => s.setTheme);
  const setUnitSystem = useAppStore((s) => s.setUnitSystem);
  const setPollingIntervalMs = useAppStore((s) => s.setPollingIntervalMs);
  const updateFaultInjection = useAppStore((s) => s.updateFaultInjection);

  const { data: vehicles = [] } = useGarageVehicles();
  const { data: sessions = [] } = useDiagnosticSessions();
  const resetDbMutation = useResetDatabaseMutation();
  const [resetMessage, setResetMessage] = useState(false);

  const handleReset = async () => {
    await resetDbMutation.mutateAsync();
    setResetMessage(true);
    setTimeout(() => setResetMessage(false), 3000);
  };

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
          Workspace &amp; Measurement Preferences
        </h2>
        <div className="mt-4 divide-y divide-slate-200 dark:divide-slate-800">
          <div className="flex flex-col justify-between gap-3 py-4 first:pt-0 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Color Theme
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Switch between bright workshop daylight and dark garage telemetry mode.
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setTheme('light')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                  theme === 'light'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Light Workshop
              </button>
              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                  theme === 'dark'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Dark Garage
              </button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Display Unit System
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Raw OBD-II bytes and SI decoded values remain preserved in session records.
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setUnitSystem('metric')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                  unitSystem === 'metric'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Metric (km/h, °C)
              </button>
              <button
                type="button"
                onClick={() => setUnitSystem('imperial')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                  unitSystem === 'imperial'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Imperial (mph, °F)
              </button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-3 py-4 last:pb-0 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Live Telemetry Polling Rate
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Interval between Mode 01 sensor poll cycles when streaming.
              </p>
            </div>
            <select
              value={pollingIntervalMs}
              onChange={(e) => setPollingIntervalMs(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value={500}>500 ms (2 Hz)</option>
              <option value={1000}>1000 ms (1 Hz)</option>
              <option value={2000}>2000 ms (0.5 Hz)</option>
            </select>
          </div>
        </div>
      </section>

      {/* Simulator Fault Injection Defaults */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
          Simulator Error Injection Controls
        </h2>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Configure deterministic simulated transport and ECU response errors.
        </p>
        <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          <label className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={faultInjection.injectTimeout}
              onChange={(e) =>
                updateFaultInjection({ injectTimeout: e.target.checked })
              }
            />
            Simulate communication timeouts
          </label>
          <label className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={faultInjection.injectMalformedFrame}
              onChange={(e) =>
                updateFaultInjection({ injectMalformedFrame: e.target.checked })
              }
            />
            Simulate malformed hexadecimal responses
          </label>
          <label className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={faultInjection.injectEcuError}
              onChange={(e) =>
                updateFaultInjection({ injectEcuError: e.target.checked })
              }
            />
            Simulate ECU negative responses (7F)
          </label>
          <label className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={faultInjection.forceConnectionFailure}
              onChange={(e) =>
                updateFaultInjection({ forceConnectionFailure: e.target.checked })
              }
            />
            Simulate adapter connection failure
          </label>
        </div>
      </section>

      {/* PWA Install & Offline Storage */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            Progressive Web App Installation
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Install KurumaDiag for standalone desktop or mobile use with offline Workbox asset caching.
          </p>
          <div className="mt-4">
            <PWAInstallButton variant="card" />
          </div>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            Offline IndexedDB Storage
          </h2>
          <p className="mt-1 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
            {vehicles.length} vehicle profile(s) · {sessions.length} saved session(s)
          </p>
          <div className="mt-4 flex items-center gap-3">
            <button
              type="button"
              disabled={resetDbMutation.isPending}
              onClick={() => void handleReset()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Restore Default Seeded Fixtures
            </button>
            {resetMessage && (
              <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                Seeded data restored
              </span>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
