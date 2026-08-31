import { describe, expect, it } from 'vitest';

import type {
  MandelbrotReferenceOrbit,
  ReferenceOrbitProvider,
  ReferenceOrbitRequest,
} from '../fractal/perturbation';
import {
  commitReferenceDomain,
  createReferenceAtlas,
  createReferenceDomainTarget,
  validateReferenceDomainCandidate,
  type ReferenceAtlas,
} from '../fractal/reference-atlas';
import { dyadicFromNumber, dyadicToJSON } from '../fractal/scale';
import { PRESETS } from '../state/presets';
import {
  createDeepResolutionLockToken,
  deepResolutionCoordinateScale,
  deepResolutionLockSignature,
  resolveDeepResolution,
} from './deep-resolution';
import { createGeometrySignature } from './uniforms';
import type { RenderRequest } from './types';
import { WebGPURenderer } from './WebGPURenderer';

function bulbRequest(options: {
  readonly mode?: RenderRequest['mode'];
  readonly focusOctave?: number;
} = {}): RenderRequest {
  return {
    camera: { ...PRESETS.classic.camera, log2Distance: 0 },
    settings: PRESETS.classic.settings,
    scene: {
      ...PRESETS.classic.scene,
      kind: 'mandelbulb',
      focusScale: { octave: options.focusOctave ?? -40, fraction: 0 },
    },
    mode: options.mode ?? 'converging',
  };
}

function exactCenter() {
  return {
    real: dyadicToJSON(dyadicFromNumber(-0.75)),
    imaginary: dyadicToJSON(dyadicFromNumber(0)),
  };
}

function landscapeRequest(options: {
  readonly mode?: RenderRequest['mode'];
  readonly focusOctave?: number;
  readonly centerReal?: ReturnType<typeof exactCenter>['real'];
} = {}): RenderRequest {
  const focus = exactCenter();
  return {
    camera: { ...PRESETS.classic.camera, log2Distance: 0 },
    settings: { ...PRESETS.classic.settings, maxIterations: 64 },
    scene: {
      ...PRESETS.classic.scene,
      kind: 'mandelbrot-landscape',
      focusScale: { octave: options.focusOctave ?? -100, fraction: 0 },
      landscape: {
        ...PRESETS.classic.scene.landscape,
        focusReal: options.centerReal ?? focus.real,
        focusImaginary: focus.imaginary,
        coordinateScale: { octave: 0, fraction: 0 },
      },
    },
    mode: options.mode ?? 'converging',
  };
}

function mockOrbit(iterations = 256): MandelbrotReferenceOrbit {
  const sampleCount = iterations + 1;
  return {
    center: [-0.75, 0],
    centerExact: exactCenter(),
    values: Array.from({ length: sampleCount }, () => [0, 0] as const),
    derivatives: Array.from({ length: sampleCount }, () => [0, 0] as const),
    completeIterations: iterations,
    splitFloat32: {
      valuesHiLo: new Float32Array(sampleCount * 4),
      derivativesHiLo: new Float32Array(sampleCount * 4),
      componentsPerSample: 4,
    },
    metadata: {
      backend: 'fixed-point-bigint',
      precisionBits: 256,
      guardBits: 64,
      centerRounded: false,
      termination: 'iteration-limit',
      escapedAt: null,
      escapeRadius: 16,
      cacheKey: 'committed-landscape-orbit',
      cacheHit: false,
    },
  };
}

function committedLandscapeAtlas(entryOctave = -100): ReferenceAtlas {
  const atlas = createReferenceAtlas();
  const domainTarget = createReferenceDomainTarget({
    id: 'landscape-root',
    center: exactCenter(),
    entryScale: { octave: entryOctave, fraction: 0 },
  });
  const validation = validateReferenceDomainCandidate(atlas, {
    target: domainTarget,
    orbit: mockOrbit(),
    requiredIterations: 256,
    validation: {
      checkedSamples: 16,
      glitchCount: 0,
      domainExitCount: 0,
      maximumRelativeError: 1e-8,
      relativeErrorTolerance: 1e-5,
    },
  });
  if (!validation.ok) {
    throw new Error(validation.failures.map((item) => item.code).join(', '));
  }
  return commitReferenceDomain(atlas, validation);
}

describe('explicit Mandelbulb deep-resolution locks', () => {
  it('keeps an unlocked request direct even when hardware supports deep arithmetic', () => {
    const request = bulbRequest();
    const decision = resolveDeepResolution(request, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    });

    expect(decision).toMatchObject({
      enabled: false,
      status: 'direct',
      reason: 'unlocked',
      token: null,
    });
  });

  it('enables one expansion session in flight and settled modes within its 32-stop domain', () => {
    const lockedAt = bulbRequest();
    const token = createDeepResolutionLockToken(lockedAt, {
      revision: 4,
      domainId: 'bulb-root',
    });
    const inside: RenderRequest = {
      ...bulbRequest({ focusOctave: -46 }),
      deepResolutionLock: token,
    };
    const motion: RenderRequest = { ...inside, mode: 'flight' };
    const shallow: RenderRequest = {
      ...bulbRequest({ focusOctave: -39 }),
      deepResolutionLock: token,
    };
    const tooDeep: RenderRequest = {
      ...bulbRequest({ focusOctave: -73 }),
      deepResolutionLock: token,
    };

    expect(token).toMatchObject({
      method: 'mandelbulb-expansion',
      revision: 4,
      entryScale: { octave: -40, fraction: 0 },
      targetScale: { octave: -72, fraction: 0 },
    });
    expect(resolveDeepResolution(inside, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    })).toMatchObject({ enabled: true, status: 'locked', reason: 'authorized' });
    expect(resolveDeepResolution(motion, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    })).toMatchObject({ enabled: true, status: 'locked', reason: 'authorized' });
    expect(resolveDeepResolution(shallow, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    }).reason).toBe('shallow-scale-exit');
    expect(resolveDeepResolution(tooDeep, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    }).reason).toBe('depth-domain-exit');
  });

  it('reports unavailable hardware without silently falling back to deep', () => {
    const request = bulbRequest();
    const token = createDeepResolutionLockToken(request, { revision: 1 });
    expect(resolveDeepResolution({ ...request, deepResolutionLock: token }, {
      deepPrecisionAvailable: false,
      requiredIterations: 64,
    })).toMatchObject({
      enabled: false,
      status: 'unavailable',
      reason: 'hardware-unavailable',
    });
  });

  it('makes lock revision changes geometry-invalidating and exposes the class method', () => {
    const request = bulbRequest();
    const renderer = new WebGPURenderer({} as HTMLCanvasElement);
    const first = renderer.createDeepResolutionLock(request, { revision: 1 });
    const second = renderer.createDeepResolutionLock(request, { revision: 2 });

    expect(deepResolutionLockSignature(first)).not.toBe(deepResolutionLockSignature(second));
    expect(createGeometrySignature({ ...request, deepResolutionLock: first })).not.toBe(
      createGeometrySignature({ ...request, deepResolutionLock: second }),
    );
    expect(renderer.inspectDeepResolution({ ...request, deepResolutionLock: first })).toMatchObject({
      status: 'unavailable',
      reason: 'hardware-unavailable',
    });
  });
});

describe('committed Mandelbrot Landscape locks', () => {
  it('issues a token only from the atlas revision and enables explicit settled/offline work', () => {
    const atlas = committedLandscapeAtlas();
    const request = landscapeRequest();
    const renderer = new WebGPURenderer({} as HTMLCanvasElement);
    const token = renderer.createDeepResolutionLock(request, { atlas });
    const lockedRequest = { ...request, deepResolutionLock: token };

    expect(token).toMatchObject({
      method: 'mandelbrot-perturbation',
      revision: atlas.revision,
      domainId: 'landscape-root',
      targetStops: 12,
    });
    expect(resolveDeepResolution(lockedRequest, {
      deepPrecisionAvailable: true,
      requiredIterations: 256,
    })).toMatchObject({ enabled: true, status: 'locked', reason: 'authorized' });
    // Tiled/offline callers opt in simply by retaining the token while asking
    // for a converging frame; no token means legacy direct rendering.
    expect(resolveDeepResolution({ ...lockedRequest, mode: 'converging' }, {
      deepPrecisionAvailable: true,
      requiredIterations: 256,
    }).enabled).toBe(true);
    expect(resolveDeepResolution({ ...request, mode: 'converging' }, {
      deepPrecisionAvailable: true,
      requiredIterations: 256,
    }).enabled).toBe(false);
  });

  it('forwards invalidation immediately to an in-flight reference build', async () => {
    const atlas = committedLandscapeAtlas();
    const request = landscapeRequest();
    const token = createDeepResolutionLockToken(request, { atlas });
    const lockedRequest: RenderRequest = { ...request, deepResolutionLock: token };
    const decision = resolveDeepResolution(lockedRequest, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    });
    const renderer = new WebGPURenderer({} as HTMLCanvasElement);
    const internals = renderer as unknown as {
      deepPrecisionAvailable: boolean;
      referenceOrbitProvider: ReferenceOrbitProvider;
      prepareLandscapeReference(
        nextRequest: RenderRequest,
        maxIterations: number,
        nextDecision: typeof decision,
      ): Promise<unknown>;
    };
    let observedSignal: AbortSignal | undefined;
    internals.deepPrecisionAvailable = true;
    internals.referenceOrbitProvider = {
      buildReferenceOrbit(buildRequest: ReferenceOrbitRequest): Promise<MandelbrotReferenceOrbit> {
        observedSignal = buildRequest.signal;
        return new Promise((_resolve, reject) => {
          const rejectAbort = (): void => {
            const error = new Error('cancelled by renderer invalidation');
            error.name = 'AbortError';
            reject(error);
          };
          if (buildRequest.signal?.aborted) {
            rejectAbort();
          } else {
            buildRequest.signal?.addEventListener('abort', rejectAbort, { once: true });
          }
        });
      },
    };

    const preparation = internals.prepareLandscapeReference(lockedRequest, 64, decision);
    renderer.invalidate();

    await expect(preparation).rejects.toMatchObject({ name: 'AbortError' });
    expect(observedSignal?.aborted).toBe(true);
  });

  it('exits on exact focus change, depth, scene mismatch, or orbit exhaustion', () => {
    const atlas = committedLandscapeAtlas();
    const request = landscapeRequest();
    const token = createDeepResolutionLockToken(request, { atlas });
    const changedReal = {
      coefficient: `${BigInt(request.scene.landscape.focusReal.coefficient) + 1n}`,
      exponent2: request.scene.landscape.focusReal.exponent2,
    };
    const changedFocus: RenderRequest = {
      ...landscapeRequest({ centerReal: changedReal }),
      deepResolutionLock: token,
    };
    const tooDeep: RenderRequest = {
      ...landscapeRequest({ focusOctave: -113 }),
      deepResolutionLock: token,
    };
    const wrongScene: RenderRequest = {
      ...bulbRequest({ focusOctave: -106 }),
      deepResolutionLock: token,
    };

    expect(resolveDeepResolution(changedFocus, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    }).reason).toBe('reference-center-changed');
    expect(resolveDeepResolution(tooDeep, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    }).reason).toBe('depth-domain-exit');
    expect(resolveDeepResolution(wrongScene, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    }).reason).toBe('scene-mismatch');
    expect(resolveDeepResolution({ ...request, deepResolutionLock: token }, {
      deepPrecisionAvailable: true,
      requiredIterations: 257,
    }).reason).toBe('reference-exhausted');
  });

  it('exits when the camera frustum leaves the committed landscape chart', () => {
    const atlas = committedLandscapeAtlas();
    const request = landscapeRequest();
    const token = createDeepResolutionLockToken(request, { atlas });
    const entryWorldScale = 2 ** -100;
    const moved: RenderRequest = {
      ...request,
      camera: {
        ...request.camera,
        pivot: [request.camera.pivot[0] + 4 * entryWorldScale, ...request.camera.pivot.slice(1)] as [number, number, number],
      },
      deepResolutionLock: token,
    };

    expect(resolveDeepResolution(moved, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    }).reason).toBe('spatial-domain-exit');
  });

  it('authorizes an exact deep view projected into bounded checkpoint-local coordinates', () => {
    const atlas = committedLandscapeAtlas(-120);
    const request: RenderRequest = {
      ...landscapeRequest({ focusOctave: 0 }),
      camera: {
        ...PRESETS.classic.camera,
        log2Distance: -8,
      },
      scene: {
        ...landscapeRequest({ focusOctave: 0 }).scene,
        landscape: {
          ...landscapeRequest({ focusOctave: 0 }).scene.landscape,
          focusWorld: [0, 0, 0],
          coordinateScale: { octave: 0, fraction: 0 },
        },
      },
      exactViewScale: { octave: -120, fraction: 0 },
    };

    const token = createDeepResolutionLockToken(request, { atlas });
    expect(resolveDeepResolution({ ...request, deepResolutionLock: token }, {
      deepPrecisionAvailable: true,
      requiredIterations: 64,
    })).toMatchObject({ enabled: true, status: 'locked', reason: 'authorized' });
  });

  it('rejects landscape issuance without a committed atlas', () => {
    expect(() => createDeepResolutionLockToken(landscapeRequest(), {})).toThrow(
      /committed reference atlas/i,
    );
  });

  it('keeps coordinate scale exponent-normalized instead of underflowing', () => {
    const scale = deepResolutionCoordinateScale(landscapeRequest({ focusOctave: -800 }));
    expect(scale).toEqual({ octave: -800, fraction: 0 });
  });

  it('uses an exact settled view scale after the number camera reaches its proxy floor', () => {
    const request: RenderRequest = {
      ...landscapeRequest({ focusOctave: -20 }),
      camera: { ...PRESETS.classic.camera, log2Distance: -40 },
      exactViewScale: { octave: -700, fraction: -0.25 },
    };

    expect(deepResolutionCoordinateScale(request)).toEqual({ octave: -721, fraction: 0.75 });
  });
});
