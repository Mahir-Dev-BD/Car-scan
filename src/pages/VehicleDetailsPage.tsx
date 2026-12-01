import React from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Activity, ArrowLeft, Check } from 'lucide-react';
import {
  ALL_STANDARD_SERVICES,
  EXTENDED_SENSOR_PIDS,
  OBD_SERVICES,
  PID_DEFINITIONS,
  type PidCode,
} from '@kurumadiag/diagnostic-core';
import { getVehicleIntelligenceById } from '@kurumadiag/vehicle-data';
import { useGarageVehicles } from '../hooks/useDiagnosticQueries';
import { useAppStore } from '../store/useAppStore';
import { getCompatibilityStatusPresentation } from '../utils/formatters';

function formatYearRange(startYear: number, endYear: number | null): string {
  return endYear === null ? `${startYear} – Present` : `${startYear} – ${endYear}`;
}

function formatNullableSpec(
  value: string | number | null | undefined,
  suffix = ''
): string {
  if (value === null || value === undefined || value === '') {
    return 'Unknown / Not specified';
  }
  return `${value}${suffix}`;
}

export const VehicleDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { data: vehicles = [], isLoading } = useGarageVehicles();
  const selectedVehicleId = useAppStore((s) => s.selectedVehicleId);
  const selectVehicle = useAppStore((s) => s.selectVehicle);

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-32 animate-pulse rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]" />
        <div className="h-64 animate-pulse rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]" />
      </div>
    );
  }

  const resolved = id ? getVehicleIntelligenceById(id, vehicles) : null;

  if (!resolved) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-[#111827]">
        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
          Vehicle Compatibility Profile Not Found
        </h2>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          No catalog or local garage profile matches identifier "{id ?? ''}".
        </p>
        <Link
          to="/garage"
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to My Garage
        </Link>
      </div>
    );
  }

  const {
    vehicleProfile,
    manufacturer,
    generation,
    variant,
    engine,
    transmission,
    ecus,
    capabilityProfile,
    evidence,
  } = resolved;

  const { identity, capabilities } = vehicleProfile;
  const isSelected = identity.id === selectedVehicleId;
  const statusInfo = getCompatibilityStatusPresentation(capabilities.compatibilityStatus);

  const inspectedPids: PidCode[] = ['00', '01', ...EXTENDED_SENSOR_PIDS];
  const systems = capabilities.supportedSystems ?? capabilityProfile?.supportedSystems ?? [];
  const limitations =
    capabilities.knownLimitations ?? capabilityProfile?.knownLimitations ?? [];
  const mfgAvailability =
    capabilities.manufacturerSpecificAvailability ??
    capabilityProfile?.manufacturerSpecificAvailability;

  const handleSelectAndDiagnose = async () => {
    await selectVehicle(vehicleProfile);
    navigate('/diagnostics');
  };

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/garage"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to My Garage
        </Link>

        <div className="flex flex-wrap items-center gap-2.5">
          {!isSelected && (
            <button
              type="button"
              onClick={() => void selectVehicle(vehicleProfile)}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Set Active Vehicle
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleSelectAndDiagnose()}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
          >
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            Open Simulated Diagnostics
          </button>
        </div>
      </div>

      {/* Vehicle Identity & Compatibility Overview */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className={`font-semibold ${statusInfo.textClass}`}>
              {statusInfo.label}
            </span>
            <span aria-hidden="true">·</span>
            <span>{identity.marketLabel}</span>
            <span aria-hidden="true">·</span>
            <span>Market Code: {identity.market}</span>
          </div>
          {isSelected && (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Active Workspace Vehicle
            </span>
          )}
        </div>

        <h2 className="mt-1.5 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
          {identity.modelYear} {identity.manufacturer} {identity.model} — {identity.variant}
        </h2>
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
          {identity.disclaimer}
        </p>

        <dl className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 text-xs sm:grid-cols-2 lg:grid-cols-4 dark:border-slate-800">
          <div>
            <dt className="text-slate-500 dark:text-slate-400">Manufacturer</dt>
            <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
              {identity.manufacturer} ({manufacturer?.country ?? 'Japan'})
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 dark:text-slate-400">Generation &amp; Chassis Series</dt>
            <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
              {identity.generation}
              {generation ? ` · ${generation.chassisSeries}` : ''}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 dark:text-slate-400">Model-Year Range</dt>
            <dd className="mt-0.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {identity.modelYearRange
                ? formatYearRange(
                    identity.modelYearRange.startYear,
                    identity.modelYearRange.endYear
                  )
                : variant
                ? formatYearRange(
                    variant.modelYearRange.startYear,
                    variant.modelYearRange.endYear
                  )
                : String(identity.modelYear)}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 dark:text-slate-400">Compatibility Status</dt>
            <dd className={`mt-0.5 font-semibold ${statusInfo.textClass}`}>
              {statusInfo.label}
            </dd>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {statusInfo.description}
            </p>
          </div>
        </dl>
      </section>

      {/* Vehicle Identifiers & Powertrain Specs */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Vehicle &amp; ECU Identifiers
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Standard 17-character ISO 3779 VINs are strictly separated from Japanese chassis frame numbers.
          </p>
          <dl className="mt-4 divide-y divide-slate-100 text-xs dark:divide-slate-800">
            <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0">
              <dt className="text-slate-500 dark:text-slate-400">Standard VIN (ISO 3779)</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {identity.standardVin ?? 'None (Non-VIN / JDM Frame Market)'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-slate-500 dark:text-slate-400">Japanese Frame Number</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {identity.japaneseFrameNumber ?? 'Not applicable / Unknown'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-slate-500 dark:text-slate-400">Chassis Code</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {identity.chassisCode}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5 last:pb-0">
              <dt className="text-slate-500 dark:text-slate-400">ECU-Reported Identifier (Mode 09)</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {identity.ecuReportedIdentifier ?? 'None / Unsupported on ECU'}
              </dd>
            </div>
          </dl>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Engine &amp; Transmission Configuration
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Unknown or market-dependent values remain explicitly unspecified rather than guessed.
          </p>
          <dl className="mt-4 divide-y divide-slate-100 text-xs dark:divide-slate-800">
            <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0">
              <dt className="text-slate-500 dark:text-slate-400">Engine</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {engine ? engine.engineCode : identity.engine} ({identity.fuelType})
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-slate-500 dark:text-slate-400">Displacement &amp; Cylinders</dt>
              <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {engine
                  ? `${formatNullableSpec(engine.displacementCc, ' cc')} · ${formatNullableSpec(
                      engine.cylinders,
                      ' cyl'
                    )}`
                  : 'Unknown / Not specified'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-slate-500 dark:text-slate-400">Ignition / Emissions</dt>
              <dd className="text-slate-900 dark:text-slate-100">
                {engine ? `${engine.ignitionType} ignition` : 'Unknown'} ·{' '}
                {formatNullableSpec(engine?.emissionsStandard)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2.5 last:pb-0">
              <dt className="text-slate-500 dark:text-slate-400">Transmission</dt>
              <dd className="text-slate-900 dark:text-slate-100">
                {identity.transmission} · Code: {formatNullableSpec(transmission?.code)} · Gears:{' '}
                <span className="font-mono tabular-nums">
                  {formatNullableSpec(transmission?.gears)}
                </span>
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Diagnostic Capabilities: Protocols, Services, Manufacturer-Specific */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
          Diagnostic Protocols, ECU Addresses &amp; OBD-II Services
        </h3>
        <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-3 text-xs">
            <div>
              <p className="font-medium text-slate-500 dark:text-slate-400">
                Communication Protocols
              </p>
              <ul className="mt-1 space-y-1 font-mono text-slate-900 dark:text-slate-100">
                {capabilities.supportedProtocols.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="font-medium text-slate-500 dark:text-slate-400">
                ECU Addresses &amp; Profiles
              </p>
              <ul className="mt-1 space-y-1 font-mono text-slate-900 dark:text-slate-100">
                {ecus.length > 0 ? (
                  ecus.map((e) => (
                    <li key={e.id}>
                      {e.ecuAddress} · {e.ecuName} (Cal: {e.simulatedCalibrationId ?? 'Unknown'})
                    </li>
                  ))
                ) : (
                  <li>
                    {capabilities.ecuAddress} · {capabilities.ecuName}
                  </li>
                )}
              </ul>
            </div>
            <div>
              <p className="font-medium text-slate-500 dark:text-slate-400">
                Manufacturer-Specific Diagnostics
              </p>
              <p className="mt-1 font-medium text-slate-800 dark:text-slate-200">
                {mfgAvailability?.status === 'unavailable'
                  ? 'Unavailable in Milestone 2'
                  : mfgAvailability?.status ?? 'Unavailable'}
              </p>
              {mfgAvailability?.notes && (
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {mfgAvailability.notes}
                </p>
              )}
            </div>
          </div>

          <div className="lg:col-span-2">
            <p className="mb-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              Standard OBD-II Service Modes (Supported vs Unsupported)
            </p>
            <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                    <th className="px-3 py-2 font-medium">Mode</th>
                    <th className="px-3 py-2 font-medium">Service</th>
                    <th className="px-3 py-2 text-right font-medium">Profile Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {ALL_STANDARD_SERVICES.map((mode) => {
                    const def = OBD_SERVICES[mode];
                    const isSupported = capabilities.supportedServices.includes(mode);
                    return (
                      <tr key={mode}>
                        <td className="px-3 py-2 font-mono text-slate-500 dark:text-slate-400">
                          {mode}
                        </td>
                        <td className="px-3 py-2 text-slate-800 dark:text-slate-200">
                          {def.name}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-medium ${
                            isSupported
                              ? 'text-blue-700 dark:text-blue-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {isSupported ? 'Supported (Simulated)' : 'Unsupported'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      {/* Supported PIDs & Vehicle Systems */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
          <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Mode 01 PID Support Matrix
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                  <th className="px-4 py-2.5 font-medium">PID</th>
                  <th className="px-4 py-2.5 font-medium">Parameter</th>
                  <th className="px-4 py-2.5 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {inspectedPids.map((pid) => {
                  const def = PID_DEFINITIONS[pid];
                  const supported = capabilities.supportedPids.includes(pid);
                  return (
                    <tr key={pid}>
                      <td className="px-4 py-2 font-mono text-slate-500 dark:text-slate-400">
                        {pid}
                      </td>
                      <td className="px-4 py-2 text-slate-900 dark:text-slate-100">
                        {def.name}
                      </td>
                      <td
                        className={`px-4 py-2 text-right font-medium ${
                          supported
                            ? 'text-blue-700 dark:text-blue-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {supported ? 'Supported (Simulated)' : 'Unsupported'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
          <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Vehicle Systems Support
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Unsupported subsystems are explicitly labeled unavailable.
            </p>
          </div>
          {systems.length === 0 ? (
            <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
              Only generic Powertrain ECM simulation is configured for this local fixture; all other vehicle subsystems are unsupported.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                    <th className="px-4 py-2.5 font-medium">Subsystem</th>
                    <th className="px-4 py-2.5 text-right font-medium">Availability</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {systems.map((sys) => (
                    <tr key={sys.system}>
                      <td className="px-4 py-2.5">
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          {sys.label}
                        </p>
                        {sys.notes && (
                          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            {sys.notes}
                          </p>
                        )}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-medium align-top whitespace-nowrap ${
                          sys.supported
                            ? 'text-blue-700 dark:text-blue-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {sys.supported
                          ? `Supported (${getCompatibilityStatusPresentation(sys.status).label})`
                          : 'Unsupported / Unavailable'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Known Limitations & Evidence Provenance */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Known Limitations
          </h3>
          {limitations.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              {capabilities.compatibilityNotes}
            </p>
          ) : (
            <ul className="mt-3 list-disc space-y-2 pl-4 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {limitations.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Evidence &amp; Provenance
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Verification records and standard references backing this profile.
          </p>
          {evidence.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              No external evidence records attached; local unverified entry.
            </p>
          ) : (
            <div className="mt-3 divide-y divide-slate-200 text-xs dark:divide-slate-800">
              {evidence.map((ev) => {
                const evStatus = getCompatibilityStatusPresentation(ev.verificationStatus);
                return (
                  <div key={ev.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {ev.sourceName}
                      </span>
                      <span className={`font-medium ${evStatus.textClass}`}>
                        {evStatus.label}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      Scope: {ev.evidenceScope.replace(/_/g, ' ')} · Type:{' '}
                      {ev.sourceType.replace(/_/g, ' ')} · Checked:{' '}
                      {ev.dateChecked ?? 'Not checked externally'} · URL:{' '}
                      {ev.sourceUrl ?? 'Not provided'}
                    </p>
                    <p className="mt-1 text-slate-700 dark:text-slate-200">
                      <span className="font-medium">Claim supported:</span> {ev.supportedClaim}
                    </p>
                    {ev.notes && (
                      <p className="mt-1 text-slate-600 dark:text-slate-400">{ev.notes}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
