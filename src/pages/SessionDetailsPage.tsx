import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Download, Save } from 'lucide-react';
import { RawHexDrawer } from '../components/diagnostics/RawHexDrawer';
import {
  useDiagnosticSession,
  useUpdateSessionNotesMutation,
} from '../hooks/useDiagnosticQueries';
import { useAppStore } from '../store/useAppStore';
import {
  formatReadingValue,
  formatTimestamp,
  getQualityPresentation,
} from '../utils/formatters';

export const SessionDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { data: session, isLoading } = useDiagnosticSession(id);
  const updateNotesMutation = useUpdateSessionNotesMutation();
  const unitSystem = useAppStore((s) => s.unitSystem);

  const [notesDraft, setNotesDraft] = useState('');
  const [notesSaved, setNotesSaved] = useState(false);

  useEffect(() => {
    if (session) {
      setNotesDraft(session.notes);
    }
  }, [session]);

  const handleSaveNotes = async () => {
    if (!session) return;
    await updateNotesMutation.mutateAsync({ id: session.id, notes: notesDraft });
    setNotesSaved(true);
    setTimeout(() => setNotesSaved(false), 2500);
  };

  const handleExportJson = () => {
    if (!session) return;
    const blob = new Blob([JSON.stringify(session, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${session.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-28 animate-pulse rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]" />
        <div className="h-64 animate-pulse rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]" />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-[#111827]">
        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
          Diagnostic Session Not Found
        </h2>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          This session may have been deleted from local IndexedDB storage.
        </p>
        <Link
          to="/history"
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to History
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/history"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to History
        </Link>
        <button
          type="button"
          onClick={handleExportJson}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Export Session JSON
        </button>
      </div>

      {/* Session Header */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-semibold text-blue-700 dark:text-blue-400">
            {session.isSimulated
              ? 'Saved Simulated Session (Offline Accessible)'
              : 'Saved Physical Diagnostic Session (Offline Accessible)'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">{session.id}</span>
        </div>
        <h2 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
          {session.vehicleSnapshot.modelYear} {session.vehicleSnapshot.manufacturer}{' '}
          {session.vehicleSnapshot.model} ({session.vehicleSnapshot.chassisCode})
        </h2>
        <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
          {session.vehicleSnapshot.engine} · {session.vehicleSnapshot.transmission} ·{' '}
          {session.vehicleSnapshot.market}
        </p>

        <dl className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 text-xs sm:grid-cols-3 lg:grid-cols-6 dark:border-slate-800">
          <div>
            <dt className="text-slate-500 dark:text-slate-400">Scenario</dt>
            <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
              {session.scenarioLabel}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 dark:text-slate-400">Completed At</dt>
            <dd className="mt-0.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {formatTimestamp(session.completedAt)}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 dark:text-slate-400">Standard VIN (Simulated)</dt>
            <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
              {session.vehicleSnapshot.standardVin ?? 'None (Non-VIN Market)'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 dark:text-slate-400">JDM Frame No. (Simulated)</dt>
            <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
              {session.vehicleSnapshot.japaneseFrameNumber ?? '—'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 dark:text-slate-400">Mode 09 ECU Identifier</dt>
            <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
              {session.vehicleInfo?.ecuReportedIdentifier ?? 'Not reported / Unsupported'}
            </dd>
            {session.vehicleInfo?.identifierValidationError && (
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {session.vehicleInfo.identifierValidationError}
              </p>
            )}
          </div>
          <div>
            <dt className="text-slate-500 dark:text-slate-400">Calibration ID (Mode 09 PID 04)</dt>
            <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
              {session.vehicleInfo?.calibrationId ?? 'Unavailable'}
            </dd>
            {session.vehicleInfo?.calibrationIdNote && (
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {session.vehicleInfo.calibrationIdNote}
              </p>
            )}
          </div>
        </dl>
      </section>

      {(() => {
        const pid01 = session.pidReadings.find((r) => r.pid === '01');
        const ms = pid01?.monitorStatus;
        if (!pid01) return null;
        return (
          <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                MIL &amp; Emissions Monitor Status (Mode 01 PID 01)
              </h3>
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
                    Stored DTCs: {ms.dtcCount}
                  </span>
                  <span className="text-slate-700 dark:text-slate-300">
                    Ready: {ms.readyMonitorCount}/{ms.supportedMonitorCount}
                  </span>
                </div>
              )}
            </div>
            {pid01.quality !== 'valid' || !ms ? (
              <p className="mt-2 text-xs text-rose-700 dark:text-rose-400">
                {pid01.errorReason ?? 'PID 01 monitor status malformed or unavailable.'}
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

      {/* Decoded Mode 01 Snapshot */}
      <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Decoded Powertrain PID Readings
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                <th className="px-4 py-2.5 font-medium">PID</th>
                <th className="px-4 py-2.5 font-medium">Parameter</th>
                <th className="px-4 py-2.5 text-right font-medium">Decoded Value</th>
                <th className="px-4 py-2.5 font-medium">Raw Hex</th>
                <th className="px-4 py-2.5 font-medium">Quality</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {session.pidReadings.map((r) => {
                const formatted = formatReadingValue(r, unitSystem);
                const q = getQualityPresentation(r.quality);
                return (
                  <tr key={r.pid}>
                    <td className="px-4 py-2.5 font-mono text-slate-500 dark:text-slate-400">
                      {r.pid}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                      {r.name}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatted.displayValue} {formatted.displayUnit}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-slate-400">
                      {r.rawHex || '—'}
                    </td>
                    <td className={`px-4 py-2.5 font-medium ${q.textClass}`}>
                      {q.label}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* DTCs & Freeze-Frame */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Recorded Trouble Codes ({session.dtcs.length})
          </h3>
          {session.dtcs.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              No trouble codes recorded during this simulated session.
            </p>
          ) : (
            <div className="mt-4 divide-y divide-slate-200 dark:divide-slate-800">
              {session.dtcs.map((dtc, i) => (
                <div key={`${dtc.code}-${i}`} className="py-3.5 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                      {dtc.code} ·{' '}
                      <span className="font-sans text-xs font-semibold capitalize text-amber-700 dark:text-amber-400">
                        {dtc.status}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {dtc.sourceEcu}
                    </span>
                  </div>
                  <p className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                    {dtc.description}
                  </p>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-slate-600 dark:text-slate-400">
                    {dtc.unconfirmedPossibleCauses.map((cause, idx) => (
                      <li key={idx}>{cause}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Recorded Freeze-Frame Snapshots ({session.freezeFrames.length})
          </h3>
          {session.freezeFrames.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              No freeze-frame snapshot recorded in this session.
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              {session.freezeFrames.map((ff) => (
                <div key={ff.frameNumber} className="space-y-2">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Frame #{ff.frameNumber} · Trigger DTC:{' '}
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {ff.triggerDtc ?? 'Unknown'}
                    </span>
                  </p>
                  <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
                    <table className="w-full border-collapse text-left text-xs">
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {ff.readings.map((r) => {
                          const f = formatReadingValue(r, unitSystem);
                          return (
                            <tr key={r.pid}>
                              <td className="px-3 py-2 font-mono text-slate-500 dark:text-slate-400">
                                {r.pid}
                              </td>
                              <td className="px-3 py-2 text-slate-800 dark:text-slate-200">
                                {r.shortName}
                              </td>
                              <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                                {f.displayValue} {f.displayUnit}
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

      {/* Technician Notes */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Session Notes (Saved Offline)
          </h3>
          {notesSaved && (
            <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
              Notes updated
            </span>
          )}
        </div>
        <textarea
          rows={3}
          value={notesDraft}
          onChange={(e) => setNotesDraft(e.target.value)}
          placeholder="Add inspection notes, compression readings, or next verification steps..."
          className="mt-3 w-full rounded-lg border border-slate-300 bg-white p-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        />
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            disabled={updateNotesMutation.isPending}
            onClick={() => void handleSaveNotes()}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            Save Notes
          </button>
        </div>
      </section>

      <RawHexDrawer
        exchanges={session.rawExchanges}
        title="Preserved Raw OBD-II Hexadecimal Log"
      />
    </div>
  );
};
