import { PID_DEFINITIONS } from '@kurumadiag/diagnostic-core';
import {
  AdapterError,
  DiagnosticRequestSchema,
  type AdapterKind,
  type DiagnosticRequest,
} from './types';

const ALLOWED_MODE01_PIDS = new Set<string>(Object.keys(PID_DEFINITIONS));
const ALLOWED_MODE02_PIDS = new Set<string>(['02', ...Object.keys(PID_DEFINITIONS)]);
const ALLOWED_MODE09_PIDS = new Set<string>(['00', '02', '04']);

export interface RequestSafetyContext {
  adapterKind: AdapterKind;
  isSimulated: boolean;
}

export interface ValidatedDiagnosticRequest extends DiagnosticRequest {
  normalizedCommand: string;
}

/**
 * Enforces KurumaDiag safety rules:
 * - Only standard allowlisted OBD-II read diagnostic commands are accepted.
 * - Mode 04 DTC clearing is strictly restricted to simulated adapters.
 * - Arbitrary raw CAN frames, UDS write routines, security access, and ECU coding are rejected.
 */
export function validateSafeDiagnosticRequest(
  request: DiagnosticRequest,
  context: RequestSafetyContext
): ValidatedDiagnosticRequest {
  if ((context.adapterKind === 'simulated') !== context.isSimulated) {
    throw new AdapterError(
      'COMMAND_REJECTED',
      `Inconsistent adapter safety context: adapterKind="${context.adapterKind}" conflicts with isSimulated=${String(context.isSimulated)}.`,
      { category: 'safety', recoverable: false }
    );
  }

  const schemaResult = DiagnosticRequestSchema.safeParse(request);
  if (!schemaResult.success) {
    throw new AdapterError(
      'COMMAND_REJECTED',
      `Invalid diagnostic request structure: ${schemaResult.error.issues[0]?.message ?? 'rejected'}`,
      { category: 'safety', recoverable: true }
    );
  }

  const normalizedCommand = request.rawCommand.trim().replace(/\s+/g, ' ').toUpperCase();
  const normalizedPid = request.pid?.trim().toUpperCase().padStart(2, '0');

  // Strict hex/space allowlist prevents arbitrary AT commands, multi-frame injections, or non-OBD strings
  if (!/^[0-9A-F]{2}( [0-9A-F]{2}){0,2}$/.test(normalizedCommand)) {
    throw new AdapterError(
      'COMMAND_REJECTED',
      `Rejected non-standard or unrestricted raw command "${request.rawCommand}".`,
      { category: 'safety', recoverable: true }
    );
  }

  switch (request.mode) {
    case '01': {
      if (request.frameNumber !== undefined) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode 01 does not accept frameNumber/subfunction parameter (received ${request.frameNumber}).`,
          { category: 'safety', recoverable: true }
        );
      }
      if (!normalizedPid || !ALLOWED_MODE01_PIDS.has(normalizedPid)) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode 01 PID "${request.pid ?? ''}" is not in the standard allowlist.`,
          { category: 'safety', recoverable: true }
        );
      }
      const expected = `01 ${normalizedPid}`;
      if (normalizedCommand !== expected) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode 01 command mismatch: expected "${expected}", received "${normalizedCommand}".`,
          { category: 'safety', recoverable: true }
        );
      }
      return { ...request, pid: normalizedPid, normalizedCommand };
    }

    case '02': {
      if (!normalizedPid || !ALLOWED_MODE02_PIDS.has(normalizedPid)) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode 02 PID "${request.pid ?? ''}" is not in the standard allowlist.`,
          { category: 'safety', recoverable: true }
        );
      }
      const frameNum = request.frameNumber ?? 0;
      if (frameNum !== 0) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Only freeze-frame #0 is allowlisted in Milestone 3A (received frame ${frameNum}).`,
          { category: 'safety', recoverable: true }
        );
      }
      const expected = `02 ${normalizedPid} 00`;
      if (normalizedCommand !== expected) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode 02 command mismatch: expected "${expected}", received "${normalizedCommand}".`,
          { category: 'safety', recoverable: true }
        );
      }
      return { ...request, pid: normalizedPid, frameNumber: frameNum, normalizedCommand };
    }

    case '03':
    case '07':
    case '0A': {
      if (request.pid !== undefined || request.frameNumber !== undefined) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode ${request.mode} does not accept PID or frameNumber subfunctions.`,
          { category: 'safety', recoverable: true }
        );
      }
      if (normalizedCommand !== request.mode) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode ${request.mode} does not accept extra payload bytes ("${normalizedCommand}").`,
          { category: 'safety', recoverable: true }
        );
      }
      return { ...request, normalizedCommand };
    }

    case '04': {
      if (context.adapterKind !== 'simulated' || !context.isSimulated) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          'Safety policy blocks Mode 04 DTC clearing on non-simulated adapters in Milestone 3A.',
          { category: 'safety', recoverable: true }
        );
      }
      if (request.pid !== undefined || request.frameNumber !== undefined) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          'Mode 04 does not accept PID or frameNumber subfunctions.',
          { category: 'safety', recoverable: true }
        );
      }
      if (normalizedCommand !== '04') {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode 04 does not accept extra payload bytes ("${normalizedCommand}").`,
          { category: 'safety', recoverable: true }
        );
      }
      return { ...request, normalizedCommand };
    }

    case '09': {
      if (request.frameNumber !== undefined) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode 09 does not accept frameNumber parameter (received ${request.frameNumber}).`,
          { category: 'safety', recoverable: true }
        );
      }
      if (!normalizedPid || !ALLOWED_MODE09_PIDS.has(normalizedPid)) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode 09 PID "${request.pid ?? ''}" is not in the standard read-only allowlist.`,
          { category: 'safety', recoverable: true }
        );
      }
      const expected = `09 ${normalizedPid}`;
      if (normalizedCommand !== expected) {
        throw new AdapterError(
          'COMMAND_REJECTED',
          `Mode 09 command mismatch: expected "${expected}", received "${normalizedCommand}".`,
          { category: 'safety', recoverable: true }
        );
      }
      return { ...request, pid: normalizedPid, normalizedCommand };
    }
  }
}
