import { describe, expect, it } from 'vitest';
import {
  decodeDtcPair,
  decodeMode02TriggerDtc,
  decodeMode09CalibrationIdResponse,
  decodeMode09SupportedPidsBitmask,
  decodeMode09VinResponse,
  decodePid01DataBytes,
  decodePidResponse,
  decodeSupportedPidsBitmask,
  parseDtcResponse,
  parseFreezeFrameEntries,
  resolveDtcProtocolFormat,
} from '@kurumadiag/diagnostic-core';

describe('OBD-II PID decoding', () => {
  it('decodes Engine RPM (PID 0C): ((A * 256) + B) / 4', () => {
    const reading = decodePidResponse('0C', '41 0C 1A F8');
    expect(reading.quality).toBe('valid');
    expect(reading.supportStatus).toBe('supported');
    expect(reading.value).toBe(((0x1a * 256) + 0xf8) / 4); // 1726 rpm
    expect(reading.unit).toBe('rpm');
    expect(reading.rawBytes).toEqual([0x41, 0x0c, 0x1a, 0xf8]);
    expect(reading.timestamp).toBeTruthy();
  });

  it('decodes Vehicle Speed (PID 0D): A km/h', () => {
    const reading = decodePidResponse('0D', '41 0D 52');
    expect(reading.quality).toBe('valid');
    expect(reading.value).toBe(82);
    expect(reading.unit).toBe('km/h');
  });

  it('decodes Engine Coolant Temperature (PID 05): A - 40 °C', () => {
    const reading = decodePidResponse('05', '41 05 80');
    expect(reading.quality).toBe('valid');
    expect(reading.value).toBe(88);
    expect(reading.unit).toBe('°C');
  });

  it('decodes Throttle Position (PID 11): (A * 100) / 255 %', () => {
    const reading = decodePidResponse('11', '41 11 80');
    expect(reading.quality).toBe('valid');
    expect(reading.value).toBe(Number(((128 * 100) / 255).toFixed(1)));
    expect(reading.unit).toBe('%');
  });

  it('decodes Intake Air Temperature (PID 0F): A - 40 °C', () => {
    const reading = decodePidResponse('0F', '41 0F 48');
    expect(reading.quality).toBe('valid');
    expect(reading.value).toBe(32);
    expect(reading.unit).toBe('°C');
  });

  it('decodes Calculated Engine Load (PID 04): (A * 100) / 255 %', () => {
    const reading = decodePidResponse('04', '41 04 66');
    expect(reading.quality).toBe('valid');
    expect(reading.value).toBe(Number(((102 * 100) / 255).toFixed(1)));
    expect(reading.unit).toBe('%');
  });

  it('decodes supported PID bitmask (41 00)', () => {
    const supported = decodeSupportedPidsBitmask('41 00 BE 1F A8 13');
    expect(supported).toContain('01');
    expect(supported).toContain('04');
    expect(supported).toContain('05');
    expect(supported).toContain('0C');
    expect(supported).toContain('0D');
    expect(decodeSupportedPidsBitmask('41 00 BE 1F A8')).toEqual([]);
  });
});

describe('Mode 01 PID 01 monitor status decoding', () => {
  it('exposes MIL on/off, stored DTC count, and spark-ignition monitor readiness', () => {
    // 0x82 = MIL ON + 2 DTCs; 0x17 = continuous misfire/fuel/comp supported, misfire incomplete (0x10)
    // 0xE5 = Catalyst, Evap, O2, O2 Heater, EGR/VVT supported; 0x05 = Catalyst & Evap incomplete
    const reading = decodePidResponse('01', '41 01 82 17 E5 05');
    expect(reading.quality).toBe('valid');
    expect(reading.value).toBe(2);
    expect(reading.monitorStatus).toBeDefined();
    expect(reading.monitorStatus?.milOn).toBe(true);
    expect(reading.monitorStatus?.dtcCount).toBe(2);
    expect(reading.monitorStatus?.ignitionType).toBe('spark');
    expect(reading.monitorStatus?.supportedMonitorCount).toBe(8);
    expect(reading.monitorStatus?.readyMonitorCount).toBe(5);
    expect(reading.monitorStatus?.incompleteMonitorCount).toBe(3);

    const misfire = reading.monitorStatus?.monitors.find((m) => m.id === 'misfire');
    expect(misfire?.supported).toBe(true);
    expect(misfire?.complete).toBe(false);

    const catalyst = reading.monitorStatus?.monitors.find((m) => m.id === 'catalyst');
    expect(catalyst?.supported).toBe(true);
    expect(catalyst?.complete).toBe(false);

    const secondaryAir = reading.monitorStatus?.monitors.find((m) => m.id === 'secondary_air');
    expect(secondaryAir?.supported).toBe(false);
    expect(secondaryAir?.complete).toBeNull();
  });

  it('decodes compression-ignition PID 01 monitors when Byte B bit 3 is set', () => {
    const reading = decodePidResponse('01', '41 01 00 0F EB 40');
    expect(reading.quality).toBe('valid');
    expect(reading.monitorStatus?.milOn).toBe(false);
    expect(reading.monitorStatus?.dtcCount).toBe(0);
    expect(reading.monitorStatus?.ignitionType).toBe('compression');
    const pmFilter = reading.monitorStatus?.monitors.find((m) => m.id === 'pm_filter');
    expect(pmFilter?.supported).toBe(true);
    expect(pmFilter?.complete).toBe(false);
  });

  it('rejects malformed or incomplete PID 01 monitor payloads', () => {
    // Reserved bit 7 in Byte B set (0x87)
    const reservedBit = decodePidResponse('01', '41 01 00 87 E5 00');
    expect(reservedBit.quality).toBe('malformed');
    expect(reservedBit.value).toBeNull();
    expect(reservedBit.errorReason).toMatch(/reserved bit 7/i);

    // Unsupported monitor marked incomplete (Byte C = 0x00, Byte D = 0x01)
    const contradictory = decodePidResponse('01', '41 01 00 07 00 01');
    expect(contradictory.quality).toBe('malformed');
    expect(contradictory.value).toBeNull();
    expect(contradictory.errorReason).toMatch(/incomplete while marked unsupported/i);

    // Compression ignition reserved bit set in Byte C (0x04)
    const dieselReserved = decodePid01DataBytes([0x00, 0x0f, 0x04, 0x00]);
    expect(dieselReserved.ok).toBe(false);

    // Truncated & overlong PID 01 payloads
    expect(decodePidResponse('01', '41 01 81 07').quality).toBe('malformed');
    expect(decodePidResponse('01', '41 01 81 07 E5 00 FF').quality).toBe('malformed');
  });
});

describe('Unsupported PID and malformed response handling', () => {
  it('never replaces unsupported PID values with zero', () => {
    const fromNegativeResp = decodePidResponse('10', '7F 01 12');
    expect(fromNegativeResp.quality).toBe('unsupported');
    expect(fromNegativeResp.supportStatus).toBe('unsupported');
    expect(fromNegativeResp.value).toBeNull();

    const fromProfileUnsupported = decodePidResponse('0B', '', {
      supportStatus: 'unsupported',
    });
    expect(fromProfileUnsupported.quality).toBe('unsupported');
    expect(fromProfileUnsupported.value).toBeNull();
  });

  it('rejects malformed, truncated, overlong, wrong-header, and NO DATA frames without zeroing', () => {
    expect(decodePidResponse('0C', '41 0C ZZ').quality).toBe('malformed');
    expect(decodePidResponse('0C', '41 0C 1A').quality).toBe('malformed');
    expect(decodePidResponse('0C', '41 0C 1A F8 00').quality).toBe('malformed');
    expect(decodePidResponse('0C', '41 0D 50').quality).toBe('malformed');
    expect(decodePidResponse('05', 'NO DATA').quality).toBe('no_data');
    expect(decodePidResponse('0C', '', { isTimeout: true }).quality).toBe('timeout');
  });
});

describe('Mode 03 / 07 / 0A DTC response parsing', () => {
  it('decodes P0301, P0171, P0420, P0128 byte pairs and 00 00 helper', () => {
    expect(decodeDtcPair(0x03, 0x01)).toBe('P0301');
    expect(decodeDtcPair(0x01, 0x71)).toBe('P0171');
    expect(decodeDtcPair(0x04, 0x20)).toBe('P0420');
    expect(decodeDtcPair(0x01, 0x28)).toBe('P0128');
    expect(decodeDtcPair(0x00, 0x00)).toBeNull();
  });

  it('handles no DTCs (with and without zero padding)', () => {
    const cleanBare = parseDtcResponse('03', '43 00', 'ECU', 'iso15765_count');
    expect(cleanBare.quality).toBe('valid');
    expect(cleanBare.declaredCount).toBe(0);
    expect(cleanBare.dtcs).toEqual([]);
    expect(cleanBare.rawBytes).toEqual([0x43, 0x00]);

    const cleanPadded = parseDtcResponse('03', '43 00 00 00', 'ECU', 'iso15765_count');
    expect(cleanPadded.quality).toBe('valid');
    expect(cleanPadded.declaredCount).toBe(0);
    expect(cleanPadded.dtcs).toEqual([]);
    expect(cleanPadded.rawBytes).toEqual([0x43, 0x00, 0x00, 0x00]);

    expect(parseDtcResponse('07', '47 00 00 00', 'ECU', 'iso15765_count').quality).toBe('valid');
    expect(parseDtcResponse('0A', '4A 00 00 00', 'ECU', 'iso15765_count').quality).toBe('valid');
  });

  it('handles one DTC, multiple DTCs, and zero-padded trailing bytes', () => {
    const oneDtc = parseDtcResponse('03', '43 01 03 01', 'ECU', 'iso15765_count');
    expect(oneDtc.quality).toBe('valid');
    expect(oneDtc.declaredCount).toBe(1);
    expect(oneDtc.dtcs.map((d) => d.code)).toEqual(['P0301']);
    expect(oneDtc.dtcs[0].status).toBe('stored');

    const oneDtcPadded = parseDtcResponse('07', '47 01 04 20 00 00', 'ECU', 'iso15765_count');
    expect(oneDtcPadded.quality).toBe('valid');
    expect(oneDtcPadded.declaredCount).toBe(1);
    expect(oneDtcPadded.dtcs.map((d) => d.code)).toEqual(['P0420']);
    expect(oneDtcPadded.dtcs[0].status).toBe('pending');
    expect(oneDtcPadded.rawBytes).toEqual([0x47, 0x01, 0x04, 0x20, 0x00, 0x00]);

    const multiDtc = parseDtcResponse('03', '43 02 03 01 01 71', 'ECU', 'iso15765_count');
    expect(multiDtc.quality).toBe('valid');
    expect(multiDtc.declaredCount).toBe(2);
    expect(multiDtc.dtcs.map((d) => d.code)).toEqual(['P0301', 'P0171']);

    const permanent = parseDtcResponse('0A', '4A 01 01 28', 'ECU', 'iso15765_count');
    expect(permanent.quality).toBe('valid');
    expect(permanent.dtcs[0].status).toBe('permanent');
    expect(permanent.dtcs[0].code).toBe('P0128');
  });

  it('rejects truncated payloads without inventing or dropping DTCs', () => {
    const missingCount = parseDtcResponse('03', '43', 'ECU', 'iso15765_count');
    expect(missingCount.quality).toBe('malformed');
    expect(missingCount.dtcs).toEqual([]);
    expect(missingCount.rawBytes).toEqual([0x43]);
    expect(missingCount.errorReason).toMatch(/missing DTC count/i);

    const declaredNoPairs = parseDtcResponse('03', '43 01', 'ECU', 'iso15765_count');
    expect(declaredNoPairs.quality).toBe('malformed');
    expect(declaredNoPairs.dtcs).toEqual([]);
    expect(declaredNoPairs.errorReason).toMatch(/Truncated DTC payload/i);

    const declaredTwoGotOne = parseDtcResponse('07', '47 02 03 01', 'ECU', 'iso15765_count');
    expect(declaredTwoGotOne.quality).toBe('malformed');
    expect(declaredTwoGotOne.dtcs).toEqual([]);
    expect(declaredTwoGotOne.rawBytes).toEqual([0x47, 0x02, 0x03, 0x01]);
  });

  it('rejects odd-length payloads and ambiguous non-zero trailing bytes', () => {
    const oddZeroPad = parseDtcResponse('03', '43 00 00', 'ECU', 'iso15765_count');
    expect(oddZeroPad.quality).toBe('malformed');
    expect(oddZeroPad.dtcs).toEqual([]);
    expect(oddZeroPad.errorReason).toMatch(/Odd-length DTC payload/i);

    const oddPartialDtc = parseDtcResponse('03', '43 01 03', 'ECU', 'iso15765_count');
    expect(oddPartialDtc.quality).toBe('malformed');
    expect(oddPartialDtc.dtcs).toEqual([]);

    const oddExtraByte = parseDtcResponse('0A', '4A 01 01 28 00', 'ECU', 'iso15765_count');
    expect(oddExtraByte.quality).toBe('malformed');
    expect(oddExtraByte.dtcs).toEqual([]);

    // Non-zero bytes beyond declared count (1 declared, 2 pairs supplied) must be rejected
    const ambiguousExtra = parseDtcResponse('03', '43 01 03 01 01 71', 'ECU', 'iso15765_count');
    expect(ambiguousExtra.quality).toBe('malformed');
    expect(ambiguousExtra.dtcs).toEqual([]);
    expect(ambiguousExtra.errorReason).toMatch(/Ambiguous DTC payload/i);

    // Null 00 00 pair inside declared count must be rejected
    const nullPairDeclared = parseDtcResponse('03', '43 01 00 00', 'ECU', 'iso15765_count');
    expect(nullPairDeclared.quality).toBe('malformed');
    expect(nullPairDeclared.dtcs).toEqual([]);
  });

  it('handles ECU negative responses and unexpected response headers', () => {
    const negResp = parseDtcResponse('0A', '7F 0A 11', 'ECU', 'iso15765_count');
    expect(negResp.quality).toBe('ecu_error');
    expect(negResp.dtcs).toEqual([]);
    expect(negResp.rawBytes).toEqual([0x7f, 0x0a, 0x11]);
    expect(negResp.errorReason).toContain('7F 0A 11');

    const wrongModeHeader = parseDtcResponse('03', '47 01 03 01', 'ECU', 'iso15765_count');
    expect(wrongModeHeader.quality).toBe('malformed');
    expect(wrongModeHeader.dtcs).toEqual([]);
    expect(wrongModeHeader.rawBytes).toEqual([0x47, 0x01, 0x03, 0x01]);
    expect(wrongModeHeader.errorReason).toMatch(/Unexpected DTC response header/i);

    const wrongServiceHeader = parseDtcResponse('07', '41 01 03 01', 'ECU', 'iso15765_count');
    expect(wrongServiceHeader.quality).toBe('malformed');
    expect(wrongServiceHeader.dtcs).toEqual([]);

    const invalidHex = parseDtcResponse('03', '43 ZZ 01', 'ECU', 'iso15765_count');
    expect(invalidHex.quality).toBe('malformed');
    expect(invalidHex.dtcs).toEqual([]);
  });

  it('resolves protocol formats explicitly and rejects unsupported/unknown protocols without assuming CAN', () => {
    expect(resolveDtcProtocolFormat('ISO 15765-4 CAN (11-bit, 500 kbps)')).toMatchObject({
      format: 'iso15765_count',
      supported: true,
    });
    expect(resolveDtcProtocolFormat('ISO 9141-2')).toMatchObject({
      format: 'j1850_unprefixed',
      supported: true,
    });
    expect(resolveDtcProtocolFormat('SAE J1850 PWM')).toMatchObject({
      format: 'j1850_unprefixed',
      supported: true,
    });
    expect(resolveDtcProtocolFormat('Unknown')).toMatchObject({
      format: 'unknown',
      supported: false,
    });
    expect(resolveDtcProtocolFormat('JOBD-Proprietary-Legacy')).toMatchObject({
      format: 'unsupported',
      supported: false,
    });

    const j1850Parsed = parseDtcResponse('03', '43 03 01 01 71', 'ECU', 'j1850_unprefixed');
    expect(j1850Parsed.quality).toBe('valid');
    expect(j1850Parsed.dtcs.map((d) => d.code)).toEqual(['P0301', 'P0171']);

    const unsupportedRes = parseDtcResponse('03', '43 01 03 01', 'ECU', 'unsupported');
    expect(unsupportedRes.quality).toBe('unsupported');
    expect(unsupportedRes.dtcs).toEqual([]);

    const unknownRes = parseDtcResponse('03', '43 01 03 01', 'ECU', 'unknown');
    expect(unknownRes.quality).toBe('unsupported');
    expect(unknownRes.dtcs).toEqual([]);
  });
});

describe('Mode 09 identifier, calibration ID, and Mode 02 trigger DTC decoding', () => {
  it('accepts a valid 17-character ISO 3779 VIN', () => {
    // JTNBF4HK1L3091842
    const hex =
      '49 02 01 4A 54 4E 42 46 34 48 4B 31 4C 33 30 39 31 38 34 32';
    const res = decodeMode09VinResponse(hex);
    expect(res.quality).toBe('valid');
    expect(res.responseValid).toBe(true);
    expect(res.identifierStatus).toBe('valid_standard_vin');
    expect(res.standardVin).toBe('JTNBF4HK1L3091842');
    expect(res.ecuReportedIdentifier).toBe('JTNBF4HK1L3091842');
    expect(res.recordCount).toBe(1);
    expect(res.rawBytes.length).toBe(20);
  });

  it('marks valid non-standard JDM frame identifier response as quality valid without misrepresenting it as standardVin', () => {
    // NZE161-1048219 (14 chars)
    const hex = '49 02 01 4E 5A 45 31 36 31 2D 31 30 34 38 32 31 39';
    const res = decodeMode09VinResponse(hex);
    expect(res.quality).toBe('valid');
    expect(res.responseValid).toBe(true);
    expect(res.standardVin).toBeNull();
    expect(res.ecuReportedIdentifier).toBe('NZE161-1048219');
    expect(res.identifierStatus).toBe('non_standard_identifier');
    expect(res.classificationNote).toMatch(/non-standard identifier/i);
    expect(res.rawHex).toBe(hex);
    expect(res.rawBytes.length).toBe(17);
  });

  it('rejects non-standard identifiers containing invalid symbol garbage as malformed', () => {
    // NZE161*BAD
    const badSymbol = '49 02 01 4E 5A 45 31 36 31 2A 42 41 44';
    const res = decodeMode09VinResponse(badSymbol);
    expect(res.quality).toBe('malformed');
    expect(res.responseValid).toBe(false);
    expect(res.standardVin).toBeNull();
    expect(res.identifierStatus).toBe('invalid_vin_format');
  });

  it('rejects 17-char strings containing disallowed ISO 3779 characters (I, O, Q, symbols)', () => {
    // "JTNBF4HKOL3091842" contains 'O'
    const withO =
      '49 02 01 4A 54 4E 42 46 34 48 4B 4F 4C 33 30 39 31 38 34 32';
    const res = decodeMode09VinResponse(withO);
    expect(res.quality).toBe('malformed');
    expect(res.responseValid).toBe(false);
    expect(res.standardVin).toBeNull();
    expect(res.ecuReportedIdentifier).toBe('JTNBF4HKOL3091842');
    expect(res.identifierStatus).toBe('invalid_vin_format');
  });

  it('rejects invalid Mode 09 headers, record counts, non-printable bytes, and negative ECU responses', () => {
    // Wrong record count = 02
    const badCount =
      '49 02 02 4A 54 4E 42 46 34 48 4B 31 4C 33 30 39 31 38 34 32';
    expect(decodeMode09VinResponse(badCount).standardVin).toBeNull();
    expect(decodeMode09VinResponse(badCount).identifierStatus).toBe('invalid_vin_format');
    expect(decodeMode09VinResponse(badCount).quality).toBe('malformed');

    // Wrong PID header (49 04)
    expect(decodeMode09VinResponse('49 04 01 31 32 33').standardVin).toBeNull();

    // Non-printable byte 0x00 inside VIN payload
    const nonPrintable =
      '49 02 01 4A 54 4E 42 46 34 48 4B 00 4C 33 30 39 31 38 34 32';
    expect(decodeMode09VinResponse(nonPrintable).standardVin).toBeNull();
    expect(decodeMode09VinResponse(nonPrintable).errorReason).toMatch(/non-printable/i);

    // Unsupported negative response
    const neg = decodeMode09VinResponse('7F 09 12');
    expect(neg.quality).toBe('unsupported');
    expect(neg.responseValid).toBe(false);
    expect(neg.identifierStatus).toBe('unsupported');
    expect(neg.standardVin).toBeNull();
  });

  it('deliberately classifies Mode 09 PID 00 positive and negative ECU responses', () => {
    const bitmask = decodeMode09SupportedPidsBitmask('49 00 01 50 00 00 00');
    expect(bitmask.ok).toBe(true);
    expect(bitmask.status).toBe('valid');
    expect(bitmask.quality).toBe('valid');
    expect(bitmask.supportedPids).toEqual(['02', '04']);

    const unsupportedService = decodeMode09SupportedPidsBitmask('7F 09 11');
    expect(unsupportedService.ok).toBe(false);
    expect(unsupportedService.status).toBe('unsupported_service');
    expect(unsupportedService.quality).toBe('unsupported');

    const unsupportedPid12 = decodeMode09SupportedPidsBitmask('7F 09 12');
    expect(unsupportedPid12.ok).toBe(false);
    expect(unsupportedPid12.status).toBe('unsupported_pid');
    expect(unsupportedPid12.quality).toBe('unsupported');

    const unsupportedPid31 = decodeMode09SupportedPidsBitmask('7F 09 31');
    expect(unsupportedPid31.ok).toBe(false);
    expect(unsupportedPid31.status).toBe('unsupported_pid');
    expect(unsupportedPid31.quality).toBe('unsupported');

    const noData = decodeMode09SupportedPidsBitmask('NO DATA');
    expect(noData.ok).toBe(false);
    expect(noData.status).toBe('unavailable');
    expect(noData.quality).toBe('no_data');

    const busyUnavailable = decodeMode09SupportedPidsBitmask('7F 09 22');
    expect(busyUnavailable.ok).toBe(false);
    expect(busyUnavailable.status).toBe('unavailable');
    expect(busyUnavailable.quality).toBe('ecu_error');

    const pendingUnavailable = decodeMode09SupportedPidsBitmask('7F 09 78');
    expect(pendingUnavailable.ok).toBe(false);
    expect(pendingUnavailable.status).toBe('unavailable');
    expect(pendingUnavailable.quality).toBe('ecu_error');

    const otherEcuError = decodeMode09SupportedPidsBitmask('7F 09 10');
    expect(otherEcuError.ok).toBe(false);
    expect(otherEcuError.status).toBe('ecu_error');
    expect(otherEcuError.quality).toBe('ecu_error');

    const truncatedNeg = decodeMode09SupportedPidsBitmask('7F 09');
    expect(truncatedNeg.ok).toBe(false);
    expect(truncatedNeg.status).toBe('malformed');
    expect(truncatedNeg.quality).toBe('malformed');

    const wrongServiceNeg = decodeMode09SupportedPidsBitmask('7F 01 12');
    expect(wrongServiceNeg.ok).toBe(false);
    expect(wrongServiceNeg.status).toBe('malformed');
    expect(wrongServiceNeg.quality).toBe('malformed');
  });

  it('enforces exact 16-byte record decoding and multi-record validation for Mode 09 PID 04 CALID', () => {
    const asciiHex16 = (text: string) =>
      Array.from({ length: 16 }, (_, idx) =>
        (idx < text.length ? text.charCodeAt(idx) : 0x00)
          .toString(16)
          .toUpperCase()
          .padStart(2, '0')
      ).join(' ');

    // One valid 16-byte CALID record ("89663-12J40-SIM" + one 0x00 byte = 16 bytes)
    const calHex = `49 04 01 ${asciiHex16('89663-12J40-SIM')}`;
    const cal = decodeMode09CalibrationIdResponse(calHex);
    expect(cal.quality).toBe('valid');
    expect(cal.responseValid).toBe(true);
    expect(cal.calibrationId).toBe('89663-12J40-SIM');
    expect(cal.calibrationIds).toEqual(['89663-12J40-SIM']);
    expect(cal.calibrationIdStatus).toBe('valid');
    expect(cal.recordCount).toBe(1);
    expect(cal.rawHex).toBe(calHex);

    // Exact 16-char CALID without NUL padding
    const full16Hex = `49 04 01 ${asciiHex16('89663-12J40-ABCD')}`;
    const full16 = decodeMode09CalibrationIdResponse(full16Hex);
    expect(full16.quality).toBe('valid');
    expect(full16.calibrationId).toBe('89663-12J40-ABCD');
    expect(full16.calibrationIds).toEqual(['89663-12J40-ABCD']);

    // Multiple 16-byte CALID records (recordCount = 2, 32 payload bytes)
    const multiCalHex = `49 04 02 ${asciiHex16('89663-12J40-SIM')} ${asciiHex16('89665-12010-TCU')}`;
    const multiCal = decodeMode09CalibrationIdResponse(multiCalHex);
    expect(multiCal.quality).toBe('valid');
    expect(multiCal.responseValid).toBe(true);
    expect(multiCal.recordCount).toBe(2);
    expect(multiCal.calibrationIds).toEqual(['89663-12J40-SIM', '89665-12010-TCU']);
    expect(multiCal.calibrationId).toBe('89663-12J40-SIM, 89665-12010-TCU');
    expect(multiCal.rawHex).toBe(multiCalHex);

    // Negative / unavailable / unsupported responses
    const unsupportedCal = decodeMode09CalibrationIdResponse('7F 09 12');
    expect(unsupportedCal.calibrationId).toBeNull();
    expect(unsupportedCal.calibrationIds).toEqual([]);
    expect(unsupportedCal.calibrationIdStatus).toBe('unsupported');

    const noDataCal = decodeMode09CalibrationIdResponse('NO DATA');
    expect(noDataCal.calibrationId).toBeNull();
    expect(noDataCal.calibrationIds).toEqual([]);
    expect(noDataCal.calibrationIdStatus).toBe('unavailable');

    // Truncated records (header only, 15 bytes for 1 record, 20 bytes for 2 records)
    expect(decodeMode09CalibrationIdResponse('49 04 01').calibrationIdStatus).toBe('malformed');
    const truncated15 = '49 04 01 38 39 36 36 33 2D 31 32 4A 34 30 2D 53 49 4D';
    const resTrunc15 = decodeMode09CalibrationIdResponse(truncated15);
    expect(resTrunc15.quality).toBe('malformed');
    expect(resTrunc15.calibrationId).toBeNull();
    expect(resTrunc15.calibrationIds).toEqual([]);
    expect(resTrunc15.calibrationIdStatus).toBe('malformed');
    expect(resTrunc15.errorReason).toMatch(/Truncated Mode 09 PID 04 payload/i);

    const truncatedMulti = `49 04 02 ${asciiHex16('89663-12J40-SIM')} 38 39 36 36`;
    const resTruncMulti = decodeMode09CalibrationIdResponse(truncatedMulti);
    expect(resTruncMulti.quality).toBe('malformed');
    expect(resTruncMulti.calibrationIds).toEqual([]);

    // Overlong payload (17 bytes for 1 record) and invalid record count (00)
    const overlong17 = `49 04 01 ${asciiHex16('89663-12J40-SIM')} 00`;
    expect(decodeMode09CalibrationIdResponse(overlong17).calibrationIdStatus).toBe('malformed');
    const zeroCount = `49 04 00 ${asciiHex16('89663-12J40-SIM')}`;
    expect(decodeMode09CalibrationIdResponse(zeroCount).calibrationIdStatus).toBe('malformed');

    // Padding edge cases: all-zero 16-byte record and embedded NUL before trailing bytes
    const allZeroSlot = `49 04 01 ${Array(16).fill('00').join(' ')}`;
    expect(decodeMode09CalibrationIdResponse(allZeroSlot).calibrationIdStatus).toBe('malformed');

    const embeddedNul = `49 04 01 38 39 00 36 33 00 00 00 00 00 00 00 00 00 00 00`;
    const resEmbeddedNul = decodeMode09CalibrationIdResponse(embeddedNul);
    expect(resEmbeddedNul.quality).toBe('malformed');
    expect(resEmbeddedNul.calibrationIdStatus).toBe('malformed');
    expect(resEmbeddedNul.calibrationIds).toEqual([]);
  });

  it('decodes Mode 02 PID 02 trigger DTC and parses Mode 02 freeze-frame entries', () => {
    const trigger = decodeMode02TriggerDtc('42 02 00 01 71');
    expect(trigger.quality).toBe('valid');
    expect(trigger.triggerDtc).toBe('P0171');
    expect(trigger.frameNumber).toBe(0);

    const zeroTrigger = decodeMode02TriggerDtc('42 02 00 00 00');
    expect(zeroTrigger.quality).toBe('valid');
    expect(zeroTrigger.triggerDtc).toBeNull();

    const unsupportedTrigger = decodeMode02TriggerDtc('7F 02 12');
    expect(unsupportedTrigger.quality).toBe('unsupported');
    expect(unsupportedTrigger.triggerDtc).toBeNull();

    const malformedTrigger = decodeMode02TriggerDtc('42 02 00 03');
    expect(malformedTrigger.quality).toBe('malformed');
    expect(malformedTrigger.triggerDtc).toBeNull();

    const ff = parseFreezeFrameEntries(
      [
        { pid: '0C', rawHex: '42 0C 00 19 50' },
        { pid: '05', rawHex: '42 05 00 7E' },
      ],
      0,
      'P0301'
    );
    expect(ff.triggerDtc).toBe('P0301');
    expect(ff.readings[0].value).toBe(1620);
    expect(ff.readings[1].value).toBe(86);
  });
});
