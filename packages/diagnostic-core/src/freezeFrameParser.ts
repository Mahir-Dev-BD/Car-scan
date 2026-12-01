import { decodePidResponse, parseRawHexFrame } from './hexParser';
import type { DecodedPidReading, FreezeFrameSnapshot, PidCode } from './types';

export interface FreezeFrameRawEntry {
  pid: PidCode;
  rawHex: string;
}

export function parseFreezeFrameEntries(
  entries: FreezeFrameRawEntry[],
  frameNumber = 0,
  triggerDtc: string | null = null,
  timestamp = new Date().toISOString()
): FreezeFrameSnapshot {
  const readings: DecodedPidReading[] = [];
  const rawHexParts: string[] = [];

  for (const entry of entries) {
    rawHexParts.push(entry.rawHex);
    const parsed = parseRawHexFrame(entry.rawHex);
    if (!parsed.ok) {
      readings.push(
        decodePidResponse(entry.pid, entry.rawHex, {
          mode: '02',
          timestamp,
        })
      );
      continue;
    }

    readings.push(
      decodePidResponse(entry.pid, entry.rawHex, {
        mode: '02',
        supportStatus: 'supported',
        timestamp,
      })
    );
  }

  return {
    frameNumber,
    triggerDtc,
    rawHex: rawHexParts.join(' | '),
    timestamp,
    readings,
  };
}
