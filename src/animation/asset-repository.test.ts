import { describe, expect, it } from 'vitest';
import type { StreamTargetChunk } from 'mediabunny';
import {
  AdaptiveAnimationVideoStorage,
  AnimationAssetRepository,
  AnimationAssetStateError,
  AnimationAssetVideoUnavailableError,
  InMemoryAnimationAssetPersistence,
  supportsOriginPrivateFileSystem,
  type AnimationAssetState,
} from './asset-repository';

function createFixture() {
  const persistence = new InMemoryAnimationAssetPersistence();
  const videoStorage = new AdaptiveAnimationVideoStorage({
    persistence,
    getOpfsRoot: null,
  });
  let now = 1_000;
  const repository = new AnimationAssetRepository({
    persistence,
    videoStorage,
    now: () => now++,
    createId: () => 'generated-id',
  });
  return { persistence, videoStorage, repository };
}

async function writeChunks(
  writable: WritableStream<StreamTargetChunk>,
  chunks: readonly StreamTargetChunk[],
): Promise<void> {
  const writer = writable.getWriter();
  for (const chunk of chunks) {
    await writer.write(chunk);
  }
  await writer.close();
}

describe('animation asset repository', () => {
  it('persists draft, checkpoint, completed video, export, listing, and deletion', async () => {
    const { repository } = createFixture();
    const draft = await repository.createDraft({
      id: 'flight-one',
      title: 'Deep Flight: One',
      width: 1920,
      height: 1080,
      totalFrames: 3,
      metadata: { targetDepth: -160, tags: ['demo', 'deep'] },
    });

    expect(draft).toMatchObject({
      id: 'flight-one',
      state: 'draft',
      fileName: 'Deep Flight- One.webm',
      frameRate: 30,
    });

    const sink = await repository.beginVideo(draft.id);
    expect(sink.storageKind).toBe('indexeddb-blob');
    await writeChunks(sink.writable, [
      { type: 'write', position: 2, data: Uint8Array.from([3, 4]) },
      { type: 'write', position: 0, data: Uint8Array.from([1, 2]) },
      { type: 'write', position: 4, data: Uint8Array.from([5]) },
    ]);
    const checkpoint = await repository.checkpoint(draft.id, {
      completedFrames: 2,
      underConvergedFrames: [{
        frameIndex: 1,
        achievedSamples: 20,
        targetSamples: 64,
        reason: 'time-budget',
        variance: 0.03,
      }],
    });
    expect(checkpoint.state).toBe('rendering');
    expect(checkpoint.checkpoint.underConvergedFrames).toHaveLength(1);
    const finalCheckpoint = await repository.checkpoint(draft.id, {
      completedFrames: 3,
      underConvergedFrames: checkpoint.checkpoint.underConvergedFrames,
    });

    const completed = await repository.complete(draft.id, {
      sink,
      codec: 'vp9',
      underConvergedFrames: finalCheckpoint.checkpoint.underConvergedFrames,
    });
    expect(completed).toMatchObject({
      state: 'complete',
      checkpoint: { completedFrames: 3 },
      video: {
        byteLength: 5,
        codec: 'vp9',
        durationSeconds: 0.1,
        reference: { kind: 'indexeddb-blob', key: 'flight-one' },
      },
    });

    const opened = await repository.open(draft.id);
    expect(opened?.video).toBeInstanceOf(Blob);
    if (opened?.video === null || opened === null) {
      throw new Error('Expected a completed video body.');
    }
    expect([...new Uint8Array(await opened.video.arrayBuffer())]).toEqual([1, 2, 3, 4, 5]);
    const exported = await repository.export(draft.id);
    expect(exported.fileName).toBe('Deep Flight- One.webm');
    expect(exported.blob.type).toBe('video/webm');
    expect((await repository.list()).map(({ id }) => id)).toEqual(['flight-one']);

    await repository.delete(draft.id);
    expect(await repository.open(draft.id)).toBeNull();
  });

  it('recovers an unfinished render while retaining its quality checkpoint', async () => {
    const { persistence, videoStorage, repository } = createFixture();
    await repository.createDraft({
      id: 'interrupted-flight',
      title: 'Interrupted flight',
      width: 640,
      height: 360,
      totalFrames: 10,
    });
    const sink = await repository.beginVideo('interrupted-flight');
    await writeChunks(sink.writable, [
      { type: 'write', position: 0, data: Uint8Array.from([1, 2, 3]) },
    ]);
    await repository.checkpoint('interrupted-flight', {
      completedFrames: 4,
      underConvergedFrames: [{
        frameIndex: 3,
        achievedSamples: 8,
        targetSamples: 32,
        reason: 'precision-limit',
      }],
    });

    const restartedRepository = new AnimationAssetRepository({
      persistence,
      videoStorage,
      now: () => 9_000,
    });
    const recovered = await restartedRepository.recoverInterrupted();
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({
      id: 'interrupted-flight',
      state: 'interrupted',
      checkpoint: {
        completedFrames: 4,
        underConvergedFrames: [{ frameIndex: 3 }],
      },
      interruption: {
        reason: 'The previous rendering session ended before finalization.',
      },
    });
    await expect(restartedRepository.export('interrupted-flight')).rejects.toBeInstanceOf(
      AnimationAssetVideoUnavailableError,
    );

    const retrySink = await restartedRepository.beginVideo('interrupted-flight');
    expect((await restartedRepository.open('interrupted-flight'))?.manifest.checkpoint).toMatchObject({
      completedFrames: 0,
      underConvergedFrames: [],
    });
    await retrySink.discard();
  });

  it('serializes checkpoints and rejects backwards progress or duplicate ids', async () => {
    const { repository } = createFixture();
    await repository.createDraft({
      id: 'ordered',
      title: 'Ordered',
      width: 320,
      height: 180,
      totalFrames: 8,
    });
    await repository.beginVideo('ordered');
    await repository.checkpoint('ordered', { completedFrames: 5 });

    await expect(repository.checkpoint('ordered', { completedFrames: 4 })).rejects.toBeInstanceOf(
      AnimationAssetStateError,
    );
    await expect(repository.createDraft({
      id: 'ordered',
      title: 'Duplicate',
      width: 320,
      height: 180,
      totalFrames: 1,
    })).rejects.toBeInstanceOf(AnimationAssetStateError);

    const states = new Set<AnimationAssetState>(['rendering']);
    expect(await repository.list(states)).toHaveLength(1);
    expect(await repository.list(new Set<AnimationAssetState>(['complete']))).toHaveLength(0);
  });
});

describe('animation storage feature detection', () => {
  it('requires the standard StorageManager getDirectory function', () => {
    expect(supportsOriginPrivateFileSystem(undefined)).toBe(false);
    expect(supportsOriginPrivateFileSystem({} as StorageManager)).toBe(false);
    expect(supportsOriginPrivateFileSystem({
      getDirectory: async () => ({} as FileSystemDirectoryHandle),
    } as StorageManager)).toBe(true);
  });

  it('uses a seekable OPFS body when a directory handle can be opened', async () => {
    const persistence = new InMemoryAnimationAssetPersistence();
    let bytes = new Uint8Array(0);
    let exists = true;
    const fileHandle = {
      async createWritable() {
        return new WritableStream<FileSystemWriteChunkType>({
          write(chunk): void {
            const positioned = chunk as {
              readonly type?: unknown;
              readonly data?: unknown;
              readonly position?: unknown;
            };
            if (
              typeof chunk !== 'object'
              || chunk === null
              || positioned.type !== 'write'
              || !(positioned.data instanceof Uint8Array)
              || typeof positioned.position !== 'number'
            ) {
              throw new TypeError('Expected a positioned write.');
            }
            const data = new Uint8Array(
              positioned.data.buffer,
              positioned.data.byteOffset,
              positioned.data.byteLength,
            );
            const end = positioned.position + data.byteLength;
            if (end > bytes.byteLength) {
              const expanded = new Uint8Array(end);
              expanded.set(bytes);
              bytes = expanded;
            }
            bytes.set(data, positioned.position);
          },
        }) as FileSystemWritableFileStream;
      },
      async getFile() {
        if (!exists) {
          throw new DOMException('Missing', 'NotFoundError');
        }
        return new Blob([bytes]) as File;
      },
    } as FileSystemFileHandle;
    const directory = {
      async getFileHandle() {
        if (!exists) {
          throw new DOMException('Missing', 'NotFoundError');
        }
        return fileHandle;
      },
      async removeEntry() {
        if (!exists) {
          throw new DOMException('Missing', 'NotFoundError');
        }
        exists = false;
      },
    } as unknown as FileSystemDirectoryHandle;
    const root = {
      async getDirectoryHandle() {
        return directory;
      },
    } as unknown as FileSystemDirectoryHandle;
    const storage = new AdaptiveAnimationVideoStorage({
      persistence,
      getOpfsRoot: async () => root,
    });

    const sink = await storage.createSink('opfs-flight');
    expect(sink.storageKind).toBe('opfs');
    await writeChunks(sink.writable, [
      { type: 'write', position: 2, data: Uint8Array.from([3]) },
      { type: 'write', position: 0, data: Uint8Array.from([1, 2]) },
    ]);
    const committed = await sink.commit();
    const opened = await storage.open(committed.reference);
    if (opened === null) {
      throw new Error('Expected an OPFS video body.');
    }
    expect([...new Uint8Array(await opened.arrayBuffer())]).toEqual([1, 2, 3]);
    await storage.delete(committed.reference);
    expect(await storage.open(committed.reference)).toBeNull();
  });
});
