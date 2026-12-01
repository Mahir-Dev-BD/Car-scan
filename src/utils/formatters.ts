import type { DataQuality, DecodedPidReading } from '@kurumadiag/diagnostic-core';

export function formatReadingValue(
  reading: DecodedPidReading | undefined,
  unitSystem: 'metric' | 'imperial'
): { displayValue: string; displayUnit: string; isError: boolean } {
  if (!reading) {
    return { displayValue: '—', displayUnit: '', isError: false };
  }

  if (reading.supportStatus === 'unsupported' || reading.quality === 'unsupported') {
    return { displayValue: 'Unsupported', displayUnit: '', isError: true };
  }

  if (reading.quality === 'timeout') {
    return { displayValue: 'Timeout', displayUnit: '', isError: true };
  }

  if (reading.quality === 'malformed') {
    return { displayValue: 'Malformed', displayUnit: '', isError: true };
  }

  if (reading.quality === 'ecu_error' || reading.quality === 'no_data') {
    return { displayValue: 'ECU Error', displayUnit: '', isError: true };
  }

  if (reading.value === null) {
    return { displayValue: 'No Data', displayUnit: '', isError: true };
  }

  let val = reading.value;
  let unit = reading.unit;

  if (unitSystem === 'imperial') {
    if (unit === '°C') {
      val = Number(((val * 9) / 5 + 32).toFixed(1));
      unit = '°F';
    } else if (unit === 'km/h') {
      val = Number((val * 0.621371).toFixed(1));
      unit = 'mph';
    }
  }

  return {
    displayValue: Number.isInteger(val) ? String(val) : val.toFixed(1),
    displayUnit: unit,
    isError: false,
  };
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString(undefined, {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function getQualityPresentation(quality: DataQuality): {
  label: string;
  textClass: string;
} {
  switch (quality) {
    case 'valid':
      return {
        label: 'Valid',
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'unsupported':
      return {
        label: 'Unsupported',
        textClass: 'text-slate-600 dark:text-slate-400',
      };
    case 'timeout':
      return {
        label: 'Timeout',
        textClass: 'text-amber-700 dark:text-amber-400',
      };
    case 'malformed':
      return {
        label: 'Malformed',
        textClass: 'text-rose-700 dark:text-rose-400',
      };
    case 'ecu_error':
    case 'no_data':
    default:
      return {
        label: quality === 'no_data' ? 'No Data' : 'ECU Error',
        textClass: 'text-rose-700 dark:text-rose-400',
      };
  }
}

export function getCompatibilityStatusPresentation(
  status: 'simulated_example' | 'unverified' | 'partially_verified' | 'verified'
): { label: string; textClass: string; description: string } {
  switch (status) {
    case 'simulated_example':
      return {
        label: 'Simulated Example',
        textClass: 'text-blue-700 dark:text-blue-400',
        description: 'Development simulation fixture only; not verified against physical hardware.',
      };
    case 'partially_verified':
      return {
        label: 'Partially Verified',
        textClass: 'text-amber-700 dark:text-amber-400',
        description: 'Partial documentation or standard reference checked; full vehicle coverage unverified.',
      };
    case 'verified':
      return {
        label: 'Verified',
        textClass: 'text-emerald-700 dark:text-emerald-400',
        description: 'Verified compatibility record with documented evidence.',
      };
    case 'unverified':
    default:
      return {
        label: 'Unverified',
        textClass: 'text-slate-600 dark:text-slate-400',
        description: 'Unverified local or draft profile; requires physical verification.',
      };
  }
}
