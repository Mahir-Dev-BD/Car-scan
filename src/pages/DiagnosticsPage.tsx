import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Play,
  Plug,
  PlugZap,
  RotateCcw,
  Save,
  Square,
  Trash2,
} from 'lucide-react';
import {
  EXTENDED_SENSOR_PIDS,
  PID_DEFINITIONS,
} from '@kurumadiag/diagnostic-core';
import {
  SIMULATION_SCENARIOS,
  type SimulationScenarioId,
} from '@kurumadiag/simulator';
import { LiveTelemetryChart } from '../components/charts/LiveTelemetryChart';
import { RawHexDrawer } from '../components/diagnostics/RawHexDrawer';
import {
  useGarageVehicles,
  useSaveSessionMutation,
} from '../hooks/useDiagnosticQueries';
import { DEV_ADAPTER_OPTIONS, useAppStore, type DevAdapterType } from '../store/useAppStore';
import {
  formatAdapterKindLabel,
  formatLifecycleLabel,
  formatProtocolStatusText,
  formatTransportLabel,
} from '../utils/adapterPresentation';
import {
  formatReadingValue,
  formatTimestamp,
  getQualityPresentation,
} from '../utils/formatters';

export const DiagnosticsPage: React.FC = () => {
  const { data: vehicles = [] } = useGarageVehicles();
  const saveSessionMutation = useSaveSessionMutation();

  const selectedVehicleId = useAppStore((s) => s.selectedVehicleId);
  const scenario = useAppStore((s) => s.scenario);
  const faultInjection = useAppStore((s) => s.faultInjection);
  const adapterType = useAppStore((s) => s.adapterType);
  const lifecycleState = useAppStore((s) => s.lifecycleState);
  const detailedConnectionStage = useAppStore((s) => s.detailedConnectionStage);
  const adapterInfo = useAppStore((s) => s.adapterInfo);
  const protocolIdentification = useAppStore((s) => s.protocolIdentification);
  const connectionError = useAppStore((s) => s.connectionError);
  const isScanning = useAppStore((s) => s.isScanning);
  const scanStepLabel = useAppStore((s) => s.scanStepLabel);
  const scanProgressPercent = useAppStore((s) => s.scanProgressPercent);
  const isStreamingLive = useAppStore((s) => s.isStreamingLive);
  const liveReadings = useAppStore((s) => s.liveReadings);
  const liveHistory = useAppStore((s) => s.liveHistory);
  const currentScanSession = useAppStore((s) => s.currentScanSession);
  const liveExchanges = useAppStore((s) => s.liveExchanges);
  const lastClearedMessage = useAppStore((s) => s.lastClearedMessage);
  const theme = useAppStore((s) => s.theme);
  const unitSystem = useAppStore((s) => s.unitSystem);

  const selectAdapterType = useAppStore((s) => s.selectAdapterType);
  const setScenario = useAppStore((s) => s.setScenario);
  const updateFaultInjection = useAppStore((s) => s.updateFaultInjection);
  const connectAdapter = useAppStore((s) => s.connectAdapter);
  const disconnectAdapter = useAppStore((s) => s.disconnectAdapter);
  const startFullScan = useAppStore((s) => s.startFullScan);
  const startLiveStream = useAppStore((s) => s.startLiveStream);
  const stopLiveStream = useAppStore((s) => s.stopLiveStream);
  const clearSimulatedDtcs = useAppStore((s) => s.clearSimulatedDtcs);

  const [savedNoticeId, setSavedNoticeId] = useState<string | null>(null);
  const [confirmClearModal, setConfirmClearModal] = useState(false);

  const activeVehicle =
    vehicles.find((v) => v.identity.id === selectedVehicleId) ?? vehicles[0];

  const handleSaveSession = async () => {
    if (!currentScanSession) return;
    const sessionToSave = {
      ...currentScanSession,
      telemetrySeries:
        liveHistory.length > currentScanSession.telemetrySeries.length
          ? liveHistory
          : currentScanSession.telemetrySeries,
    };
    const saved = await saveSessionMutation.mutateAsync(sessionToSave);
    setSavedNoticeId(saved.id);
  };

  if (!activeVehicle) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-[#111827] dark:text-slate-300">
        Loading simulated vehicle profile...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Vehicle Identity & Explicit Simulated Adapter Strip */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-blue-700 dark:text-blue-400">
                {formatAdapterKindLabel(adapterInfo.adapterKind)}
              </span>
              <span aria-hidden="true">·</span>
              <span>{formatTransportLabel(adapterInfo.transport)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">
                {formatLifecycleLabel(
                  lifecycleState,
                  adapterInfo.adapterKind,
                  detailedConnectionStage
                )}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{formatProtocolStatusText(protocolIdentification)}</span>
            </div>
            <h2 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
              {activeVehicle.identity.modelYear} {activeVehicle.identity.manufacturer}{' '}
              {activeVehicle.identity.model} ({activeVehicle.identity.chassisCode})
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {activeVehicle.identity.variant} · {activeVehicle.identity.engine} ·{' '}
              {activeVehicle.identity.transmission}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                Standard VIN: {activeVehicle.identity.standardVin ?? 'None (Non-VIN Market)'}
              </span>
              {activeVehicle.identity.japaneseFrameNumber && (
                <span>JDM Frame No.: {activeVehicle.identity.japaneseFrameNumber}</span>
              )}
              <span>Chassis: {activeVehicle.identity.chassisCode}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Development adapter profile"
              value={adapterType}
              disabled={
                isScanning ||
                lifecycleState === 'connecting' ||
                lifecycleState === 'disconnecting'
              }
              onChange={(e) => void selectAdapterType(e.target.value as DevAdapterType)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {DEV_ADAPTER_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>

            {lifecycleState === 'ready' ||
            lifecycleState === 'connected' ||
            lifecycleState === 'initializing' ? (
              <button
                type="button"
                onClick={() => void disconnectAdapter()}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <PlugZap className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                Disconnect Simulator
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  lifecycleState === 'connecting' || lifecycleState === 'disconnecting'
                }
                onClick={() => void connectAdapter()}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 whitespace-nowrap"
              >
                <Plug className="h-3.5 w-3.5" aria-hidden="true" />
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

            <button
              type="button"
              disabled={lifecycleState !== 'ready' || isScanning}
              onClick={() => {
                setSavedNoticeId(null);
                void startFullScan(activeVehicle);
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              {isScanning ? 'Scanning ECU...' : 'Start Full Scan'}
            </button>

            {isStreamingLive ? (
              <button
                type="button"
                onClick={stopLiveStream}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-200 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                Stop Live Stream
              </button>
            ) : (
              <button
                type="button"
                disabled={lifecycleState !== 'ready'}
                onClick={() => startLiveStream(activeVehicle)}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                Start Live Stream
              </button>
            )}
          </div>
        </div>

        {/* Scan Progress Bar */}
        {isScanning && (
          <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
              <span>{scanStepLabel}</span>
              <span className="font-mono tabular-nums">{scanProgressPercent}%</span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div
                className="h-full bg-blue-600 transition-all duration-200"
                style={{ width: `${scanProgressPercent}%` }}
              />
            </div>
          </div>
        )}

        {connectionError && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{connectionError}</span>
          </div>
        )}

        {lastClearedMessage && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{lastClearedMessage}</span>
          </div>
        )}
      </section>

      {/* Simulation Scenario & Fault Injection Controls */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div>
            <label
              htmlFor="scenario-select"
              className="block text-xs font-semibold text-slate-900 dark:text-slate-100"
            >
              Simulated Vehicle Condition Scenario
            </label>
            <select
              id="scenario-select"
              value={scenario}
              onChange={(e) => setScenario(e.target.value as SimulationScenarioId)}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {(Object.keys(SIMULATION_SCENARIOS) as SimulationScenarioId[]).map((id) => (
                <option key={id} value={id}>
                  {SIMULATION_SCENARIOS[id].label}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              {SIMULATION_SCENARIOS[scenario].description}
            </p>
          </div>

          <div>
            <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100">
              Simulated Communication Fault Injection
            </span>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Verify how the protocol decoder handles timeouts, corrupted hex, and ECU errors.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-3 text-xs">
              <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={faultInjection.injectTimeout}
                  onChange={(e) =>
                    updateFaultInjection({ injectTimeout: e.target.checked })
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                Inject Timeout
              </label>
              <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={faultInjection.injectMalformedFrame}
                  onChange={(e) =>
                    updateFaultInjection({ injectMalformedFrame: e.target.checked })
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                Inject Malformed Hex
              </label>
              <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={faultInjection.injectEcuError}
                  onChange={(e) =>
                    updateFaultInjection({ injectEcuError: e.target.checked })
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                Inject ECU 7F Error
              </label>
              <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={faultInjection.forceConnectionFailure}
                  onChange={(e) =>
                    updateFaultInjection({ forceConnectionFailure: e.target.checked })
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                Fail Connect
              </label>
            </div>
          </div>
        </div>
      </section>

      {/* Live Decoded Sensor Grid */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Decoded Mode 01 Sensor Readings (Simulated)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Unsupported or faulted PIDs are explicitly labeled and never replaced with zero.
            </p>
          </div>
          {isStreamingLive && (
            <span className="inline-flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <span className="h-2 w-2 rounded-full bg-emerald-600 dark:bg-emerald-400" />
              Streaming Live
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {EXTENDED_SENSOR_PIDS.map((pid) => {
            const def = PID_DEFINITIONS[pid];
            const reading = liveReadings[pid];
            const isProfileSupported =
              activeVehicle.capabilities.supportedPids.includes(pid);
            const formatted = formatReadingValue(reading, unitSystem);
            const quality = reading
              ? getQualityPresentation(reading.quality)
              : null;

            return (
              <div
                key={pid}
                className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-600 dark:text-slate-400">
                    {def.shortName}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    PID {pid}
                  </span>
                </div>

                <div className="mt-2 flex items-baseline gap-1.5">
                  <span
                    className={`font-mono text-2xl font-semibold tabular-nums ${
                      formatted.isError
                        ? 'text-base text-amber-700 dark:text-amber-400'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {!reading && !isProfileSupported
                      ? 'Unsupported'
                      : formatted.displayValue}
                  </span>
                  {formatted.displayUnit && (
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                      {formatted.displayUnit}
                    </span>
                  )}
                </div>

                <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800">
                  <span className="truncate font-mono text-slate-500 dark:text-slate-400">
                    {reading?.rawHex ? reading.rawHex : 'No frame'}
                  </span>
                  <span
                    className={
                      quality
                        ? quality.textClass
                        : isProfileSupported
                        ? 'text-slate-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }
                  >
                    {quality
                      ? quality.label
                      : isProfileSupported
                      ? 'Awaiting scan'
                      : 'Unsupported'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Monitor Status & Readiness (Mode 01 PID 01) */}
      {(liveReadings['01'] || currentScanSession?.pidReadings.find((r) => r.pid === '01')) && (() => {
        const pid01 =
          liveReadings['01'] ??
          currentScanSession?.pidReadings.find((r) => r.pid === '01');
        if (!pid01) return null;
        const ms = pid01.monitorStatus;
        return (
          <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  MIL &amp; Emissions Monitor Status (Mode 01 PID 01 Simulated)
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Raw hex: <span className="font-mono">{pid01.rawHex || '—'}</span>
                </p>
              </div>
              {ms && (
                <div className="flex flex-wrap items-center gap-4 font-mono text-xs tabular-nums">
                  <span
                    className={
                      ms.milOn
                        ? 'font-semibold text-rose-700 dark:text-rose-400'
                        : 'font-semibold text-emerald-700 dark:text-emerald-400'
                    }
                  >
                    MIL: {ms.milOn ? 'ON' : 'OFF'}
                  </span>
                  <span className="text-slate-800 dark:text-slate-200">
                    Stored Emissions DTCs: {ms.dtcCount}
                  </span>
                  <span className="capitalize text-slate-600 dark:text-slate-400">
                    Ignition: {ms.ignitionType}
                  </span>
                  <span className="text-slate-700 dark:text-slate-300">
                    Ready: {ms.readyMonitorCount}/{ms.supportedMonitorCount}
                    {ms.incompleteMonitorCount > 0
                      ? ` (${ms.incompleteMonitorCount} incomplete)`
                      : ''}
                  </span>
                </div>
              )}
            </div>

            {pid01.quality !== 'valid' || !ms ? (
              <p className="mt-3 text-xs text-rose-700 dark:text-rose-400">
                {pid01.errorReason ?? 'PID 01 monitor status unavailable or malformed.'}
              </p>
            ) : (
              <div className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-100 pt-3 text-xs sm:grid-cols-3 lg:grid-cols-5 dark:border-slate-800">
                {ms.monitors
                  .filter((m) => m.supported)
                  .map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between gap-2 rounded border border-slate-200 px-2.5 py-1.5 dark:border-slate-800"
                    >
                      <span className="truncate text-slate-700 dark:text-slate-300">
                        {m.name}
                      </span>
                      <span
                        className={`font-mono text-[11px] font-semibold shrink-0 ${
                          m.complete
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {m.complete ? 'Ready' : 'Incomplete'}
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </section>
        );
      })()}

      {/* Live Telemetry ECharts */}
      <LiveTelemetryChart
        history={liveHistory}
        theme={theme}
        unitSystem={unitSystem}
      />

      {/* Scan Summary Action Bar (Save Offline & Simulated Mode 04 Clear) */}
      {currentScanSession && (
        <section className="flex flex-col justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5 sm:flex-row sm:items-center dark:border-slate-800 dark:bg-[#111827]">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Latest Scan Result · {formatTimestamp(currentScanSession.completedAt)}
            </h3>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Standard VIN:{' '}
              <span className="font-mono">
                {currentScanSession.vehicleInfo?.standardVin ?? 'None'}
              </span>{' '}
              · Mode 09 ECU ID:{' '}
              <span className="font-mono">
                {currentScanSession.vehicleInfo?.ecuReportedIdentifier ?? 'Unsupported / None'}
              </span>{' '}
              {currentScanSession.vehicleInfo?.identifierStatus &&
                currentScanSession.vehicleInfo.identifierStatus !== 'valid_standard_vin' && (
                  <span>({currentScanSession.vehicleInfo.identifierStatus.replace(/_/g, ' ')})</span>
                )}{' '}
              · Calibration ID:{' '}
              <span className="font-mono">
                {currentScanSession.vehicleInfo?.calibrationId ?? 'Unavailable'}
              </span>{' '}
              · {currentScanSession.dtcs.length} DTC(s) ·{' '}
              {currentScanSession.freezeFrames.length} Freeze-Frame(s) · Status:{' '}
              {currentScanSession.status === 'completed'
                ? 'Completed'
                : 'Completed with communication errors'}
            </p>
            {currentScanSession.vehicleInfo?.identifierValidationError && (
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Mode 09 validation: {currentScanSession.vehicleInfo.identifierValidationError}
              </p>
            )}
            {currentScanSession.vehicleInfo?.calibrationIdNote && (
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Mode 09 Calibration ID: {currentScanSession.vehicleInfo.calibrationIdNote}
              </p>
            )}
            {savedNoticeId && (
              <p className="mt-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                Session saved offline in IndexedDB.{' '}
                <Link to={`/sessions/${savedNoticeId}`} className="underline">
                  View saved session
                </Link>
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {currentScanSession.dtcs.length > 0 && (
              <button
                type="button"
                disabled={lifecycleState !== 'ready'}
                onClick={() => setConfirmClearModal(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-rose-300 bg-white px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900/60 dark:bg-slate-900 dark:text-rose-400 dark:hover:bg-rose-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Clear Simulated DTCs (Mode 04)
              </button>
            )}

            <button
              type="button"
              disabled={saveSessionMutation.isPending}
              onClick={() => void handleSaveSession()}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              {saveSessionMutation.isPending ? 'Saving...' : 'Save Session Offline'}
            </button>
          </div>
        </section>
      )}

      {/* Confirmation Modal for Simulated Mode 04 Clear */}
      {confirmClearModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Confirm Simulated Mode 04 Clear
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              This sends OBD-II Mode <span className="font-mono">04</span> exclusively to the in-memory simulator. No physical vehicle ECU is connected or modified. Stored and pending simulated DTCs will be cleared and the scan will re-run.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmClearModal(false)}
                className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmClearModal(false);
                  void clearSimulatedDtcs(activeVehicle);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Clear Simulated Codes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Decoded DTCs & Freeze-Frame Section */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Diagnostic Trouble Codes (Simulated)
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Modes 03 (Stored), 07 (Pending), and 0A (Permanent). Possible causes are unconfirmed inspection leads only.
          </p>

          {!currentScanSession ? (
            <p className="mt-6 text-xs text-slate-500 dark:text-slate-400">
              Run a full scan to decode trouble codes from raw ECU hex frames.
            </p>
          ) : currentScanSession.dtcs.length === 0 ? (
            <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
              No stored, pending, or permanent trouble codes reported by the simulated ECU.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-slate-200 dark:divide-slate-800">
              {currentScanSession.dtcs.map((dtc, index) => (
                <div key={`${dtc.code}-${dtc.status}-${index}`} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                        {dtc.code}
                      </span>
                      <span
                        className={`text-xs font-semibold capitalize ${
                          dtc.status === 'stored'
                            ? 'text-rose-700 dark:text-rose-400'
                            : dtc.status === 'pending'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {dtc.status}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {dtc.sourceEcu} · Hex: {dtc.rawHex}
                    </span>
                  </div>

                  <p className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-200">
                    {dtc.description}
                  </p>

                  <div className="mt-2.5">
                    <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                      Possible Causes (Unconfirmed — Requires Verification):
                    </p>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-slate-600 dark:text-slate-400">
                      {dtc.unconfirmedPossibleCauses.map((cause, i) => (
                        <li key={i}>{cause}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Mode 02 Freeze-Frame Panel */}
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Freeze-Frame Data (Mode 02 Simulated)
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Operating conditions captured by the simulated ECU when the primary DTC triggered.
          </p>

          {!currentScanSession ? (
            <p className="mt-6 text-xs text-slate-500 dark:text-slate-400">
              Run a full scan to inspect Mode 02 freeze-frame snapshots.
            </p>
          ) : currentScanSession.freezeFrames.length === 0 ? (
            <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
              No Mode 02 freeze-frame data present for this scan.
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {currentScanSession.freezeFrames.map((ff) => (
                <div key={ff.frameNumber}>
                  <div className="mb-2 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                    <span>
                      Frame #{ff.frameNumber} · Trigger DTC:{' '}
                      <strong className="font-mono text-slate-900 dark:text-slate-100">
                        {ff.triggerDtc ?? 'Unknown'}
                      </strong>
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatTimestamp(ff.timestamp)}
                    </span>
                  </div>

                  <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                          <th className="px-3 py-2 font-medium">PID</th>
                          <th className="px-3 py-2 font-medium">Parameter</th>
                          <th className="px-3 py-2 text-right font-medium">Decoded</th>
                          <th className="px-3 py-2 text-right font-medium">Raw Hex</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {ff.readings.map((r) => {
                          const f = formatReadingValue(r, unitSystem);
                          return (
                            <tr key={r.pid}>
                              <td className="px-3 py-2 font-mono text-slate-500 dark:text-slate-400">
                                {r.pid}
                              </td>
                              <td className="px-3 py-2 text-slate-800 dark:text-slate-200">
                                {r.name}
                              </td>
                              <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                                {f.displayValue} {f.displayUnit}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                {r.rawHex}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Raw Hex Protocol Log */}
      <RawHexDrawer exchanges={liveExchanges} />
    </div>
  );
};
