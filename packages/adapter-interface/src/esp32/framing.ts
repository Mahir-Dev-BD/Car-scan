import {
  createEsp32ProtocolError,
  type Esp32ProtocolError,
} from './errors';
import {
  ESP32_DEFAULT_MAX_MESSAGE_BYTES,
  getUtf8ByteLength,
  parseEsp32Envelope,
  serializeEsp32Envelope,
  type Esp32ParseOptions,
  type Esp32ParseResult,
  type Esp32ProtocolMessage,
} from './messages';

export type Esp32FrameDecodeOutcome = Esp32ParseResult;

export interface SerialFrameDecoderOptions extends Esp32ParseOptions {
  maxMessageBytes?: number;
}

const LONE_SURROGATE_PATTERN =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Incremental newline-delimited JSON (NDJSON) frame decoder for Web Serial over USB.
 *
 * Framing rules:
 * - Each message is a single valid UTF-8 JSON object terminated by `\n` (`\r\n` tolerated on read).
 * - Uses strict UTF-8 decoding (`fatal: true`): invalid or truncated UTF-8 sequences are
 *   rejected with `INVALID_MESSAGE` rather than silently replaced with U+FFFD.
 * - Handles multi-byte UTF-8 sequences split across chunk boundaries and multi-message reads.
 * - Enforces `maxMessageBytes` before allocating unbounded memory on missing newlines,
 *   recovering cleanly at the next `\n` boundary.
 * - `reset()` and `flush()` clear all partial line and UTF-8 decoder state.
 * - Never executes browser SerialPort I/O directly (pure framing layer).
 */
export class SerialJsonFrameDecoder {
  private readonly maxMessageBytes: number;
  private readonly parseOptions: Esp32ParseOptions;
  private textDecoder = new TextDecoder('utf-8', { fatal: true });
  private buffer = '';
  private lineByteCount = 0;
  private discardingReason: 'oversized' | 'invalid_utf8' | null = null;

  constructor(options?: SerialFrameDecoderOptions) {
    this.maxMessageBytes =
      options?.maxMessageBytes ?? ESP32_DEFAULT_MAX_MESSAGE_BYTES;
    this.parseOptions = {
      maxMessageBytes: this.maxMessageBytes,
      supportedVersions: options?.supportedVersions,
      safetyContext: options?.safetyContext,
    };
  }

  private clearLineState(): void {
    this.buffer = '';
    this.lineByteCount = 0;
    this.textDecoder = new TextDecoder('utf-8', { fatal: true });
  }

  public push(chunk: Uint8Array | string): Esp32FrameDecodeOutcome[] {
    if (typeof chunk === 'string') {
      return this.pushString(chunk);
    }
    return this.pushBytes(chunk);
  }

  private pushBytes(chunk: Uint8Array): Esp32FrameDecodeOutcome[] {
    if (chunk.byteLength === 0) {
      return [];
    }

    const outcomes: Esp32FrameDecodeOutcome[] = [];
    let cursor = 0;

    while (cursor < chunk.byteLength) {
      const newlineIndex = chunk.indexOf(0x0a, cursor);

      if (this.discardingReason !== null) {
        if (newlineIndex === -1) {
          return outcomes;
        }
        this.discardingReason = null;
        this.clearLineState();
        cursor = newlineIndex + 1;
        continue;
      }

      if (newlineIndex === -1) {
        const segment = chunk.subarray(cursor);
        const nextBytes = this.lineByteCount + segment.byteLength;
        if (nextBytes > this.maxMessageBytes) {
          this.clearLineState();
          this.discardingReason = 'oversized';
          outcomes.push({
            ok: false,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              `Web Serial frame exceeded maxMessageBytes (${nextBytes} > ${this.maxMessageBytes}) before newline delimiter.`,
              {
                details: {
                  byteLength: nextBytes,
                  maxMessageBytes: this.maxMessageBytes,
                },
              }
            ),
          });
          return outcomes;
        }

        try {
          const decoded = this.textDecoder.decode(segment, { stream: true });
          this.buffer += decoded;
          this.lineByteCount = nextBytes;
        } catch {
          this.clearLineState();
          this.discardingReason = 'invalid_utf8';
          outcomes.push({
            ok: false,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              'Web Serial frame contains invalid UTF-8 byte sequence.'
            ),
          });
        }
        return outcomes;
      }

      const segment = chunk.subarray(cursor, newlineIndex);
      cursor = newlineIndex + 1;

      const totalBytes = this.lineByteCount + segment.byteLength;
      if (totalBytes > this.maxMessageBytes) {
        this.clearLineState();
        outcomes.push({
          ok: false,
          error: createEsp32ProtocolError(
            'INVALID_MESSAGE',
            `Web Serial frame exceeded maxMessageBytes (${totalBytes} > ${this.maxMessageBytes}).`,
            {
              details: {
                byteLength: totalBytes,
                maxMessageBytes: this.maxMessageBytes,
              },
            }
          ),
        });
        continue;
      }

      let decodedSegment: string;
      try {
        decodedSegment = this.textDecoder.decode(segment, { stream: false });
      } catch {
        this.clearLineState();
        outcomes.push({
          ok: false,
          error: createEsp32ProtocolError(
            'INVALID_MESSAGE',
            'Web Serial frame contains invalid or truncated UTF-8 byte sequence.'
          ),
        });
        continue;
      }

      const rawLine = (this.buffer + decodedSegment).replace(/\r$/, '');
      this.clearLineState();

      if (rawLine.trim().length === 0) {
        continue;
      }

      outcomes.push(parseEsp32Envelope(rawLine, this.parseOptions));
    }

    return outcomes;
  }

  private pushString(text: string): Esp32FrameDecodeOutcome[] {
    if (!text) {
      return [];
    }

    const outcomes: Esp32FrameDecodeOutcome[] = [];
    let cursor = 0;

    while (cursor < text.length) {
      const newlineIndex = text.indexOf('\n', cursor);

      if (this.discardingReason !== null) {
        if (newlineIndex === -1) {
          return outcomes;
        }
        this.discardingReason = null;
        this.clearLineState();
        cursor = newlineIndex + 1;
        continue;
      }

      if (newlineIndex === -1) {
        const segment = text.slice(cursor);
        if (LONE_SURROGATE_PATTERN.test(segment)) {
          this.clearLineState();
          this.discardingReason = 'invalid_utf8';
          outcomes.push({
            ok: false,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              'Web Serial frame contains invalid UTF-16 surrogate sequence.'
            ),
          });
          return outcomes;
        }
        const segmentBytes = getUtf8ByteLength(segment);
        const nextBytes = this.lineByteCount + segmentBytes;
        if (nextBytes > this.maxMessageBytes) {
          this.clearLineState();
          this.discardingReason = 'oversized';
          outcomes.push({
            ok: false,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              `Web Serial frame exceeded maxMessageBytes (${nextBytes} > ${this.maxMessageBytes}) before newline delimiter.`,
              {
                details: {
                  byteLength: nextBytes,
                  maxMessageBytes: this.maxMessageBytes,
                },
              }
            ),
          });
        } else {
          this.buffer += segment;
          this.lineByteCount = nextBytes;
        }
        break;
      }

      const segment = text.slice(cursor, newlineIndex);
      cursor = newlineIndex + 1;

      if (LONE_SURROGATE_PATTERN.test(segment)) {
        this.clearLineState();
        outcomes.push({
          ok: false,
          error: createEsp32ProtocolError(
            'INVALID_MESSAGE',
            'Web Serial frame contains invalid UTF-16 surrogate sequence.'
          ),
        });
        continue;
      }

      const rawLine = (this.buffer + segment).replace(/\r$/, '');
      const lineBytes = this.lineByteCount + getUtf8ByteLength(segment);
      this.clearLineState();

      if (lineBytes > this.maxMessageBytes) {
        outcomes.push({
          ok: false,
          error: createEsp32ProtocolError(
            'INVALID_MESSAGE',
            `Web Serial frame exceeded maxMessageBytes (${lineBytes} > ${this.maxMessageBytes}).`,
            {
              details: {
                byteLength: lineBytes,
                maxMessageBytes: this.maxMessageBytes,
              },
            }
          ),
        });
        continue;
      }

      if (rawLine.trim().length === 0) {
        continue;
      }

      outcomes.push(parseEsp32Envelope(rawLine, this.parseOptions));
    }

    return outcomes;
  }

  /**
   * Flushes any incomplete buffered bytes when a serial stream closes and clears all decoder state.
   */
  public flush(): Esp32FrameDecodeOutcome[] {
    const previousDiscard = this.discardingReason;
    this.discardingReason = null;

    let remainingText = '';
    let utf8Error = false;
    try {
      remainingText = this.textDecoder.decode();
    } catch {
      utf8Error = true;
    }

    const leftover = (this.buffer + remainingText).trim();
    this.clearLineState();

    if (previousDiscard !== null) {
      return [];
    }

    if (utf8Error) {
      return [
        {
          ok: false,
          error: createEsp32ProtocolError(
            'INVALID_MESSAGE',
            'Serial stream ended with an incomplete or invalid UTF-8 byte sequence.'
          ),
        },
      ];
    }

    if (leftover.length > 0) {
      return [
        {
          ok: false,
          error: createEsp32ProtocolError(
            'INVALID_MESSAGE',
            'Serial stream ended with an incomplete JSON frame missing newline delimiter.'
          ),
        },
      ];
    }

    return [];
  }

  public reset(): void {
    this.discardingReason = null;
    this.clearLineState();
  }

  public getBufferedByteLength(): number {
    return this.lineByteCount;
  }
}

/**
 * Encodes an ESP32 protocol envelope for Web Serial (UTF-8 JSON + `\n` delimiter).
 */
export function encodeSerialJsonFrame(
  message: Esp32ProtocolMessage,
  maxMessageBytes: number = ESP32_DEFAULT_MAX_MESSAGE_BYTES
): string {
  const json = serializeEsp32Envelope(message, maxMessageBytes - 1);
  return `${json}\n`;
}

/**
 * Encodes an ESP32 protocol envelope as a single UTF-8 JSON WebSocket text frame.
 * Each WebSocket message frame must carry exactly one envelope.
 */
export function encodeWebSocketJsonFrame(
  message: Esp32ProtocolMessage,
  maxMessageBytes: number = ESP32_DEFAULT_MAX_MESSAGE_BYTES
): string {
  return serializeEsp32Envelope(message, maxMessageBytes);
}

/**
 * Decodes and validates a single WebSocket text/binary UTF-8 frame containing
 * exactly one ESP32 JSON protocol envelope.
 */
export function decodeWebSocketJsonFrame(
  frameData: string | Uint8Array,
  options?: Esp32ParseOptions
): Esp32ParseResult {
  let rawText: string;
  if (typeof frameData === 'string') {
    rawText = frameData;
  } else {
    const maxBytes = options?.maxMessageBytes ?? ESP32_DEFAULT_MAX_MESSAGE_BYTES;
    if (frameData.byteLength > maxBytes) {
      return {
        ok: false,
        error: createEsp32ProtocolError(
          'INVALID_MESSAGE',
          `WebSocket frame exceeds maxMessageBytes (${frameData.byteLength} > ${maxBytes}).`,
          {
            details: {
              byteLength: frameData.byteLength,
              maxMessageBytes: maxBytes,
            },
          }
        ),
      };
    }
    try {
      rawText = new TextDecoder('utf-8', { fatal: true }).decode(frameData);
    } catch {
      return {
        ok: false,
        error: createEsp32ProtocolError(
          'INVALID_MESSAGE',
          'WebSocket frame contains invalid UTF-8 byte sequence.'
        ),
      };
    }
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: createEsp32ProtocolError(
        'INVALID_MESSAGE',
        'WebSocket frame payload is empty.'
      ),
    };
  }

  return parseEsp32Envelope(trimmed, options);
}

export type { Esp32ProtocolError };
