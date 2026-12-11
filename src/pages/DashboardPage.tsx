import React from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Car,
  CheckCircle2,
  Plug,
  PlugZap,
} from 'lucide-react';
import {
  useDiagnosticSessions,
  useGarageVehicles,
} from '../hooks/useDiagnosticQueries';
import { DEV_ADAPTER_OPTIONS, useAppStore, type DevAdapterType } from '../store/useAppStore';
import {
  formatAdapterKindLabel,
  formatLifecycleLabel,
  formatProtocolStatusText,
  formatSessionAdapterKindLabel,
  formatTransportLabel,
} from '../utils/adapterPresentation';
import { formatTimestamp } from '../utils/formatters';

export const DashboardPage: React.FC = () => {
  const { data: vehicles = [], isLoading: vehiclesLoading } = useGarageVehicles();
  const { data: sessions = [], isLoading: sessionsLoading } = useDiagnosticSessions();

  const selectedVehicleId = useAppStore((s) => s.selectedVehicleId);
  const adapterType = useAppStore((s) => s.adapterType);
  const lifecycleState = useAppStore((s) => s.lifecycleState);
  const detailedConnectionStage = useAppStore((s) => s.detailedConnectionStage);
  const adapterInfo = useAppStore((s) => s.adapterInfo);
  const protocolIdentification = useAppStore((s) => s.protocolIdentification);
  const connectionError = useAppStore((s) => s.connectionError);
  const isScanning = useAppStore((s) => s.isScanning);
  const selectAdapterType = useAppStore((s) => s.selectAdapterType);
  const connectAdapter = useAppStore((s) => s.connectAdapter);
  const disconnectAdapter = useAppStore((s) => s.disconnectAdapter);

  const activeVehicle =
    vehicles.find((v) => v.identity.id === selectedVehicleId) ?? vehicles[0];
  const lastSession = sessions[0];
  const recentDtcs = sessions
    .flatMap((s) =>
      s.dtcs.map((dtc) => ({
        ...dtc,
        sessionId: s.id,
        vehicleName: `${s.vehicleSnapshot.modelYear} ${s.vehicleSnapshot.manufacturer} ${s.vehicleSnapshot.model}`,
        recordedAt: s.completedAt,
      }))
    )
    .slice(0, 6);

  return (
    <div className="space-y-6">
      {/* Simulation Boundary Banner */}
      <div className="flex flex-col justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5 sm:flex-row sm:items-center dark:border-slate-800 dark:bg-[#111827]">
        <div>
          <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
            Milestone 2 · Vehicle Intelligence & Simulated Diagnostics
          </p>
          <h2 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Japanese Automotive OBD-II Workspace
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-400">
            Select a simulated vehicle profile, connect the virtual OBD-II adapter, and run raw-hexadecimal diagnostic scans. All saved sessions remain available offline in IndexedDB.
          </p>
        </div>
        <Link
          to="/diagnostics"
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap shrink-0"
        >
          <Activity className="h-4 w-4" aria-hidden="true" />
          Open Diagnostics
        </Link>
      </div>

      {/* Primary Overview Grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Selected Vehicle Card */}
        <section className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Selected Vehicle (Simulated Example)
              </span>
              <Car className="h-4 w-4 text-slate-400" aria-hidden="true" />
            </div>
            {vehiclesLoading || !activeVehicle ? (
              <div className="mt-4 space-y-2">
                <div className="h-6 w-44 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-4 w-60 animate-pulse rounded bg-slate-100 dark:bg-slate-800/60" />
              </div>
            ) : (
              <div className="mt-3">
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  {activeVehicle.identity.modelYear} {activeVehicle.identity.manufacturer}{' '}
                  {activeVehicle.identity.model}
                </h3>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                  {activeVehicle.identity.variant}
                </p>
                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Chassis / Engine</dt>
                    <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
                      {activeVehicle.identity.chassisCode} ·{' '}
                      {activeVehicle.identity.engine.split(' ')[0]}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">
                      {activeVehicle.identity.standardVin
                        ? 'Standard VIN (Sim)'
                        : 'JDM Frame No. (Sim)'}
                    </dt>
                    <dd className="mt-0.5 truncate font-mono text-slate-900 dark:text-slate-100">
                      {activeVehicle.identity.standardVin ??
                        activeVehicle.identity.japaneseFrameNumber ??
                        'None'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Market</dt>
                    <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                      {activeVehicle.identity.marketLabel}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Capabilities</dt>
                    <dd className="mt-0.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {activeVehicle.capabilities.supportedPids.length} PIDs · Modes{' '}
                      {activeVehicle.capabilities.supportedServices.join(',')}
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            <Link
              to="/garage"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
            >
              Change vehicle in My Garage
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            {activeVehicle && (
              <Link
                to={`/garage/${activeVehicle.identity.id}`}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              >
                Compatibility Profile
              </Link>
            )}
          </div>
        </section>

        {/* Adapter Connection Card */}
        <section className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Adapter Lifecycle &amp; Transport
              </span>
              {lifecycleState === 'ready' ? (
                <PlugZap className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <Plug className="h-4 w-4 text-slate-400" aria-hidden="true" />
              )}
            </div>

            <div className="mt-3">
              <p className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                {formatLifecycleLabel(
                  lifecycleState,
                  adapterInfo.adapterKind,
                  detailedConnectionStage
                )}
              </p>
              <div className="mt-2.5">
                <label
                  htmlFor="dashboard-adapter-select"
                  className="block text-[11px] font-medium text-slate-500 dark:text-slate-400"
                >
                  Development Adapter (Simulated)
                </label>
                <select
                  id="dashboard-adapter-select"
                  value={adapterType}
                  disabled={
                    isScanning ||
                    lifecycleState === 'connecting' ||
                    lifecycleState === 'disconnecting'
                  }
                  onChange={(e) => void selectAdapterType(e.target.value as DevAdapterType)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {DEV_ADAPTER_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <dl className="mt-2.5 space-y-1 text-xs text-slate-600 dark:text-slate-400">
                <div className="flex items-center justify-between gap-2">
                  <dt>Adapter Type:</dt>
                  <dd className="font-medium text-slate-900 dark:text-slate-200">
                    {formatAdapterKindLabel(adapterInfo.adapterKind)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt>Transport:</dt>
                  <dd className="font-mono text-[11px] text-slate-900 dark:text-slate-200">
                    {formatTransportLabel(adapterInfo.transport)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt>Protocol:</dt>
                  <dd className="truncate font-mono text-[11px] text-slate-900 dark:text-slate-200">
                    {formatProtocolStatusText(protocolIdentification)}
                  </dd>
                </div>
              </dl>
              {connectionError && (
                <p className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-200">
                  {connectionError}
                </p>
              )}
            </div>
          </div>

          <div className="mt-4 flex items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            {lifecycleState === 'ready' ||
            lifecycleState === 'connected' ||
            lifecycleState === 'initializing' ? (
              <button
                type="button"
                onClick={() => void disconnectAdapter()}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Disconnect Adapter
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  lifecycleState === 'connecting' || lifecycleState === 'disconnecting'
                }
                onClick={() => void connectAdapter()}
                className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
              >
                {lifecycleState === 'connecting'
                  ? detailedConnectionStage === 'handshaking'
                    ? 'Handshaking...'
                    : detailedConnectionStage === 'discovering_capabilities'
                    ? 'Discovering capabilities...'
                    : 'Connecting...'
                  : lifecycleState === 'disconnecting'
                  ? 'Disconnecting...'
                  : 'Connect Simulator'}
              </button>
            )}
            <Link
              to="/diagnostics"
              className="rounded-lg px-3 py-2 text-xs font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
            >
              Run Scan
            </Link>
          </div>
        </section>

        {/* Last Diagnostic Session Card */}
        <section className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Last Diagnostic Session
              </span>
              {lastSession && lastSession.dtcs.length === 0 ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              )}
            </div>

            {sessionsLoading ? (
              <div className="mt-4 space-y-2">
                <div className="h-5 w-40 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                <div className="h-4 w-56 animate-pulse rounded bg-slate-100 dark:bg-slate-800/60" />
              </div>
            ) : !lastSession ? (
              <div className="mt-3">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  No saved sessions yet
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Run and save a simulated scan to access full reports offline.
                </p>
              </div>
            ) : (
              <div className="mt-3">
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  {lastSession.vehicleSnapshot.modelYear}{' '}
                  {lastSession.vehicleSnapshot.manufacturer}{' '}
                  {lastSession.vehicleSnapshot.model}
                </h3>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                  {formatSessionAdapterKindLabel(lastSession)} · {lastSession.scenarioLabel}
                </p>
                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Recorded</dt>
                    <dd className="mt-0.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatTimestamp(lastSession.completedAt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Codes Found</dt>
                    <dd className="mt-0.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {lastSession.dtcs.length} DTC{lastSession.dtcs.length === 1 ? '' : 's'}
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </div>

          <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
            {lastSession ? (
              <Link
                to={`/sessions/${lastSession.id}`}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
              >
                Inspect session details
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            ) : (
              <Link
                to="/history"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400"
              >
                View session history
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            )}
          </div>
        </section>
      </div>

      {/* Recent Diagnostic Trouble Codes */}
      <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Recent Diagnostic Trouble Codes (Simulated Sessions)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Trouble codes are fault indicators requiring physical verification, never confirmed root causes.
            </p>
          </div>
          <Link
            to="/history"
            className="text-xs font-semibold text-blue-600 hover:text-blue-700 dark:text-blue-400"
          >
            All sessions
          </Link>
        </div>

        {recentDtcs.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No diagnostic trouble codes recorded across saved simulated sessions.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                  <th className="px-5 py-2.5 font-medium">Code</th>
                  <th className="px-5 py-2.5 font-medium">Description</th>
                  <th className="px-5 py-2.5 font-medium">Status</th>
                  <th className="px-5 py-2.5 font-medium">Vehicle (Simulated)</th>
                  <th className="px-5 py-2.5 text-right font-medium">Session</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {recentDtcs.map((item, idx) => (
                  <tr
                    key={`${item.sessionId}-${item.code}-${idx}`}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <td className="px-5 py-3 font-mono font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {item.code}
                    </td>
                    <td className="px-5 py-3 text-slate-700 dark:text-slate-300">
                      {item.description}
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      <span
                        className={`font-medium capitalize ${
                          item.status === 'stored'
                            ? 'text-rose-700 dark:text-rose-400'
                            : item.status === 'pending'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {item.vehicleName}
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <Link
                        to={`/sessions/${item.sessionId}`}
                        className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
