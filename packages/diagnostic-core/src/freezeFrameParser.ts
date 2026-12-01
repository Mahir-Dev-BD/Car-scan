import { decodeDtcPair } from './dtcParser';
import { decodePidResponse, parseRawHexFrame } from './hexParser';
import type { DataQuality, DecodedPidReading, FreezeFrameSnapshot, PidCode } from './types';

export interface FreezeFrameRawEntry {
  pid: PidCode;
  rawHex: string;
}

export interface Mode02TriggerDtcResult {
  triggerDtc: string | null;
  quality: DataQuality;
  rawHex: string;
  rawBytes: number[];
  frameNumber: number | null;
  errorReason?: string;
}

export function decodeMode02TriggerDtc(rawHex: string): Mode02TriggerDtcResult {
  const parsed = parseRawHexFrame(rawHex);
  if (!parsed.ok) {
    return {
      triggerDtc: null,
      quality: parsed.quality,
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      frameNumber: null,
      errorReason: parsed.errorReason,
    };
  }

  if (parsed.bytes.length !== 5 || parsed.bytes[0] !== 0x42 || parsed.bytes[1] !== 0x02) {
    return {
      triggerDtc: null,
      quality: 'malformed',
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      frameNumber: null,
      errorReason: `Unexpected Mode 02 PID 02 response frame: ${parsed.normalizedHex}`,
    };
  }

  const frameNumber = parsed.bytes[2];
  const code = decodeDtcPair(parsed.bytes[3], parsed.bytes[4]);
  if (!code) {
    return {
      triggerDtc: null,
      quality: 'valid',
      rawHex: parsed.normalizedHex,
      rawBytes: parsed.bytes,
      frameNumber,
      errorReason: 'Mode 02 PID 02 reported 00 00 (no trigger DTC recorded)',
    };
  }

  return {
    triggerDtc: code,
    quality: 'valid',
    rawHex: parsed.normalizedHex,
    rawBytes: parsed.bytes,
    frameNumber,
  };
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
