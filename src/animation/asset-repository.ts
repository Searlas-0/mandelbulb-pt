import type { StreamTargetChunk } from 'mediabunny';

export const ANIMATION_ASSET_MANIFEST_VERSION = 1 as const;
export const ANIMATION_ASSET_FRAME_RATE = 30 as const;
export const ANIMATION_ASSET_MIME_TYPE = 'video/webm' as const;

export type AnimationAssetState = 'draft' | 'rendering' | 'interrupted' | 'complete';
export type AnimationVideoStorageKind = 'opfs' | 'indexeddb-blob';

export type AnimationAssetJsonValue =
  | boolean
  | number
  | string
  | null
  | readonly AnimationAssetJsonValue[]
  | { readonly [key: string]: AnimationAssetJsonValue };

export type UnderConvergedFrameReason =
  | 'time-budget'
  | 'precision-limit'
  | 'provider-unavailable'
  | 'cancelled'
  | 'other';

/** Quality evidence retained when a frame had to be accepted before its target converged. */
export interface UnderConvergedFrameMetadata {
  readonly frameIndex: number;
  readonly achievedSamples: number;
  readonly targetSamples: number;
  readonly reason: UnderConvergedFrameReason;
  readonly variance?: number;
  readonly note?: string;
}

export interface AnimationAssetCheckpoint {
  readonly completedFrames: number;
  readonly underConvergedFrames: readonly UnderConvergedFrameMetadata[];
  readonly checkpointedAtMilliseconds: number | null;
}

export type AnimationVideoReference =
  | {
      readonly kind: 'opfs';
      readonly fileName: string;
    }
  | {
      readonly kind: 'indexeddb-blob';
      readonly key: string;
    };

export interface AnimationAssetVideo {
  readonly reference: AnimationVideoReference;
  readonly mimeType: typeof ANIMATION_ASSET_MIME_TYPE;
  readonly byteLength: number;
  readonly codec: 'vp9' | 'vp8';
  readonly durationSeconds: number;
}

export interface AnimationAssetInterruption {
  readonly interruptedAtMilliseconds: number;
  readonly reason: string;
}

/** Persisted record. All fields are structured-clone-safe. */
export interface AnimationAssetManifest {
  readonly version: typeof ANIMATION_ASSET_MANIFEST_VERSION;
  readonly id: string;
  readonly title: string;
  readonly fileName: string;
  readonly state: AnimationAssetState;
  readonly createdAtMilliseconds: number;
  readonly updatedAtMilliseconds: number;
  readonly width: number;
  readonly height: number;
  readonly frameRate: typeof ANIMATION_ASSET_FRAME_RATE;
  readonly totalFrames: number;
  readonly checkpoint: AnimationAssetCheckpoint;
  readonly metadata: { readonly [key: string]: AnimationAssetJsonValue };
  readonly video: AnimationAssetVideo | null;
  readonly interruption: AnimationAssetInterruption | null;
}

export interface CreateAnimationAssetDraft {
  readonly id?: string;
  readonly title: string;
  readonly fileName?: string;
  readonly width: number;
  readonly height: number;
  readonly totalFrames: number;
  readonly metadata?: { readonly [key: string]: AnimationAssetJsonValue };
}

/** A complete checkpoint snapshot, rather than an incremental patch. */
export interface AnimationCheckpointInput {
  readonly completedFrames: number;
  readonly underConvergedFrames?: readonly UnderConvergedFrameMetadata[];
}

export interface CompleteAnimationAssetInput {
  readonly sink: AnimationVideoSink;
  readonly codec: 'vp9' | 'vp8';
  /** Optional atomic final checkpoint, typically `encoder.checkpoint`. */
  readonly checkpoint?: AnimationCheckpointInput;
  readonly underConvergedFrames?: readonly UnderConvergedFrameMetadata[];
}

export interface OpenedAnimationAsset {
  readonly manifest: AnimationAssetManifest;
  /** Null for drafts, interrupted work, or a missing external OPFS body. */
  readonly video: Blob | null;
}

export interface ExportedAnimationAsset {
  readonly fileName: string;
  readonly blob: Blob;
  readonly manifest: AnimationAssetManifest;
}

/** Manifest persistence plus the Blob body used when OPFS is unavailable. */
export interface AnimationAssetPersistence {
  getManifest(id: string): Promise<AnimationAssetManifest | null>;
  putManifest(manifest: AnimationAssetManifest): Promise<void>;
  listManifests(): Promise<readonly AnimationAssetManifest[]>;
  deleteManifest(id: string): Promise<void>;
  getVideoBlob(key: string): Promise<Blob | null>;
  putVideoBlob(key: string, blob: Blob): Promise<void>;
  deleteVideoBlob(key: string): Promise<void>;
}

export interface CommittedAnimationVideo {
  readonly reference: AnimationVideoReference;
  readonly byteLength: number;
  readonly mimeType: typeof ANIMATION_ASSET_MIME_TYPE;
}

/** Seekable byte sink accepted directly by Mediabunny's StreamTarget. */
export interface AnimationVideoSink {
  readonly assetId: string;
  readonly storageKind: AnimationVideoStorageKind;
  readonly writable: WritableStream<StreamTargetChunk>;
  /** Called after the muxer has finalized and closed `writable`. */
  commit(): Promise<CommittedAnimationVideo>;
  /** Discards partial or uncommitted bytes. Safe to call more than once. */
  discard(reason?: unknown): Promise<void>;
}

export interface AnimationVideoStorage {
  createSink(assetId: string): Promise<AnimationVideoSink>;
  open(reference: AnimationVideoReference): Promise<Blob | null>;
  delete(reference: AnimationVideoReference): Promise<void>;
  /** Removes a deterministic partial body when no committed reference exists. */
  discardPartial(assetId: string): Promise<void>;
}

export class AnimationAssetNotFoundError extends Error {
  public constructor(id: string) {
    super(`Animation asset ${id} was not found.`);
    this.name = 'AnimationAssetNotFoundError';
  }
}

export class AnimationAssetStateError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AnimationAssetStateError';
  }
}

export class AnimationAssetVideoUnavailableError extends Error {
  public constructor(id: string) {
    super(`The video body for animation asset ${id} is unavailable.`);
    this.name = 'AnimationAssetVideoUnavailableError';
  }
}

export class AnimationStorageUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AnimationStorageUnavailableError';
  }
}

/** Deterministic, structured-cloning test backend. */
export class InMemoryAnimationAssetPersistence implements AnimationAssetPersistence {
  private readonly manifests = new Map<string, AnimationAssetManifest>();
  private readonly blobs = new Map<string, Blob>();

  public async getManifest(id: string): Promise<AnimationAssetManifest | null> {
    const manifest = this.manifests.get(id);
    return manifest === undefined ? null : cloneManifest(manifest);
  }

  public async putManifest(manifest: AnimationAssetManifest): Promise<void> {
    this.manifests.set(manifest.id, cloneManifest(manifest));
  }

  public async listManifests(): Promise<readonly AnimationAssetManifest[]> {
    return [...this.manifests.values()].map(cloneManifest);
  }

  public async deleteManifest(id: string): Promise<void> {
    this.manifests.delete(id);
  }

  public async getVideoBlob(key: string): Promise<Blob | null> {
    return this.blobs.get(key) ?? null;
  }

  public async putVideoBlob(key: string, blob: Blob): Promise<void> {
    this.blobs.set(key, blob);
  }

  public async deleteVideoBlob(key: string): Promise<void> {
    this.blobs.delete(key);
  }
}

export interface IndexedDbAnimationAssetPersistenceOptions {
  readonly databaseName?: string;
  readonly indexedDb?: IDBFactory;
}

const DEFAULT_DATABASE_NAME = 'mandelbulb-animation-assets';
const DATABASE_VERSION = 1;
const MANIFEST_STORE = 'manifests';
const VIDEO_BLOB_STORE = 'video-blobs';

/** Browser persistence. Blobs live here only when OPFS cannot be opened. */
export class IndexedDbAnimationAssetPersistence implements AnimationAssetPersistence {
  private readonly factory: IDBFactory | null;
  private readonly databaseName: string;
  private databasePromise: Promise<IDBDatabase> | null = null;

  public constructor(options: IndexedDbAnimationAssetPersistenceOptions = {}) {
    this.factory = options.indexedDb ?? getGlobalIndexedDb();
    this.databaseName = options.databaseName ?? DEFAULT_DATABASE_NAME;
  }

  public async getManifest(id: string): Promise<AnimationAssetManifest | null> {
    const value = await this.request<AnimationAssetManifest | undefined>(
      MANIFEST_STORE,
      'readonly',
      (store) => store.get(id),
    );
    return value === undefined ? null : cloneManifest(value);
  }

  public async putManifest(manifest: AnimationAssetManifest): Promise<void> {
    await this.request<IDBValidKey>(
      MANIFEST_STORE,
      'readwrite',
      (store) => store.put(cloneManifest(manifest)),
    );
  }

  public async listManifests(): Promise<readonly AnimationAssetManifest[]> {
    const values = await this.request<AnimationAssetManifest[]>(
      MANIFEST_STORE,
      'readonly',
      (store) => store.getAll(),
    );
    return values.map(cloneManifest);
  }

  public async deleteManifest(id: string): Promise<void> {
    await this.request<undefined>(MANIFEST_STORE, 'readwrite', (store) => store.delete(id));
  }

  public async getVideoBlob(key: string): Promise<Blob | null> {
    const value = await this.request<Blob | undefined>(
      VIDEO_BLOB_STORE,
      'readonly',
      (store) => store.get(key),
    );
    return value ?? null;
  }

  public async putVideoBlob(key: string, blob: Blob): Promise<void> {
    await this.request<IDBValidKey>(
      VIDEO_BLOB_STORE,
      'readwrite',
      (store) => store.put(blob, key),
    );
  }

  public async deleteVideoBlob(key: string): Promise<void> {
    await this.request<undefined>(VIDEO_BLOB_STORE, 'readwrite', (store) => store.delete(key));
  }

  public close(): void {
    void this.databasePromise?.then((database) => database.close());
    this.databasePromise = null;
  }

  private async openDatabase(): Promise<IDBDatabase> {
    if (this.factory === null) {
      throw new AnimationStorageUnavailableError('IndexedDB is not available in this environment.');
    }
    this.databasePromise ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory?.open(this.databaseName, DATABASE_VERSION);
      if (request === undefined) {
        reject(new AnimationStorageUnavailableError('IndexedDB is not available.'));
        return;
      }
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(MANIFEST_STORE)) {
          database.createObjectStore(MANIFEST_STORE, { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains(VIDEO_BLOB_STORE)) {
          database.createObjectStore(VIDEO_BLOB_STORE);
        }
      };
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed.'));
      request.onblocked = () => reject(new Error('IndexedDB upgrade was blocked by another page.'));
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
    });
    return this.databasePromise;
  }

  private async request<TResult>(
    storeName: string,
    mode: IDBTransactionMode,
    createRequest: (store: IDBObjectStore) => IDBRequest<TResult>,
  ): Promise<TResult> {
    const database = await this.openDatabase();
    const transaction = database.transaction(storeName, mode);
    const completion = transactionCompletion(transaction);
    try {
      const value = await requestResult(createRequest(transaction.objectStore(storeName)));
      await completion;
      return value;
    } catch (error) {
      await completion.catch(() => undefined);
      throw error;
    }
  }
}

interface StorageManagerWithDirectory extends StorageManager {
  getDirectory(): Promise<FileSystemDirectoryHandle>;
}

export function supportsOriginPrivateFileSystem(
  storage: StorageManager | undefined = getGlobalStorageManager(),
): storage is StorageManagerWithDirectory {
  return typeof (storage as Partial<StorageManagerWithDirectory> | undefined)?.getDirectory === 'function';
}

export interface AdaptiveAnimationVideoStorageOptions {
  readonly persistence: AnimationAssetPersistence;
  readonly preferOpfs?: boolean;
  readonly opfsDirectoryName?: string;
  /** Injectable root accessor. Null explicitly disables OPFS. */
  readonly getOpfsRoot?: (() => Promise<FileSystemDirectoryHandle>) | null;
}

const DEFAULT_OPFS_DIRECTORY = 'mandelbulb-animation-videos';
const BLOB_PAGE_SIZE = 1024 * 1024;

/** Chooses OPFS when available and falls back to an IndexedDB-backed Blob sink. */
export class AdaptiveAnimationVideoStorage implements AnimationVideoStorage {
  private readonly persistence: AnimationAssetPersistence;
  private readonly preferOpfs: boolean;
  private readonly directoryName: string;
  private readonly getRoot: (() => Promise<FileSystemDirectoryHandle>) | null;

  public constructor(options: AdaptiveAnimationVideoStorageOptions) {
    this.persistence = options.persistence;
    this.preferOpfs = options.preferOpfs ?? true;
    this.directoryName = options.opfsDirectoryName ?? DEFAULT_OPFS_DIRECTORY;
    this.getRoot = options.getOpfsRoot === undefined
      ? defaultOpfsRootAccessor()
      : options.getOpfsRoot;
  }

  public async createSink(assetId: string): Promise<AnimationVideoSink> {
    validateAssetId(assetId);
    if (this.preferOpfs && this.getRoot !== null) {
      try {
        return await this.createOpfsSink(assetId);
      } catch {
        // Unsupported APIs, privacy modes, and quota failures all use the persistent Blob fallback.
      }
    }
    return createBlobVideoSink(assetId, this.persistence);
  }

  public async open(reference: AnimationVideoReference): Promise<Blob | null> {
    if (reference.kind === 'indexeddb-blob') {
      return this.persistence.getVideoBlob(reference.key);
    }
    if (this.getRoot === null) {
      return null;
    }
    try {
      const directory = await this.getVideoDirectory(false);
      const handle = await directory.getFileHandle(reference.fileName);
      const file = await handle.getFile();
      return file.type === ANIMATION_ASSET_MIME_TYPE
        ? file
        : file.slice(0, file.size, ANIMATION_ASSET_MIME_TYPE);
    } catch {
      return null;
    }
  }

  public async delete(reference: AnimationVideoReference): Promise<void> {
    if (reference.kind === 'indexeddb-blob') {
      await this.persistence.deleteVideoBlob(reference.key);
      return;
    }
    if (this.getRoot === null) {
      return;
    }
    await this.removeOpfsFile(reference.fileName);
  }

  public async discardPartial(assetId: string): Promise<void> {
    validateAssetId(assetId);
    await this.persistence.deleteVideoBlob(assetId);
    if (this.getRoot !== null) {
      await this.removeOpfsFile(opfsFileName(assetId));
    }
  }

  private async createOpfsSink(assetId: string): Promise<AnimationVideoSink> {
    const directory = await this.getVideoDirectory(true);
    const fileName = opfsFileName(assetId);
    const handle = await directory.getFileHandle(fileName, { create: true });
    const fileWritable = await handle.createWritable({ keepExistingData: false });
    let closed = false;
    let discarded = false;
    const writer = fileWritable.getWriter();
    const writable = new WritableStream<StreamTargetChunk>({
      async write(chunk): Promise<void> {
        await writer.ready;
        await writer.write(chunk);
      },
      async close(): Promise<void> {
        await writer.close();
        closed = true;
      },
      async abort(reason): Promise<void> {
        await writer.abort(reason);
        discarded = true;
      },
    }, { highWaterMark: 1 });

    return {
      assetId,
      storageKind: 'opfs',
      writable,
      async commit(): Promise<CommittedAnimationVideo> {
        if (discarded) {
          throw new AnimationAssetStateError('A discarded OPFS video sink cannot be committed.');
        }
        if (!closed) {
          throw new AnimationAssetStateError('Finalize the encoder before committing its OPFS sink.');
        }
        const file = await handle.getFile();
        return {
          reference: { kind: 'opfs', fileName },
          byteLength: file.size,
          mimeType: ANIMATION_ASSET_MIME_TYPE,
        };
      },
      async discard(reason?: unknown): Promise<void> {
        if (!closed && !discarded && !writable.locked) {
          await writable.abort(reason).catch(() => undefined);
        }
        discarded = true;
        await directory.removeEntry(fileName).catch(ignoreMissingEntry);
      },
    };
  }

  private async getVideoDirectory(create: boolean): Promise<FileSystemDirectoryHandle> {
    if (this.getRoot === null) {
      throw new AnimationStorageUnavailableError('OPFS is not available.');
    }
    const root = await this.getRoot();
    return root.getDirectoryHandle(this.directoryName, { create });
  }

  private async removeOpfsFile(fileName: string): Promise<void> {
    try {
      const directory = await this.getVideoDirectory(false);
      await directory.removeEntry(fileName);
    } catch (error) {
      ignoreMissingEntry(error);
    }
  }
}

export interface AnimationAssetRepositoryOptions {
  readonly persistence?: AnimationAssetPersistence;
  readonly videoStorage?: AnimationVideoStorage;
  readonly now?: () => number;
  readonly createId?: () => string;
}

/** Coordinates manifests and external video bodies without coupling them to the renderer or UI. */
export class AnimationAssetRepository {
  public readonly persistence: AnimationAssetPersistence;
  public readonly videoStorage: AnimationVideoStorage;
  private readonly now: () => number;
  private readonly createId: () => string;
  private readonly mutations = new Map<string, Promise<void>>();

  public constructor(options: AnimationAssetRepositoryOptions = {}) {
    this.persistence = options.persistence ?? new IndexedDbAnimationAssetPersistence();
    this.videoStorage = options.videoStorage ?? new AdaptiveAnimationVideoStorage({
      persistence: this.persistence,
    });
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? createAnimationAssetId;
  }

  public async createDraft(input: CreateAnimationAssetDraft): Promise<AnimationAssetManifest> {
    const id = input.id ?? this.createId();
    validateAssetId(id);
    validateDimensions(input.width, input.height);
    validatePositiveInteger(input.totalFrames, 'totalFrames');
    const title = input.title.trim();
    if (title.length === 0) {
      throw new TypeError('Animation title cannot be empty.');
    }
    const createdAt = finiteTimestamp(this.now());
    const fileName = normalizeWebMFileName(input.fileName ?? `${title}.webm`);
    const manifest: AnimationAssetManifest = {
      version: ANIMATION_ASSET_MANIFEST_VERSION,
      id,
      title,
      fileName,
      state: 'draft',
      createdAtMilliseconds: createdAt,
      updatedAtMilliseconds: createdAt,
      width: input.width,
      height: input.height,
      frameRate: ANIMATION_ASSET_FRAME_RATE,
      totalFrames: input.totalFrames,
      checkpoint: emptyCheckpoint(),
      metadata: cloneJsonObject(input.metadata ?? {}),
      video: null,
      interruption: null,
    };

    return this.serialize(id, async () => {
      if (await this.persistence.getManifest(id) !== null) {
        throw new AnimationAssetStateError(`Animation asset ${id} already exists.`);
      }
      await this.persistence.putManifest(manifest);
      return cloneManifest(manifest);
    });
  }

  /** Starts a fresh muxing attempt. Interrupted checkpoint data remains in history until this call. */
  public async beginVideo(id: string): Promise<AnimationVideoSink> {
    return this.serialize(id, async () => {
      const current = await this.requireManifest(id);
      if (current.state === 'complete') {
        throw new AnimationAssetStateError('A complete animation cannot begin another video write.');
      }
      if (current.state === 'rendering') {
        throw new AnimationAssetStateError(
          'This animation already has an active write; interrupt or recover it before retrying.',
        );
      }
      await this.videoStorage.discardPartial(id);
      const sink = await this.videoStorage.createSink(id);
      const now = finiteTimestamp(this.now());
      await this.persistence.putManifest({
        ...current,
        state: 'rendering',
        updatedAtMilliseconds: now,
        checkpoint: emptyCheckpoint(),
        video: null,
        interruption: null,
      });
      return sink;
    });
  }

  public async checkpoint(
    id: string,
    input: AnimationCheckpointInput,
  ): Promise<AnimationAssetManifest> {
    return this.serialize(id, async () => {
      const current = await this.requireManifest(id);
      if (current.state !== 'rendering') {
        throw new AnimationAssetStateError('Only a rendering animation can be checkpointed.');
      }
      if (input.completedFrames < current.checkpoint.completedFrames) {
        throw new AnimationAssetStateError('Animation checkpoints cannot move backwards.');
      }
      const checkpoint = normalizeCheckpoint(input, current.totalFrames, finiteTimestamp(this.now()));
      const next: AnimationAssetManifest = {
        ...current,
        state: 'rendering',
        updatedAtMilliseconds: checkpoint.checkpointedAtMilliseconds ?? current.updatedAtMilliseconds,
        checkpoint,
        interruption: null,
      };
      await this.persistence.putManifest(next);
      return cloneManifest(next);
    });
  }

  public async interrupt(
    id: string,
    reason = 'Rendering was interrupted.',
    sink?: AnimationVideoSink,
  ): Promise<AnimationAssetManifest> {
    return this.serialize(id, async () => {
      const current = await this.requireManifest(id);
      if (current.state !== 'rendering') {
        throw new AnimationAssetStateError('Only a rendering animation can be interrupted.');
      }
      await sink?.discard(reason);
      await this.videoStorage.discardPartial(id);
      const now = finiteTimestamp(this.now());
      const next: AnimationAssetManifest = {
        ...current,
        state: 'interrupted',
        updatedAtMilliseconds: now,
        video: null,
        interruption: {
          interruptedAtMilliseconds: now,
          reason: normalizedReason(reason),
        },
      };
      await this.persistence.putManifest(next);
      return cloneManifest(next);
    });
  }

  public async complete(
    id: string,
    input: CompleteAnimationAssetInput,
  ): Promise<AnimationAssetManifest> {
    return this.serialize(id, async () => {
      const current = await this.requireManifest(id);
      if (current.state !== 'rendering') {
        throw new AnimationAssetStateError('Only a rendering animation can be completed.');
      }
      if (input.sink.assetId !== id) {
        throw new AnimationAssetStateError('The completed video sink belongs to another animation.');
      }
      const suppliedCheckpoint = input.checkpoint === undefined
        ? current.checkpoint
        : normalizeCheckpoint(input.checkpoint, current.totalFrames, finiteTimestamp(this.now()));
      if (suppliedCheckpoint.completedFrames !== current.totalFrames) {
        throw new AnimationAssetStateError(
          'Every declared frame must be checkpointed before an animation can be completed.',
        );
      }
      const underConvergedFrames = normalizeUnderConvergedFrames(
        input.underConvergedFrames ?? suppliedCheckpoint.underConvergedFrames,
        current.totalFrames,
      );
      const committed = await input.sink.commit();
      const now = finiteTimestamp(this.now());
      const next: AnimationAssetManifest = {
        ...current,
        state: 'complete',
        updatedAtMilliseconds: now,
        checkpoint: {
          completedFrames: current.totalFrames,
          underConvergedFrames,
          checkpointedAtMilliseconds: now,
        },
        video: {
          ...committed,
          codec: input.codec,
          durationSeconds: current.totalFrames / ANIMATION_ASSET_FRAME_RATE,
        },
        interruption: null,
      };
      await this.persistence.putManifest(next);
      return cloneManifest(next);
    });
  }

  public async list(states?: ReadonlySet<AnimationAssetState>): Promise<readonly AnimationAssetManifest[]> {
    const manifests = await this.persistence.listManifests();
    return manifests
      .filter((manifest) => states === undefined || states.has(manifest.state))
      .sort((left, right) =>
        right.updatedAtMilliseconds - left.updatedAtMilliseconds || left.id.localeCompare(right.id),
      )
      .map(cloneManifest);
  }

  public async open(id: string): Promise<OpenedAnimationAsset | null> {
    const manifest = await this.persistence.getManifest(id);
    if (manifest === null) {
      return null;
    }
    const video = manifest.video === null
      ? null
      : await this.videoStorage.open(manifest.video.reference);
    return { manifest: cloneManifest(manifest), video };
  }

  public async delete(id: string): Promise<void> {
    await this.serialize(id, async () => {
      const manifest = await this.persistence.getManifest(id);
      if (manifest?.video !== null && manifest?.video !== undefined) {
        await this.videoStorage.delete(manifest.video.reference);
      } else {
        await this.videoStorage.discardPartial(id);
      }
      await this.persistence.deleteManifest(id);
    });
  }

  public async export(id: string): Promise<ExportedAnimationAsset> {
    const opened = await this.open(id);
    if (opened === null) {
      throw new AnimationAssetNotFoundError(id);
    }
    if (opened.manifest.state !== 'complete' || opened.video === null) {
      throw new AnimationAssetVideoUnavailableError(id);
    }
    return {
      fileName: opened.manifest.fileName,
      blob: opened.video,
      manifest: opened.manifest,
    };
  }

  /** Converts work left in `rendering` by a previous page lifetime into an explicit recoverable state. */
  public async recoverInterrupted(): Promise<readonly AnimationAssetManifest[]> {
    const candidates = (await this.persistence.listManifests())
      .filter((manifest) => manifest.state === 'rendering');
    const recovered: AnimationAssetManifest[] = [];
    for (const candidate of candidates) {
      const next = await this.serialize(candidate.id, async () => {
        const current = await this.requireManifest(candidate.id);
        if (current.state !== 'rendering') {
          return current;
        }
        await this.videoStorage.discardPartial(current.id);
        const now = finiteTimestamp(this.now());
        const interrupted: AnimationAssetManifest = {
          ...current,
          state: 'interrupted',
          updatedAtMilliseconds: now,
          video: null,
          interruption: {
            interruptedAtMilliseconds: now,
            reason: 'The previous rendering session ended before finalization.',
          },
        };
        await this.persistence.putManifest(interrupted);
        return interrupted;
      });
      recovered.push(cloneManifest(next));
    }
    return recovered;
  }

  private async requireManifest(id: string): Promise<AnimationAssetManifest> {
    validateAssetId(id);
    const manifest = await this.persistence.getManifest(id);
    if (manifest === null) {
      throw new AnimationAssetNotFoundError(id);
    }
    return manifest;
  }

  private async serialize<TResult>(id: string, operation: () => Promise<TResult>): Promise<TResult> {
    const previous = this.mutations.get(id) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(operation);
    const marker = result.then(() => undefined, () => undefined);
    this.mutations.set(id, marker);
    try {
      return await result;
    } finally {
      if (this.mutations.get(id) === marker) {
        this.mutations.delete(id);
      }
    }
  }
}

function createBlobVideoSink(
  assetId: string,
  persistence: AnimationAssetPersistence,
): AnimationVideoSink {
  const pages = new Map<number, Uint8Array<ArrayBuffer>>();
  let byteLength = 0;
  let closed = false;
  let discarded = false;
  let committed = false;

  const writable = new WritableStream<StreamTargetChunk>({
    write(chunk): void {
      if (!Number.isSafeInteger(chunk.position) || chunk.position < 0) {
        throw new RangeError('Video chunk positions must be non-negative safe integers.');
      }
      let sourceOffset = 0;
      while (sourceOffset < chunk.data.byteLength) {
        const position = chunk.position + sourceOffset;
        const pageIndex = Math.floor(position / BLOB_PAGE_SIZE);
        const pageOffset = position % BLOB_PAGE_SIZE;
        const amount = Math.min(BLOB_PAGE_SIZE - pageOffset, chunk.data.byteLength - sourceOffset);
        let page = pages.get(pageIndex);
        if (page === undefined) {
          page = new Uint8Array(BLOB_PAGE_SIZE);
          pages.set(pageIndex, page);
        }
        page.set(chunk.data.subarray(sourceOffset, sourceOffset + amount), pageOffset);
        sourceOffset += amount;
      }
      byteLength = Math.max(byteLength, chunk.position + chunk.data.byteLength);
    },
    close(): void {
      closed = true;
    },
    abort(): void {
      discarded = true;
      pages.clear();
      byteLength = 0;
    },
  }, { highWaterMark: 1 });

  return {
    assetId,
    storageKind: 'indexeddb-blob',
    writable,
    async commit(): Promise<CommittedAnimationVideo> {
      if (discarded) {
        throw new AnimationAssetStateError('A discarded Blob video sink cannot be committed.');
      }
      if (!closed) {
        throw new AnimationAssetStateError('Finalize the encoder before committing its Blob sink.');
      }
      if (!committed) {
        const parts: BlobPart[] = [];
        const pageCount = Math.ceil(byteLength / BLOB_PAGE_SIZE);
        for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
          const remaining = byteLength - pageIndex * BLOB_PAGE_SIZE;
          const length = Math.min(BLOB_PAGE_SIZE, remaining);
          const page = pages.get(pageIndex) ?? new Uint8Array(length);
          parts.push(page.byteLength === length ? page : page.subarray(0, length));
        }
        await persistence.putVideoBlob(
          assetId,
          new Blob(parts, { type: ANIMATION_ASSET_MIME_TYPE }),
        );
        committed = true;
      }
      return {
        reference: { kind: 'indexeddb-blob', key: assetId },
        byteLength,
        mimeType: ANIMATION_ASSET_MIME_TYPE,
      };
    },
    async discard(reason?: unknown): Promise<void> {
      if (!closed && !discarded && !writable.locked) {
        await writable.abort(reason).catch(() => undefined);
      }
      discarded = true;
      pages.clear();
      byteLength = 0;
      await persistence.deleteVideoBlob(assetId);
    },
  };
}

function emptyCheckpoint(): AnimationAssetCheckpoint {
  return {
    completedFrames: 0,
    underConvergedFrames: [],
    checkpointedAtMilliseconds: null,
  };
}

function normalizeCheckpoint(
  input: AnimationCheckpointInput,
  totalFrames: number,
  now: number,
): AnimationAssetCheckpoint {
  validateNonNegativeInteger(input.completedFrames, 'completedFrames');
  if (input.completedFrames > totalFrames) {
    throw new RangeError('completedFrames cannot exceed the draft frame count.');
  }
  return {
    completedFrames: input.completedFrames,
    underConvergedFrames: normalizeUnderConvergedFrames(
      input.underConvergedFrames ?? [],
      input.completedFrames,
    ),
    checkpointedAtMilliseconds: now,
  };
}

function normalizeUnderConvergedFrames(
  frames: readonly UnderConvergedFrameMetadata[],
  completedFrames: number,
): readonly UnderConvergedFrameMetadata[] {
  const frameIndices = new Set<number>();
  return [...frames]
    .map((frame): UnderConvergedFrameMetadata => {
      validateNonNegativeInteger(frame.frameIndex, 'under-converged frameIndex');
      if (frame.frameIndex >= completedFrames) {
        throw new RangeError('Under-converged metadata can only describe completed frames.');
      }
      if (frameIndices.has(frame.frameIndex)) {
        throw new RangeError(`Frame ${frame.frameIndex} has duplicate under-converged metadata.`);
      }
      frameIndices.add(frame.frameIndex);
      validateNonNegativeInteger(frame.achievedSamples, 'achievedSamples');
      validateNonNegativeInteger(frame.targetSamples, 'targetSamples');
      if (frame.targetSamples === 0 || frame.achievedSamples >= frame.targetSamples) {
        throw new RangeError('An under-converged frame must have fewer achieved than target samples.');
      }
      const variance = frame.variance;
      if (variance !== undefined && (!Number.isFinite(variance) || variance < 0)) {
        throw new RangeError('Under-converged variance must be finite and non-negative.');
      }
      return {
        frameIndex: frame.frameIndex,
        achievedSamples: frame.achievedSamples,
        targetSamples: frame.targetSamples,
        reason: frame.reason,
        ...(variance === undefined ? {} : { variance }),
        ...(frame.note === undefined ? {} : { note: frame.note }),
      };
    })
    .sort((left, right) => left.frameIndex - right.frameIndex);
}

function cloneManifest(manifest: AnimationAssetManifest): AnimationAssetManifest {
  return {
    ...manifest,
    checkpoint: {
      ...manifest.checkpoint,
      underConvergedFrames: manifest.checkpoint.underConvergedFrames.map((frame) => ({ ...frame })),
    },
    metadata: cloneJsonObject(manifest.metadata),
    video: manifest.video === null
      ? null
      : {
          ...manifest.video,
          reference: { ...manifest.video.reference },
        },
    interruption: manifest.interruption === null ? null : { ...manifest.interruption },
  };
}

function cloneJsonObject(
  value: { readonly [key: string]: AnimationAssetJsonValue },
): { readonly [key: string]: AnimationAssetJsonValue } {
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, cloneJsonValue(item)]),
  );
}

function cloneJsonValue(value: AnimationAssetJsonValue): AnimationAssetJsonValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Animation metadata numbers must be finite.');
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(cloneJsonValue);
  }
  return cloneJsonObject(value as { readonly [key: string]: AnimationAssetJsonValue });
}

function validateAssetId(id: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new TypeError('Animation asset ids may contain only letters, digits, underscores, and hyphens.');
  }
}

function validateDimensions(width: number, height: number): void {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError('Animation dimensions must be positive safe integers.');
  }
}

function validateNonNegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer.`);
  }
}

function validatePositiveInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer.`);
  }
}

function finiteTimestamp(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError('Animation timestamps must be finite and non-negative.');
  }
  return value;
}

function normalizeWebMFileName(value: string): string {
  const stripped = [...value.trim()]
    .map((character) =>
      character.charCodeAt(0) <= 0x1f || '\\/:*?"<>|'.includes(character)
        ? '-'
        : character,
    )
    .join('');
  const base = stripped.toLowerCase().endsWith('.webm') ? stripped.slice(0, -5) : stripped;
  const normalized = `${base.trim() || 'animation'}.webm`;
  return normalized.slice(0, 240);
}

function normalizedReason(reason: unknown): string {
  const value = reason instanceof Error ? reason.message : String(reason);
  return value.trim().slice(0, 500) || 'Rendering was interrupted.';
}

function createAnimationAssetId(): string {
  const randomUuid = globalThis.crypto?.randomUUID;
  if (typeof randomUuid === 'function') {
    return randomUuid.call(globalThis.crypto);
  }
  return `animation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function opfsFileName(assetId: string): string {
  return `${assetId}.webm`;
}

function defaultOpfsRootAccessor(): (() => Promise<FileSystemDirectoryHandle>) | null {
  const storage = getGlobalStorageManager();
  return supportsOriginPrivateFileSystem(storage)
    ? () => storage.getDirectory()
    : null;
}

function getGlobalStorageManager(): StorageManager | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator.storage;
}

function getGlobalIndexedDb(): IDBFactory | null {
  return typeof indexedDB === 'undefined' ? null : indexedDB;
}

function requestResult<TResult>(request: IDBRequest<TResult>): Promise<TResult> {
  return new Promise<TResult>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionCompletion(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
  });
}

function ignoreMissingEntry(error: unknown): void {
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return;
  }
  throw error;
}
