import { type Duplex, Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** A host-readable stream/listener interchange port supplied by a parser library. */
export type StreamPipelineStage = Duplex;

/** Apply one synchronous object transformation without exposing a host stream to the caller. */
export function mapObjectStream<T>(map: (value: T) => T): StreamPipelineStage {
  return new Transform({
    objectMode: true,
    transform(value, _encoding, callback) {
      try {
        callback(undefined, map(value as T));
      } catch (error) {
        callback(error as Error);
      }
    },
  });
}

/** Pipe bounded byte chunks through caller-supplied transforms and consume each typed object. */
export async function consumeObjectStream<T>(
  source: AsyncIterable<Uint8Array>,
  stages: readonly StreamPipelineStage[],
  onValue: (value: T) => void,
): Promise<void> {
  await pipeline([
    Readable.from(source),
    ...stages,
    new Writable({
      objectMode: true,
      write(value, _encoding, callback) {
        try {
          onValue(value as T);
          callback();
        } catch (error) {
          callback(error as Error);
        }
      },
    }),
  ]);
}
