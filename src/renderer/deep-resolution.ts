import {
  checkReferenceUse,
  getReferenceDomain,
  type ReferenceAtlas,
  type ReferenceDomainMetadata,
} from '../fractal/reference-atlas';
import {
  binaryScaleFromLog2,
  binaryScaleLog2,
  dyadicFromJSON,
  dyadicToJSON,
  shiftBinaryScale,
  type BinaryScale,
  type DyadicJSON,
} from '../fractal/scale';
import { getCameraPose } from '../camera/math';
import { binaryScaleLog2 as stateScaleLog2 } from '../state/scene';
import type { RenderRequest } from './types';

export const DEFAULT_DEEP_RESOLUTION_STOPS = 32;

interface DeepResolutionLockBase {
  readonly kind: 'deep-resolution-lock';
  readonly tokenId: string;
  readonly revision: number;
  readonly domainId: string;
  readonly sceneKind: RenderRequest['scene']['kind'];
  readonly entryScale: BinaryScale;
  readonly targetScale: BinaryScale;
  readonly targetStops: number;
}

export interface MandelbulbExpansionResolutionLock extends DeepResolutionLockBase {
  readonly method: 'mandelbulb-expansion';
  readonly sceneKind: 'mandelbulb';
}

export interface MandelbrotReferenceResolutionLock extends DeepResolutionLockBase {
  readonly method: 'mandelbrot-perturbation';
  readonly sceneKind: 'mandelbrot-landscape';
  /** A validated, immutable domain already committed to the stated atlas revision. */
  readonly domain: ReferenceDomainMetadata;
}

export type DeepResolutionLockToken =
  | MandelbulbExpansionResolutionLock
  | MandelbrotReferenceResolutionLock;

export interface CreateDeepResolutionLockOptions {
  /** Required for Mandelbulb expansion-precision locks. */
  readonly revision?: number;
  /** Optional stable id for a Mandelbulb arithmetic domain. */
  readonly domainId?: string;
  readonly targetStops?: number;
  /** Defaults to the requested setting; renderer class methods supply the resolved shader limit. */
  readonly requiredIterations?: number;
  /** Required for Mandelbrot Landscape perturbation locks. */
  readonly atlas?: ReferenceAtlas;
}

export type DeepResolutionStatus = 'direct' | 'locked' | 'domain-exit' | 'unavailable';

export type DeepResolutionReason =
  | 'unlocked'
  | 'motion-direct'
  | 'authorized'
  | 'hardware-unavailable'
  | 'scene-mismatch'
  | 'invalid-token'
  | 'reference-center-changed'
  | 'shallow-scale-exit'
  | 'depth-domain-exit'
  | 'spatial-domain-exit'
  | 'lineage-exit'
  | 'reference-exhausted'
  | 'perturbation-glitch'
  | 'reference-build-failed';

export interface DeepResolutionDecision {
  readonly enabled: boolean;
  readonly status: DeepResolutionStatus;
  readonly reason: DeepResolutionReason;
  readonly method: DeepResolutionLockToken['method'] | null;
  readonly token: DeepResolutionLockToken | null;
}

export interface ResolveDeepResolutionOptions {
  readonly deepPrecisionAvailable: boolean;
  readonly requiredIterations: number;
}

function safeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

function canonicalId(value: string, name: string): string {
  const result = value.trim();
  if (result.length === 0) {
    throw new TypeError(`${name} cannot be empty`);
  }
  return result;
}

function freezeScale(value: BinaryScale): BinaryScale {
  return Object.freeze({ ...binaryScaleFromLog2(binaryScaleLog2(value)) });
}

function sameDyadic(first: DyadicJSON, second: DyadicJSON): boolean {
  const a = dyadicToJSON(dyadicFromJSON(first));
  const b = dyadicToJSON(dyadicFromJSON(second));
  return a.coefficient === b.coefficient && a.exponent2 === b.exponent2;
}

function sameLandscapeCenter(
  request: RenderRequest,
  domain: ReferenceDomainMetadata,
): boolean {
  return sameDyadic(request.scene.landscape.focusReal, domain.center.real)
    && sameDyadic(request.scene.landscape.focusImaginary, domain.center.imaginary);
}

/** Scale on which the current implicit-coordinate arithmetic operates. */
export function deepResolutionCoordinateScale(request: RenderRequest): BinaryScale {
  const requestedCameraLog2 = request.exactViewScale === undefined
    ? request.camera.log2Distance
    : binaryScaleLog2(request.exactViewScale);
  // A DE clearance is a navigation/LOD input. It cannot change the arithmetic
  // coordinate scale or manufacture a deeper precision domain.
  const commonLog2 = requestedCameraLog2 + stateScaleLog2(request.scene.focusScale);
  const coordinateLog2 = request.scene.kind === 'mandelbrot-landscape'
    ? commonLog2 + stateScaleLog2(request.scene.landscape.coordinateScale)
    : commonLog2;
  return freezeScale(binaryScaleFromLog2(coordinateLog2));
}

function directDecision(
  reason: Extract<DeepResolutionReason, 'unlocked' | 'motion-direct'>,
  token: DeepResolutionLockToken | null,
): DeepResolutionDecision {
  return Object.freeze({
    enabled: false,
    status: 'direct',
    reason,
    method: token?.method ?? null,
    token,
  });
}

function rejectedDecision(
  status: Extract<DeepResolutionStatus, 'domain-exit' | 'unavailable'>,
  reason: Exclude<DeepResolutionReason, 'unlocked' | 'motion-direct' | 'authorized'>,
  token: DeepResolutionLockToken,
): DeepResolutionDecision {
  return Object.freeze({ enabled: false, status, reason, method: token.method, token });
}

function scaleExitReason(
  current: BinaryScale,
  entry: BinaryScale,
  target: BinaryScale,
): Extract<DeepResolutionReason, 'shallow-scale-exit' | 'depth-domain-exit'> | null {
  const currentLog2 = binaryScaleLog2(current);
  if (currentLog2 > binaryScaleLog2(entry) + Number.EPSILON * 8) {
    return 'shallow-scale-exit';
  }
  if (currentLog2 < binaryScaleLog2(target) - Number.EPSILON * 8) {
    return 'depth-domain-exit';
  }
  return null;
}

/**
 * Issue a frozen lock token. Landscape tokens can only be created from a
 * domain already present in an immutable atlas snapshot.
 */
export function createDeepResolutionLockToken(
  request: RenderRequest,
  options: CreateDeepResolutionLockOptions,
): DeepResolutionLockToken {
  if (request.scene.kind === 'mandelbrot-landscape') {
    const atlas = options.atlas;
    if (atlas === undefined) {
      throw new TypeError('A committed reference atlas is required for a landscape lock.');
    }
    const domainId = options.domainId ?? atlas.activeDomainId;
    if (domainId === null || domainId === undefined) {
      throw new TypeError('The reference atlas has no active domain.');
    }
    const domain = getReferenceDomain(atlas, domainId);
    if (domain === null) {
      throw new RangeError(`Reference domain ${domainId} is not present in the atlas.`);
    }
    if (!sameLandscapeCenter(request, domain)) {
      throw new RangeError('The request focus does not match the committed reference center.');
    }
    const domainCheck = checkReferenceUse(domain, {
      center: {
        real: request.scene.landscape.focusReal,
        imaginary: request.scene.landscape.focusImaginary,
      },
      chartScale: deepResolutionCoordinateScale(request),
      requiredIterations: positiveInteger(
        options.requiredIterations ?? Math.max(1, Math.round(request.settings.maxIterations)),
        'requiredIterations',
      ),
      expectedRootDomainId: domain.rootDomainId,
    });
    if (!domainCheck.usable) {
      throw new RangeError(`The request is outside reference domain: ${domainCheck.reason}.`);
    }
    if (landscapeViewportRadiusAtEntryScale(request, domain) > domain.spatialRadiusAtEntryScale) {
      throw new RangeError('The visible camera chart is outside the reference spatial domain.');
    }
    return Object.freeze({
      kind: 'deep-resolution-lock',
      tokenId: `perturbation:${atlas.revision}:${domain.id}:${domain.orbit.cacheKey}`,
      revision: atlas.revision,
      domainId: domain.id,
      sceneKind: 'mandelbrot-landscape',
      method: 'mandelbrot-perturbation',
      entryScale: freezeScale(domain.entryScale),
      targetScale: freezeScale(domain.targetScale),
      targetStops: domain.targetStops,
      domain,
    });
  }

  const revision = safeInteger(options.revision ?? Number.NaN, 'revision');
  const targetStops = positiveInteger(
    options.targetStops ?? DEFAULT_DEEP_RESOLUTION_STOPS,
    'targetStops',
  );
  const entryScale = deepResolutionCoordinateScale(request);
  const domainId = canonicalId(
    options.domainId ?? `mandelbulb-${revision}`,
    'domainId',
  );
  return Object.freeze({
    kind: 'deep-resolution-lock',
    tokenId: `mandelbulb-expansion:${revision}:${domainId}`,
    revision,
    domainId,
    sceneKind: 'mandelbulb',
    method: 'mandelbulb-expansion',
    entryScale,
    targetScale: freezeScale(shiftBinaryScale(entryScale, -targetStops)),
    targetStops,
  });
}

/** Pure authorization check used by both live and explicitly locked offline renders. */
export function resolveDeepResolution(
  request: RenderRequest,
  options: ResolveDeepResolutionOptions,
): DeepResolutionDecision {
  const token = request.deepResolutionLock ?? null;
  if (token === null) {
    return directDecision('unlocked', null);
  }
  if (request.mode === 'flight' && token.method === 'mandelbrot-perturbation') {
    return directDecision('motion-direct', token);
  }
  if (!options.deepPrecisionAvailable) {
    return rejectedDecision('unavailable', 'hardware-unavailable', token);
  }
  if (
    token.kind !== 'deep-resolution-lock'
    || !Number.isSafeInteger(token.revision)
    || token.revision < 0
  ) {
    return rejectedDecision('domain-exit', 'invalid-token', token);
  }
  if (token.sceneKind !== request.scene.kind) {
    return rejectedDecision('domain-exit', 'scene-mismatch', token);
  }

  const currentScale = deepResolutionCoordinateScale(request);
  const scaleReason = scaleExitReason(currentScale, token.entryScale, token.targetScale);
  if (scaleReason !== null) {
    return rejectedDecision('domain-exit', scaleReason, token);
  }

  if (token.method === 'mandelbrot-perturbation') {
    if (!sameLandscapeCenter(request, token.domain)) {
      return rejectedDecision('domain-exit', 'reference-center-changed', token);
    }
    const check = checkReferenceUse(token.domain, {
      center: {
        real: request.scene.landscape.focusReal,
        imaginary: request.scene.landscape.focusImaginary,
      },
      chartScale: currentScale,
      requiredIterations: positiveInteger(options.requiredIterations, 'requiredIterations'),
      expectedRootDomainId: token.domain.rootDomainId,
    });
    if (!check.usable) {
      return rejectedDecision(
        'domain-exit',
        check.reason === 'usable' ? 'invalid-token' : check.reason,
        token,
      );
    }
    if (
      landscapeViewportRadiusAtEntryScale(request, token.domain)
      > token.domain.spatialRadiusAtEntryScale
    ) {
      return rejectedDecision('domain-exit', 'spatial-domain-exit', token);
    }
  }

  return Object.freeze({
    enabled: true,
    status: 'locked',
    reason: 'authorized',
    method: token.method,
    token,
  });
}

function landscapeViewportRadiusAtEntryScale(
  request: RenderRequest,
  domain: ReferenceDomainMetadata,
): number {
  const pose = getCameraPose(request.camera);
  const basis = request.viewBasis ?? pose;
  const focusScaleLog2 = stateScaleLog2(request.scene.focusScale);
  // The legacy camera is a bounded, checkpoint-local chart during exact
  // playback. Its pivot and focusWorld therefore share the shader's local
  // world units even when exactViewScale is hundreds of binary stops deeper.
  const localWorldScale = 2 ** Math.max(
    -1_074,
    Math.min(1_023, request.camera.log2Distance + focusScaleLog2),
  );
  const coordinateRatio = 2 ** (
    binaryScaleLog2(deepResolutionCoordinateScale(request))
    - binaryScaleLog2(domain.entryScale)
  );
  if (
    !(localWorldScale > 0)
    || !Number.isFinite(localWorldScale)
    || !(coordinateRatio > 0)
    || !Number.isFinite(coordinateRatio)
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const cameraX = request.camera.pivot[0] - basis.forward[0] * localWorldScale;
  const cameraY = request.camera.pivot[1] - basis.forward[1] * localWorldScale;
  // This is the host equivalent of landscape_chart_point followed by
  // delta_c / domain.entryScale in the shader. Keeping the two factors
  // separate avoids ever converting an exact deep scale into local position
  // units or vice versa.
  const offsetX = (cameraX - request.scene.landscape.focusWorld[0])
    / localWorldScale * coordinateRatio;
  const offsetY = (cameraY - request.scene.landscape.focusWorld[1])
    / localWorldScale * coordinateRatio;
  const fov = Math.min(100, Math.max(15, request.settings.fovDegrees)) * Math.PI / 180;
  // No render dimensions cross this authorization boundary, so use the
  // widest supported exhibit aspect as a conservative primary-frustum bound.
  const frustumRadius = coordinateRatio * Math.tan(fov / 2)
    * Math.hypot(1, 16 / 9);
  return Math.hypot(offsetX, offsetY) + frustumRadius;
}

export function deepResolutionLockSignature(
  token: DeepResolutionLockToken | null | undefined,
): string {
  if (token === null || token === undefined) {
    return 'direct';
  }
  return [
    token.tokenId,
    token.revision,
    token.sceneKind,
    token.method,
    binaryScaleLog2(token.entryScale),
    binaryScaleLog2(token.targetScale),
  ].join(':');
}

export function markReferenceBuildFailed(
  decision: DeepResolutionDecision,
): DeepResolutionDecision {
  return decision.token === null
    ? decision
    : rejectedDecision('unavailable', 'reference-build-failed', decision.token);
}
