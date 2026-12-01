import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, Plus, Search } from 'lucide-react';
import { ALL_STANDARD_SERVICES, PRIMARY_SENSOR_PIDS } from '@kurumadiag/diagnostic-core';
import {
  classifyVehicleIdentifier,
  type CompatibilityStatus,
  getEnginesForVariant,
  getModelsForManufacturer,
  getTransmissionsForVariant,
  getVariantsForModel,
  MANUFACTURERS,
  validateAndResolveVehicleProfile,
  type VehicleMarket,
  type VehicleProfile,
} from '@kurumadiag/vehicle-data';
import {
  useGarageVehicles,
  useSaveVehicleMutation,
} from '../hooks/useDiagnosticQueries';
import { useAppStore } from '../store/useAppStore';
import { getCompatibilityStatusPresentation } from '../utils/formatters';

type MarketFilter = 'ALL' | VehicleMarket;
type CompatibilityFilter = 'ALL' | CompatibilityStatus;

export const GaragePage: React.FC = () => {
  const navigate = useNavigate();
  const { data: vehicles = [], isLoading } = useGarageVehicles();
  const saveVehicleMutation = useSaveVehicleMutation();
  const selectedVehicleId = useAppStore((s) => s.selectedVehicleId);
  const selectVehicle = useAppStore((s) => s.selectVehicle);

  // Garage List Filter State
  const [marketFilter, setMarketFilter] = useState<MarketFilter>('ALL');
  const [compatibilityFilter, setCompatibilityFilter] =
    useState<CompatibilityFilter>('ALL');
  const [manufacturerFilter, setManufacturerFilter] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  // Vehicle Discovery & Builder State
  const [showDiscovery, setShowDiscovery] = useState(true);
  const [builderMode, setBuilderMode] = useState<'catalog' | 'custom'>('catalog');
  const [selectedMfgId, setSelectedMfgId] = useState<string>('toyota');
  const [selectedModelId, setSelectedModelId] = useState<string>('toyota-corolla');
  const [selectedMarket, setSelectedMarket] = useState<MarketFilter>('ALL');
  const [selectedVariantId, setSelectedVariantId] = useState<string>(
    'toyota-corolla-nze161-bd'
  );
  const [selectedEngineId, setSelectedEngineId] = useState<string>('toyota-1nz-fe');
  const [selectedTransmissionId, setSelectedTransmissionId] =
    useState<string>('toyota-super-cvti');
  const [selectedModelYear, setSelectedModelYear] = useState<number>(2017);
  const [identifierInput, setIdentifierInput] = useState<string>('');
  const [builderMessage, setBuilderMessage] = useState<string | null>(null);

  // Custom Unverified Fixture State
  const [customModel, setCustomModel] = useState('');
  const [customYear, setCustomYear] = useState(2019);
  const [customChassis, setCustomChassis] = useState('');
  const [customEngine, setCustomEngine] = useState('');
  const [customTransmission, setCustomTransmission] = useState('CVT');
  const [customFuel, setCustomFuel] = useState<VehicleProfile['identity']['fuelType']>('Petrol');
  const [customMarket, setCustomMarket] = useState<VehicleMarket>('BD_IMPORT');

  const modelsForMfg = useMemo(
    () => getModelsForManufacturer(selectedMfgId),
    [selectedMfgId]
  );

  const variantsForModel = useMemo(
    () => (selectedModelId ? getVariantsForModel(selectedModelId, selectedMarket) : []),
    [selectedModelId, selectedMarket]
  );

  const activeVariant = useMemo(
    () => variantsForModel.find((v) => v.id === selectedVariantId) ?? variantsForModel[0] ?? null,
    [variantsForModel, selectedVariantId]
  );

  const enginesForVariant = useMemo(
    () => (activeVariant ? getEnginesForVariant(activeVariant.id) : []),
    [activeVariant]
  );

  const transmissionsForVariant = useMemo(
    () => (activeVariant ? getTransmissionsForVariant(activeVariant.id) : []),
    [activeVariant]
  );

  // Synchronize cascading selections when Manufacturer changes
  useEffect(() => {
    const models = getModelsForManufacturer(selectedMfgId);
    const nextModelId = models[0]?.id ?? '';
    setSelectedModelId(nextModelId);
  }, [selectedMfgId]);

  // Synchronize variant when Model or Market changes
  useEffect(() => {
    const variants = selectedModelId
      ? getVariantsForModel(selectedModelId, selectedMarket)
      : [];
    const nextVariant = variants[0];
    setSelectedVariantId(nextVariant?.id ?? '');
    if (nextVariant) {
      setSelectedEngineId(nextVariant.defaultEngineId);
      setSelectedTransmissionId(nextVariant.defaultTransmissionId);
      setSelectedModelYear(nextVariant.modelYearRange.startYear);
    }
  }, [selectedModelId, selectedMarket]);

  // Synchronize engine/transmission/default year ONLY when activeVariant changes (never silently overwrite user year input)
  useEffect(() => {
    if (!activeVariant) return;
    setSelectedEngineId(activeVariant.defaultEngineId);
    setSelectedTransmissionId(activeVariant.defaultTransmissionId);
    setSelectedModelYear(activeVariant.modelYearRange.startYear);
    setBuilderMessage(null);
  }, [activeVariant?.id]);

  const identifierClassification = useMemo(
    () => classifyVehicleIdentifier(identifierInput),
    [identifierInput]
  );

  const previewResolution = useMemo(() => {
    if (!activeVariant) return null;
    const effectiveEngineId = activeVariant.engineIds.includes(selectedEngineId)
      ? selectedEngineId
      : activeVariant.defaultEngineId;
    const effectiveTransmissionId = activeVariant.transmissionIds.includes(
      selectedTransmissionId
    )
      ? selectedTransmissionId
      : activeVariant.defaultTransmissionId;

    return validateAndResolveVehicleProfile(activeVariant.id, {
      modelYear: selectedModelYear,
      engineId: effectiveEngineId,
      transmissionId: effectiveTransmissionId,
      standardVin:
        identifierClassification.kind === 'standard_vin'
          ? identifierClassification.standardVin
          : undefined,
      japaneseFrameNumber:
        identifierClassification.kind === 'recognized_japanese_frame' ||
        identifierClassification.isSyntacticJapaneseFrame
          ? identifierClassification.japaneseFrameNumber
          : undefined,
      chassisCode:
        identifierClassification.kind === 'recognized_chassis_code' ||
        identifierClassification.kind === 'recognized_japanese_frame'
          ? identifierClassification.extractedChassisPrefix ?? undefined
          : undefined,
    });
  }, [
    activeVariant,
    selectedModelYear,
    selectedEngineId,
    selectedTransmissionId,
    identifierClassification,
  ]);

  const previewProfile =
    previewResolution && previewResolution.ok ? previewResolution.profile : null;
  const previewError =
    previewResolution && !previewResolution.ok ? previewResolution.error : null;

  const filteredVehicles = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return vehicles.filter((v) => {
      if (marketFilter !== 'ALL' && v.identity.market !== marketFilter) {
        return false;
      }
      if (
        compatibilityFilter !== 'ALL' &&
        v.capabilities.compatibilityStatus !== compatibilityFilter
      ) {
        return false;
      }
      if (
        manufacturerFilter !== 'ALL' &&
        v.identity.manufacturer.toLowerCase() !== manufacturerFilter.toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      return (
        v.identity.manufacturer.toLowerCase().includes(q) ||
        v.identity.model.toLowerCase().includes(q) ||
        v.identity.variant.toLowerCase().includes(q) ||
        v.identity.chassisCode.toLowerCase().includes(q) ||
        v.identity.engine.toLowerCase().includes(q) ||
        (v.identity.standardVin ?? '').toLowerCase().includes(q) ||
        (v.identity.japaneseFrameNumber ?? '').toLowerCase().includes(q)
      );
    });
  }, [vehicles, marketFilter, compatibilityFilter, manufacturerFilter, searchTerm]);

  const handleSaveCatalogConfiguration = async (andDiagnose: boolean) => {
    if (!activeVariant) return;
    if (identifierClassification.kind === 'invalid') {
      setBuilderMessage(identifierClassification.validationMessage);
      return;
    }
    if (
      identifierClassification.kind === 'unknown_identifier' &&
      !identifierClassification.isSyntacticJapaneseFrame
    ) {
      setBuilderMessage(identifierClassification.validationMessage);
      return;
    }

    const customId =
      identifierInput.trim() ||
      selectedEngineId !== activeVariant.defaultEngineId ||
      selectedTransmissionId !== activeVariant.defaultTransmissionId
        ? `${activeVariant.id}-${selectedModelYear}-${Date.now()}`
        : activeVariant.id;

    const configuredResult = validateAndResolveVehicleProfile(activeVariant.id, {
      id: customId,
      modelYear: selectedModelYear,
      engineId: selectedEngineId,
      transmissionId: selectedTransmissionId,
      standardVin:
        identifierClassification.kind === 'standard_vin'
          ? identifierClassification.standardVin
          : identifierClassification.kind === 'recognized_japanese_frame' ||
            identifierClassification.isSyntacticJapaneseFrame
          ? null
          : undefined,
      japaneseFrameNumber:
        identifierClassification.kind === 'recognized_japanese_frame' ||
        identifierClassification.isSyntacticJapaneseFrame
          ? identifierClassification.japaneseFrameNumber
          : identifierClassification.kind === 'standard_vin'
          ? null
          : undefined,
      chassisCode:
        identifierClassification.kind === 'recognized_chassis_code' ||
        identifierClassification.kind === 'recognized_japanese_frame'
          ? identifierClassification.extractedChassisPrefix ?? activeVariant.chassisCode
          : activeVariant.chassisCode,
      recordOrigin: customId === activeVariant.id ? 'catalog_seed' : 'user_local',
    });

    if (!configuredResult.ok) {
      setBuilderMessage(configuredResult.error);
      return;
    }

    const configured = configuredResult.profile;
    await saveVehicleMutation.mutateAsync(configured);
    await selectVehicle(configured);
    setBuilderMessage(
      `Saved ${configured.identity.modelYear} ${configured.identity.manufacturer} ${configured.identity.model} to local IndexedDB.`
    );
    if (andDiagnose) {
      navigate('/diagnostics');
    }
  };

  const handleCreateCustomRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customModel.trim() || !customChassis.trim() || !customEngine.trim()) return;
    if (identifierClassification.kind === 'invalid') {
      setBuilderMessage(identifierClassification.validationMessage);
      return;
    }

    const mfgRecord = MANUFACTURERS.find((m) => m.id === selectedMfgId) ?? MANUFACTURERS[0];
    const chassisUpper = customChassis.trim().toUpperCase();
    const id = `custom-${mfgRecord.id}-${chassisUpper.toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now()}`;

    const marketLabel =
      customMarket === 'BD_IMPORT'
        ? 'Bangladesh Import (ex-JDM)'
        : customMarket === 'JDM'
        ? 'Japan Domestic Market (JDM)'
        : 'Global Export';

    const standardVin =
      identifierClassification.kind === 'standard_vin'
        ? identifierClassification.standardVin
        : null;
    const japaneseFrameNumber =
      identifierClassification.kind === 'recognized_japanese_frame' ||
      identifierClassification.isSyntacticJapaneseFrame
        ? identifierClassification.japaneseFrameNumber
        : null;

    const newProfile: VehicleProfile = {
      identity: {
        id,
        manufacturerId: mfgRecord.id,
        manufacturer: mfgRecord.name,
        model: customModel.trim(),
        variant: 'User-Entered Unverified Profile',
        generation: 'Custom Entry',
        modelYear: customYear,
        standardVin,
        japaneseFrameNumber,
        chassisCode: chassisUpper,
        ecuReportedIdentifier: standardVin ?? japaneseFrameNumber,
        market: customMarket,
        marketLabel,
        engine: customEngine.trim(),
        fuelType: customFuel,
        transmission: customTransmission.trim() || 'Unknown / Not specified',
        isSimulatedExample: false,
        disclaimer:
          'User-entered unverified vehicle record stored locally in IndexedDB. Requires physical ECU testing before compatibility claims.',
        syncMetadata: {
          schemaVersion: 2,
          recordOrigin: 'user_local',
          syncState: 'local_only',
          updatedAt: new Date().toISOString(),
        },
      },
      capabilities: {
        vehicleId: id,
        supportedProtocols: ['ISO 15765-4 CAN (Unverified Assumption)'],
        supportedServices: ALL_STANDARD_SERVICES,
        supportedPids: ['00', '01', ...PRIMARY_SENSOR_PIDS],
        ecuAddress: '7E8',
        ecuName: `ECM-${chassisUpper}-UNVERIFIED`,
        simulatedEcuIdentifier: standardVin ?? japaneseFrameNumber,
        simulatedEcuIdentifierKind: standardVin
          ? 'standard_vin'
          : japaneseFrameNumber
          ? 'japanese_frame'
          : 'none',
        sampleCalibrationId: 'UNVERIFIED-LOCAL',
        manufacturerSpecificAvailability: {
          status: 'unavailable',
          protocols: [],
          notes: 'Manufacturer-specific protocols are unavailable for unverified custom entries.',
        },
        knownLimitations: [
          'Unverified local user entry: PID and service availability has not been tested against real hardware.',
        ],
        compatibilityStatus: 'unverified',
        compatibilityNotes:
          'Unverified local vehicle entry stored in IndexedDB for future testing.',
      },
    };

    await saveVehicleMutation.mutateAsync(newProfile);
    await selectVehicle(newProfile);
    setBuilderMessage(
      `Registered unverified record for ${newProfile.identity.modelYear} ${newProfile.identity.manufacturer} ${newProfile.identity.model}.`
    );
    setCustomModel('');
    setCustomChassis('');
    setCustomEngine('');
    setIdentifierInput('');
  };

  const handleSelectAndDiagnose = async (vehicle: VehicleProfile) => {
    await selectVehicle(vehicle);
    navigate('/diagnostics');
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5 sm:flex-row sm:items-center dark:border-slate-800 dark:bg-[#111827]">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            Vehicle Intelligence &amp; My Garage
          </h2>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Select market-specific Japanese vehicle variants, validate VINs vs JDM frame numbers, and inspect diagnostic compatibility before running simulated scans.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowDiscovery((prev) => !prev)}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {showDiscovery ? 'Hide Discovery Builder' : 'Discover & Register Vehicle'}
        </button>
      </div>

      {/* Vehicle Discovery & Identifier Configuration */}
      {showDiscovery && (
        <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Vehicle Discovery &amp; Identifier Lookup
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Keep JDM, Bangladesh-import, and Global variants separate; never treat a Japanese frame number as a 17-character VIN.
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => {
                  setBuilderMode('catalog');
                  setBuilderMessage(null);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  builderMode === 'catalog'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Catalog Discovery
              </button>
              <button
                type="button"
                onClick={() => {
                  setBuilderMode('custom');
                  setBuilderMessage(null);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  builderMode === 'custom'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Register Unverified Vehicle
              </button>
            </div>
          </div>

          {builderMode === 'catalog' ? (
            <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-3">
              {/* Cascading Selectors */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-2">
                <div>
                  <label
                    htmlFor="disc-mfg"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Manufacturer
                  </label>
                  <select
                    id="disc-mfg"
                    value={selectedMfgId}
                    onChange={(e) => setSelectedMfgId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {MANUFACTURERS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="disc-market"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Market
                  </label>
                  <select
                    id="disc-market"
                    value={selectedMarket}
                    onChange={(e) => setSelectedMarket(e.target.value as MarketFilter)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="ALL">All Markets (JDM / BD Import / Global)</option>
                    <option value="BD_IMPORT">Bangladesh Import (ex-JDM)</option>
                    <option value="JDM">Japan Domestic Market (JDM)</option>
                    <option value="GLOBAL">Global / Export</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="disc-model"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Model
                  </label>
                  <select
                    id="disc-model"
                    value={selectedModelId}
                    onChange={(e) => setSelectedModelId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {modelsForMfg.length === 0 ? (
                      <option value="">No catalog models populated</option>
                    ) : (
                      modelsForMfg.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="disc-variant"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Market Variant
                  </label>
                  <select
                    id="disc-variant"
                    value={activeVariant?.id ?? ''}
                    onChange={(e) => setSelectedVariantId(e.target.value)}
                    disabled={variantsForModel.length === 0}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {variantsForModel.length === 0 ? (
                      <option value="">No variant for selected market</option>
                    ) : (
                      variantsForModel.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.chassisCode} · {v.variantName} ({v.market})
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="disc-year"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Model Year{' '}
                    {activeVariant && (
                      <span className="font-mono text-[11px] text-slate-500">
                        ({activeVariant.modelYearRange.startYear}–
                        {activeVariant.modelYearRange.endYear ?? 'Present'})
                      </span>
                    )}
                  </label>
                  <input
                    id="disc-year"
                    type="number"
                    min={activeVariant?.modelYearRange.startYear ?? 1996}
                    max={activeVariant?.modelYearRange.endYear ?? 2027}
                    value={selectedModelYear}
                    onChange={(e) => setSelectedModelYear(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label
                    htmlFor="disc-engine"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Engine
                  </label>
                  <select
                    id="disc-engine"
                    value={selectedEngineId}
                    onChange={(e) => setSelectedEngineId(e.target.value)}
                    disabled={enginesForVariant.length === 0}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {enginesForVariant.map((eng) => (
                      <option key={eng.id} value={eng.id}>
                        {eng.engineCode} · {eng.fuelType}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="disc-trans"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Transmission
                  </label>
                  <select
                    id="disc-trans"
                    value={selectedTransmissionId}
                    onChange={(e) => setSelectedTransmissionId(e.target.value)}
                    disabled={transmissionsForVariant.length === 0}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {transmissionsForVariant.map((tr) => (
                      <option key={tr.id} value={tr.id}>
                        {tr.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="disc-identifier"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Vehicle Identifier (Optional VIN, Frame No., or Chassis Code)
                  </label>
                  <input
                    id="disc-identifier"
                    type="text"
                    value={identifierInput}
                    onChange={(e) => setIdentifierInput(e.target.value)}
                    placeholder="e.g. NZE161-1048219 or JTNBF4HK1L3091842"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                  <p
                    className={`mt-1 text-[11px] ${
                      identifierClassification.kind === 'invalid'
                        ? 'text-rose-700 dark:text-rose-400'
                        : identifierClassification.kind === 'unknown_identifier'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {identifierClassification.validationMessage}
                  </p>
                </div>
              </div>

              {/* Live Vehicle Profile Summary */}
              <div className="flex flex-col justify-between border-t border-slate-200 pt-4 text-xs lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0 dark:border-slate-800">
                {previewError ? (
                  <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                    <p className="font-semibold">Configuration Rejected</p>
                    <p className="mt-1">{previewError}</p>
                  </div>
                ) : !previewProfile ? (
                  <div className="text-slate-500 dark:text-slate-400">
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      No Matching Variant for Selected Market
                    </p>
                    <p className="mt-1">
                      Try switching Market to All Markets, or switch to Register Unverified Vehicle.
                    </p>
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        Vehicle Profile Summary
                      </span>
                      <span
                        className={`font-semibold ${
                          getCompatibilityStatusPresentation(
                            previewProfile.capabilities.compatibilityStatus
                          ).textClass
                        }`}
                      >
                        {
                          getCompatibilityStatusPresentation(
                            previewProfile.capabilities.compatibilityStatus
                          ).label
                        }
                      </span>
                    </div>

                    <dl className="mt-3 space-y-1.5 text-xs">
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Model &amp; Market</dt>
                        <dd className="text-right font-medium text-slate-900 dark:text-slate-100">
                          {previewProfile.identity.modelYear}{' '}
                          {previewProfile.identity.manufacturer}{' '}
                          {previewProfile.identity.model} ({previewProfile.identity.market})
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Chassis</dt>
                        <dd className="font-mono text-slate-900 dark:text-slate-100">
                          {previewProfile.identity.chassisCode}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Standard VIN</dt>
                        <dd className="font-mono text-slate-900 dark:text-slate-100">
                          {previewProfile.identity.standardVin ?? 'None (Non-VIN)'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">JDM Frame No.</dt>
                        <dd className="font-mono text-slate-900 dark:text-slate-100">
                          {previewProfile.identity.japaneseFrameNumber ?? '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Powertrain</dt>
                        <dd className="text-right text-slate-900 dark:text-slate-100">
                          {previewProfile.identity.engine} · {previewProfile.identity.transmission}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Diagnostic Scope</dt>
                        <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                          {previewProfile.capabilities.supportedServices.length} Services ·{' '}
                          {previewProfile.capabilities.supportedPids.length} PIDs
                        </dd>
                      </div>
                    </dl>
                  </div>
                )}

                {builderMessage && (
                  <p className="mt-3 text-[11px] font-medium text-blue-700 dark:text-blue-400">
                    {builderMessage}
                  </p>
                )}

                {previewProfile && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={saveVehicleMutation.isPending}
                      onClick={() => void handleSaveCatalogConfiguration(false)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      Save to Garage
                    </button>
                    <button
                      type="button"
                      disabled={saveVehicleMutation.isPending}
                      onClick={() => void handleSaveCatalogConfiguration(true)}
                      className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
                    >
                      Select &amp; Diagnose
                    </button>
                    <Link
                      to={`/garage/${previewProfile.identity.id}`}
                      className="rounded-lg px-2.5 py-2 text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400 whitespace-nowrap"
                    >
                      Inspect Profile
                    </Link>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleCreateCustomRecord(e)}
              className="mt-4 space-y-4"
            >
              <p className="text-xs text-slate-600 dark:text-slate-400">
                User-entered custom vehicles are tagged strictly as{' '}
                <strong className="text-slate-900 dark:text-slate-100">Unverified</strong> and stored locally in IndexedDB.
              </p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Manufacturer
                  </label>
                  <select
                    value={selectedMfgId}
                    onChange={(e) => setSelectedMfgId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {MANUFACTURERS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Model
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Aqua / Prius"
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Model Year
                  </label>
                  <input
                    type="number"
                    min={1996}
                    max={2027}
                    required
                    value={customYear}
                    onChange={(e) => setCustomYear(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Market
                  </label>
                  <select
                    value={customMarket}
                    onChange={(e) => setCustomMarket(e.target.value as VehicleMarket)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="BD_IMPORT">Bangladesh Import (ex-JDM)</option>
                    <option value="JDM">Japan Domestic Market (JDM)</option>
                    <option value="GLOBAL">Global Export</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Chassis Code
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. NHP10"
                    value={customChassis}
                    onChange={(e) => setCustomChassis(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Engine &amp; Fuel
                  </label>
                  <div className="mt-1 flex gap-2">
                    <input
                      type="text"
                      required
                      placeholder="e.g. 1NZ-FXE"
                      value={customEngine}
                      onChange={(e) => setCustomEngine(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                    <select
                      value={customFuel}
                      onChange={(e) =>
                        setCustomFuel(
                          e.target.value as VehicleProfile['identity']['fuelType']
                        )
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    >
                      <option value="Petrol">Petrol</option>
                      <option value="Hybrid (Petrol/Electric)">Hybrid</option>
                      <option value="Diesel">Diesel</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Transmission
                  </label>
                  <input
                    type="text"
                    value={customTransmission}
                    onChange={(e) => setCustomTransmission(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    VIN or Japanese Frame Number (Optional)
                  </label>
                  <input
                    type="text"
                    value={identifierInput}
                    onChange={(e) => setIdentifierInput(e.target.value)}
                    placeholder="e.g. NHP10-6142890 or 17-char ISO VIN"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {identifierClassification.validationMessage}
                  </p>
                </div>
              </div>

              {builderMessage && (
                <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                  {builderMessage}
                </p>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="submit"
                  disabled={saveVehicleMutation.isPending}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  Save Unverified Profile
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Filter vehicles by market"
            className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800/80"
          >
            {(
              [
                { id: 'ALL', label: 'All Markets' },
                { id: 'BD_IMPORT', label: 'BD Import' },
                { id: 'JDM', label: 'JDM' },
                { id: 'GLOBAL', label: 'Global' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={marketFilter === tab.id}
                onClick={() => setMarketFilter(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  marketFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by manufacturer"
            value={manufacturerFilter}
            onChange={(e) => setManufacturerFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <option value="ALL">All Manufacturers</option>
            {MANUFACTURERS.map((m) => (
              <option key={m.id} value={m.name}>
                {m.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by compatibility status"
            value={compatibilityFilter}
            onChange={(e) => setCompatibilityFilter(e.target.value as CompatibilityFilter)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <option value="ALL">All Statuses</option>
            <option value="simulated_example">Simulated Example</option>
            <option value="unverified">Unverified</option>
            <option value="partially_verified">Partially Verified</option>
            <option value="verified">Verified</option>
          </select>
        </div>

        <div className="relative w-full lg:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search model, chassis, VIN, frame..."
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Vehicle Grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="h-52 animate-pulse rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]"
            />
          ))}
        </div>
      ) : filteredVehicles.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-[#111827]">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No matching vehicle profiles
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Adjust your filters or register an unverified vehicle profile above.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filteredVehicles.map((vehicle) => {
            const isSelected = vehicle.identity.id === selectedVehicleId;
            const statusInfo = getCompatibilityStatusPresentation(
              vehicle.capabilities.compatibilityStatus
            );
            return (
              <article
                key={vehicle.identity.id}
                className={`flex flex-col justify-between rounded-lg border p-5 transition-colors ${
                  isSelected
                    ? 'border-blue-600 bg-white dark:border-blue-500 dark:bg-[#111827]'
                    : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        <span className={`font-semibold ${statusInfo.textClass}`}>
                          {statusInfo.label}
                        </span>{' '}
                        <span aria-hidden="true">·</span> {vehicle.identity.marketLabel}
                      </p>
                      <h3 className="mt-1 font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                        <Link
                          to={`/garage/${vehicle.identity.id}`}
                          className="hover:text-blue-600 dark:hover:text-blue-400"
                        >
                          {vehicle.identity.modelYear} {vehicle.identity.manufacturer}{' '}
                          {vehicle.identity.model}
                        </Link>
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        {vehicle.identity.variant} · {vehicle.identity.generation}
                      </p>
                    </div>
                    {isSelected && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Active
                      </span>
                    )}
                  </div>

                  {/* Separated Identity & Diagnostic Capabilities */}
                  <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Engine &amp; Fuel</span>
                      <p className="mt-0.5 text-slate-900 dark:text-slate-100">
                        {vehicle.identity.engine} ({vehicle.identity.fuelType})
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Transmission</span>
                      <p className="mt-0.5 text-slate-900 dark:text-slate-100">
                        {vehicle.identity.transmission}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">
                        Standard VIN
                      </span>
                      <p className="mt-0.5 font-mono text-[11px] text-slate-800 dark:text-slate-200">
                        {vehicle.identity.standardVin ?? 'None (Non-VIN Market)'}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">
                        Japanese Frame No.
                      </span>
                      <p className="mt-0.5 font-mono text-[11px] text-slate-800 dark:text-slate-200">
                        {vehicle.identity.japaneseFrameNumber ?? '—'}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Protocol</span>
                      <p className="mt-0.5 font-mono text-[11px] text-slate-800 dark:text-slate-200">
                        {vehicle.capabilities.supportedProtocols[0]}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">
                        Supported Services &amp; PIDs
                      </span>
                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-800 dark:text-slate-200">
                        Modes: {vehicle.capabilities.supportedServices.join(', ')} ·{' '}
                        {vehicle.capabilities.supportedPids.length} PIDs
                      </p>
                    </div>
                  </div>

                  <p className="mt-3 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {vehicle.capabilities.compatibilityNotes}
                  </p>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    Chassis: {vehicle.identity.chassisCode}
                    {vehicle.identity.ecuReportedIdentifier
                      ? ` · ECU ID: ${vehicle.identity.ecuReportedIdentifier}`
                      : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    <Link
                      to={`/garage/${vehicle.identity.id}`}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      Details
                    </Link>
                    {!isSelected && (
                      <button
                        type="button"
                        onClick={() => void selectVehicle(vehicle)}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        Select
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleSelectAndDiagnose(vehicle)}
                      className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
                    >
                      Diagnose
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
