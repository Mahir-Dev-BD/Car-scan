import React from 'react';
import type { RawDiagnosticExchange } from '@kurumadiag/diagnostic-core';
import { formatShortTime, getQualityPresentation } from '../../utils/formatters';

interface RawHexDrawerProps {
  exchanges: RawDiagnosticExchange[];
  title?: string;
}

export const RawHexDrawer: React.FC<RawHexDrawerProps> = ({
  exchanges,
  title = 'Raw OBD-II Hexadecimal Frame Log',
}) => {
  return (
    <div className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {title}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Preserved simulated request/response bytes decoded by diagnostic-core
          </p>
        </div>
        <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
          {exchanges.length} frame{exchanges.length === 1 ? '' : 's'}
        </span>
      </div>

      {exchanges.length === 0 ? (
        <div className="px-5 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
          No OBD-II frames captured yet. Run a scan or start live telemetry to inspect raw hex exchanges.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                <th className="px-4 py-2.5 font-medium">Time</th>
                <th className="px-4 py-2.5 font-medium">Mode / PID</th>
                <th className="px-4 py-2.5 font-medium">Request Hex</th>
                <th className="px-4 py-2.5 font-medium">Raw Response Hex</th>
                <th className="px-4 py-2.5 font-medium">Quality</th>
                <th className="px-4 py-2.5 text-right font-medium">Latency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {exchanges.map((ex) => {
                const q = getQualityPresentation(ex.quality);
                return (
                  <tr
                    key={ex.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatShortTime(ex.timestamp)}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {ex.mode} {ex.pidOrSubfunction}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {ex.requestHex}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      <span>{ex.responseHex || '—'}</span>
                      {ex.note && (
                        <span className="mt-0.5 block font-sans text-[11px] text-slate-500 dark:text-slate-400">
                          {ex.note}
                        </span>
                      )}
                    </td>
                    <td className={`px-4 py-2.5 font-medium whitespace-nowrap ${q.textClass}`}>
                      {q.label}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {ex.durationMs} ms
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
