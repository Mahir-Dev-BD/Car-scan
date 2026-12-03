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

/**
 * Incremental newline-delimited JSON (NDJSON) frame decoder for Web Serial over USB.
 *
 * Framing rules:
 * - Each message is a single UTF-8 JSON object terminated by `\n` (`\r\n` tolerated on read).
 * - Handles partial frames split across arbitrary chunk boundaries and multi-message reads.
 * - Enforces `maxMessageBytes` before allocating unbounded memory on missing newlines,
 *   recovering cleanly at the next `\n` boundary.
 * - Never executes browser SerialPort I/O directly (pure framing layer).
 */
export class SerialJsonFrameDecoder {
  private readonly maxMessageBytes: number;
  private readonly parseOptions: Esp32ParseOptions;
  private readonly textDecoder = new TextDecoder('utf-8', { fatal: false });
  private buffer = '';
  private discardingOversizedLine = false;

  constructor(options?: SerialFrameDecoderOptions) {
    this.maxMessageBytes =
      options?.maxMessageBytes ?? ESP32_DEFAULT_MAX_MESSAGE_BYTES;
    this.parseOptions = {
      maxMessageBytes: this.maxMessageBytes,
      supportedVersions: options?.supportedVersions,
    };
  }

  public push(chunk: Uint8Array | string): Esp32FrameDecodeOutcome[] {
    const text =
      typeof chunk === 'string'
        ? chunk
        : this.textDecoder.decode(chunk, { stream: true });

    if (!text) {
      return [];
    }

    const outcomes: Esp32FrameDecodeOutcome[] = [];
    let cursor = 0;

    while (cursor < text.length) {
      const newlineIndex = text.indexOf('\n', cursor);

      if (this.discardingOversizedLine) {
        if (newlineIndex === -1) {
          return outcomes;
        }
        this.discardingOversizedLine = false;
        this.buffer = '';
        cursor = newlineIndex + 1;
        continue;
      }

      if (newlineIndex === -1) {
        const segment = text.slice(cursor);
        const combined = this.buffer + segment;
        const combinedBytes = getUtf8ByteLength(combined);
        if (combinedBytes > this.maxMessageBytes) {
          this.buffer = '';
          this.discardingOversizedLine = true;
          outcomes.push({
            ok: false,
            error: createEsp32ProtocolError(
              'INVALID_MESSAGE',
              `Web Serial frame exceeded maxMessageBytes (${combinedBytes} > ${this.maxMessageBytes}) before newline delimiter.`,
              {
                details: {
                  byteLength: combinedBytes,
                  maxMessageBytes: this.maxMessageBytes,
                },
              }
            ),
          });
        } else {
          this.buffer = combined;
        }
        break;
      }

      const segment = text.slice(cursor, newlineIndex);
      cursor = newlineIndex + 1;

      const rawLine = (this.buffer + segment).replace(/\r$/, '');
      this.buffer = '';

      if (rawLine.trim().length === 0) {
        continue;
      }

      outcomes.push(parseEsp32Envelope(rawLine, this.parseOptions));
    }

    return outcomes;
  }

  /**
   * Flushes any incomplete buffered bytes when a serial stream closes.
   */
  public flush(): Esp32FrameDecodeOutcome[] {
    const remainingText = this.textDecoder.decode();
    const outcomes = remainingText ? this.push(remainingText) : [];

    if (this.discardingOversizedLine) {
      this.discardingOversizedLine = false;
      this.buffer = '';
      return outcomes;
    }

    const leftover = this.buffer.trim();
    this.buffer = '';
    if (leftover.length > 0) {
      outcomes.push({
        ok: false,
        error: createEsp32ProtocolError(
          'INVALID_MESSAGE',
          'Serial stream ended with an incomplete JSON frame missing newline delimiter.'
        ),
      });
    }
    return outcomes;
  }

  public reset(): void {
    this.buffer = '';
    this.discardingOversizedLine = false;
  }

  public getBufferedByteLength(): number {
    return getUtf8ByteLength(this.buffer);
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
