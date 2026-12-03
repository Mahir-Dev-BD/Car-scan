import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search, Trash2 } from 'lucide-react';
import {
  useDeleteSessionMutation,
  useDiagnosticSessions,
} from '../hooks/useDiagnosticQueries';
import { formatSessionAdapterKindLabel } from '../utils/adapterPresentation';
import { formatTimestamp } from '../utils/formatters';

type DtcFilter = 'ALL' | 'WITH_DTCS' | 'CLEAN';

export const HistoryPage: React.FC = () => {
  const { data: sessions = [], isLoading } = useDiagnosticSessions();
  const deleteMutation = useDeleteSessionMutation();

  const [filter, setFilter] = useState<DtcFilter>('ALL');
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sessions.filter((s) => {
      if (filter === 'WITH_DTCS' && s.dtcs.length === 0) return false;
      if (filter === 'CLEAN' && s.dtcs.length > 0) return false;
      if (!q) return true;
      return (
        s.vehicleSnapshot.manufacturer.toLowerCase().includes(q) ||
        s.vehicleSnapshot.model.toLowerCase().includes(q) ||
        s.vehicleSnapshot.chassisCode.toLowerCase().includes(q) ||
        s.scenarioLabel.toLowerCase().includes(q) ||
        s.dtcs.some((d) => d.code.toLowerCase().includes(q))
      );
    });
  }, [sessions, filter, search]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5 sm:flex-row sm:items-center dark:border-slate-800 dark:bg-[#111827]">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            Saved Diagnostic Sessions (IndexedDB)
          </h2>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Stored locally in your browser via Dexie.js. Available offline for inspection and JSON export.
          </p>
        </div>
        <Link
          to="/diagnostics"
          className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
        >
          New Simulated Scan
        </Link>
      </div>

      {/* Filters */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div
          role="tablist"
          aria-label="Filter saved sessions"
          className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800/80"
        >
          {(
            [
              { id: 'ALL', label: 'All Sessions' },
              { id: 'WITH_DTCS', label: 'With DTCs' },
              { id: 'CLEAN', label: 'Clean' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={filter === t.id}
              onClick={() => setFilter(t.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                filter === t.id
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search vehicle, chassis, or DTC..."
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Sessions Table */}
      <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        {isLoading ? (
          <div className="space-y-2 p-5">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-12 animate-pulse rounded bg-slate-100 dark:bg-slate-800"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No saved sessions match your filter
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Run a simulated diagnostic scan and click Save Session Offline.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                  <th className="px-5 py-3 font-medium">Vehicle (Simulated)</th>
                  <th className="px-5 py-3 font-medium">Scenario</th>
                  <th className="px-5 py-3 font-medium">DTCs</th>
                  <th className="px-5 py-3 font-medium">Recorded</th>
                  <th className="px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.map((s) => (
                  <tr
                    key={s.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <td className="px-5 py-3.5">
                      <Link
                        to={`/sessions/${s.id}`}
                        className="font-semibold text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                      >
                        {s.vehicleSnapshot.modelYear} {s.vehicleSnapshot.manufacturer}{' '}
                        {s.vehicleSnapshot.model}
                      </Link>
                      <span className="mt-0.5 block font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {s.vehicleSnapshot.chassisCode} · {s.vehicleSnapshot.market}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-slate-700 dark:text-slate-300">
                      {formatSessionAdapterKindLabel(s)} · {s.scenarioLabel}
                    </td>
                    <td className="px-5 py-3.5 font-mono tabular-nums">
                      {s.dtcs.length === 0 ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          0 codes
                        </span>
                      ) : (
                        <span className="text-amber-700 dark:text-amber-400">
                          {s.dtcs.map((d) => d.code).join(', ')}
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatTimestamp(s.completedAt)}
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-3">
                        <Link
                          to={`/sessions/${s.id}`}
                          className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                        >
                          Inspect
                        </Link>
                        <button
                          type="button"
                          onClick={() => void deleteMutation.mutateAsync(s.id)}
                          aria-label={`Delete session ${s.id}`}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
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
