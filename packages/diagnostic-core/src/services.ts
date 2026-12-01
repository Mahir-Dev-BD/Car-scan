import type { ObdServiceDefinition, ObdServiceMode } from './types';

export const OBD_SERVICES: Record<ObdServiceMode, ObdServiceDefinition> = {
  '01': {
    mode: '01',
    name: 'Current Powertrain Data',
    description: 'Reads live emission-related sensor values and supported PID bitmasks.',
    isWriteOperation: false,
  },
  '02': {
    mode: '02',
    name: 'Freeze-Frame Data',
    description: 'Reads captured operating conditions stored when an emission-related DTC was set.',
    isWriteOperation: false,
  },
  '03': {
    mode: '03',
    name: 'Stored Diagnostic Trouble Codes',
    description: 'Reads confirmed emission-related trouble codes stored in ECU memory.',
    isWriteOperation: false,
  },
  '04': {
    mode: '04',
    name: 'Clear Diagnostic Information',
    description: 'Clears simulated DTCs, freeze-frame data, and readiness monitors.',
    isWriteOperation: true,
    simulatedOnlyNote: 'Simulated only in Milestone 1 — never performs real ECU writes.',
  },
  '07': {
    mode: '07',
    name: 'Pending Diagnostic Trouble Codes',
    description: 'Reads faults detected during the current or last completed drive cycle.',
    isWriteOperation: false,
  },
  '09': {
    mode: '09',
    name: 'Vehicle Information',
    description: 'Reads VIN, calibration IDs, and ECU identifiers where supported.',
    isWriteOperation: false,
  },
  '0A': {
    mode: '0A',
    name: 'Permanent Diagnostic Trouble Codes',
    description: 'Reads permanent DTCs retained until verified clear by on-board monitoring.',
    isWriteOperation: false,
  },
};

export const ALL_STANDARD_SERVICES: ObdServiceMode[] = ['01', '02', '03', '04', '07', '09', '0A'];
