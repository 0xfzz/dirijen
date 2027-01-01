import { pluginApiBase } from '@dirijen/plugin-annotation';
import { errorMessage, sleep } from '@dirijen/web-sdk';
import { type RefObject, useEffect } from 'react';
import { type AndroidStreamMetadata, concatBytes, hasH264Sps } from './android-view-helpers.ts';
import { ANDROID_CLIENT_TIMING, ANDROID_STREAM_KIND, AndroidStreamFrameParser, PLUGIN_ID } from './shared.ts';

const API_BASE = pluginApiBase(PLUGIN_ID);

export interface AndroidStreamMirrorOptions {
  readonly active: boolean;
  readonly streamSerial: string | null;
  readonly openStream:
    | ((url: string, init: { readonly signal: AbortSignal }) => Promise<Response>)
    | undefined;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly onMetadata: (metadata: AndroidStreamMetadata | null) => void;
  readonly onFrameRendered?: ((rendered: boolean) => void) | undefined;
  readonly onError: (message: string | null) => void;
}

/** Decode the framed H.264 binary stream with WebCodecs and paint it to the canvas. */
export function useAndroidStreamMirror({
  active,
  streamSerial,
  openStream,
  canvasRef,
  onMetadata,
  onFrameRendered,
  onError,
}: AndroidStreamMirrorOptions): void {
  useEffect(() => {
    if (!active || streamSerial === null) {
      onMetadata(null);
      onFrameRendered?.(false);
      onError(null);
      return;
    }
    if (openStream === undefined) {
      onError('This host build does not expose binary plugin streams.');
      return;
    }
    if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') {
      onError(
        'Live mirroring needs WebCodecs H.264 support (Chrome/Edge). Screenshot annotation still works.',
      );
      return;
    }
    const controller = new AbortController();
    let decoder: VideoDecoder | null = null;
    let configData: Uint8Array | null = null;
    let currentMetadata: AndroidStreamMetadata | null = null;
    let seenKeyframe = false;
    let renderedAny = false;
    onFrameRendered?.(false);

    const ensureDecoder = (): VideoDecoder | null => {
      if (decoder !== null) return decoder;
      decoder = new VideoDecoder({
        output: (frame) => {
          try {
            const target = canvasRef.current;
            if (target !== null && target.width > 0 && target.height > 0) {
              const ctx = target.getContext('2d');
              if (ctx !== null) {
                ctx.drawImage(frame, 0, 0, target.width, target.height);
                if (!renderedAny && !controller.signal.aborted) {
                  renderedAny = true;
                  onFrameRendered?.(true);
                }
              }
            }
          } finally {
            frame.close();
          }
        },
        error: (decodeError) => {
          if (!controller.signal.aborted) onError(`Video decoder error: ${decodeError.message}`);
        },
      });
      decoder.configure({ codec: 'avc1.42E01E', optimizeForLatency: true });
      return decoder;
    };

    const run = async (): Promise<void> => {
      while (!controller.signal.aborted) {
        try {
          const response = await openStream(`${API_BASE}/stream?serial=${encodeURIComponent(streamSerial)}`, {
            signal: controller.signal,
          });
          if (!response.body) throw new Error('The mirror stream returned no body.');
          onError(null);
          seenKeyframe = false;
          const parser = new AndroidStreamFrameParser();
          const reader = response.body.getReader();
          for (;;) {
            const { value, done } = await reader.read();
            if (done || controller.signal.aborted) break;
            const frames = parser.push(value);
            for (const frame of frames) {
              if (frame.kind === ANDROID_STREAM_KIND.metadata) {
                const parsed = JSON.parse(new TextDecoder().decode(frame.payload)) as {
                  serial?: string;
                  deviceName?: string;
                  model?: string;
                  androidVersion?: string;
                  width?: number;
                  height?: number;
                };
                if (
                  typeof parsed.width === 'number' &&
                  typeof parsed.height === 'number' &&
                  parsed.width > 0 &&
                  parsed.height > 0
                ) {
                  currentMetadata = {
                    serial: parsed.serial ?? streamSerial,
                    deviceName: parsed.deviceName ?? '',
                    model: parsed.model ?? '',
                    androidVersion: parsed.androidVersion ?? '',
                    width: parsed.width,
                    height: parsed.height,
                  };
                  onMetadata(currentMetadata);
                  const target = canvasRef.current;
                  if (target !== null) {
                    target.width = currentMetadata.width;
                    target.height = currentMetadata.height;
                  }
                }
                continue;
              }
              if (frame.kind === ANDROID_STREAM_KIND.codecConfig) {
                configData = frame.payload;
                continue;
              }
              if (frame.kind === ANDROID_STREAM_KIND.video || frame.kind === ANDROID_STREAM_KIND.keyframe) {
                // WebCodecs rejects delta chunks before the first keyframe on a mid-stream join.
                if (!seenKeyframe) {
                  if (frame.kind !== ANDROID_STREAM_KIND.keyframe) continue;
                  seenKeyframe = true;
                }
                const target = ensureDecoder();
                if (target === null) continue;
                if (target.state === 'closed') break;
                if (frame.kind === ANDROID_STREAM_KIND.video && target.decodeQueueSize > 12) continue;
                if (frame.kind === ANDROID_STREAM_KIND.keyframe && currentMetadata !== null) {
                  const canvasNow = canvasRef.current;
                  if (canvasNow !== null) {
                    if (canvasNow.width !== currentMetadata.width) canvasNow.width = currentMetadata.width;
                    if (canvasNow.height !== currentMetadata.height)
                      canvasNow.height = currentMetadata.height;
                  }
                }
                const payload =
                  frame.kind === ANDROID_STREAM_KIND.keyframe && !hasH264Sps(frame.payload)
                    ? concatBytes(configData, frame.payload)
                    : frame.payload;
                target.decode(
                  new EncodedVideoChunk({
                    type: frame.kind === ANDROID_STREAM_KIND.keyframe ? 'key' : 'delta',
                    timestamp: frame.ptsMicroseconds,
                    data: payload,
                  }),
                );
              }
            }
          }
          if (!controller.signal.aborted) await sleep(ANDROID_CLIENT_TIMING.streamIdleDelayMs);
        } catch (streamFailure) {
          if (controller.signal.aborted) break;
          onError(errorMessage(streamFailure));
          await sleep(ANDROID_CLIENT_TIMING.streamErrorDelayMs);
        }
      }
    };
    void run();
    return () => {
      controller.abort();
      if (decoder !== null && decoder.state !== 'closed') {
        try {
          decoder.close();
        } catch {
          // Decoder may already be closed after an error.
        }
      }
    };
  }, [active, openStream, streamSerial, canvasRef, onMetadata, onFrameRendered, onError]);
}
