import { precisionBitsForReferenceScale } from './fixed-reference';
import type {
  DyadicComplexJSON,
  MandelbrotReferenceOrbit,
  ReferenceOrbitTermination,
} from './perturbation';
import {
  binaryScaleLog2,
  dyadicFromJSON,
  dyadicToJSON,
  dyadicToLocalNumber,
  normalizeBinaryScale,
  shiftBinaryScale,
  type BinaryScale,
  type DyadicJSON,
} from './scale';

export const DEFAULT_MANUAL_REFERENCE_TARGET_STOPS = 12;
export const DEFAULT_MANUAL_REFERENCE_GUARD_BITS = 64;
export const DEFAULT_REFERENCE_DOMAIN_RADIUS = 2;
export const DEFAULT_REFERENCE_GLITCH_THRESHOLD = 1e-6;

export interface ReferenceDomainTarget {
  readonly id: string;
  readonly parentDomainId: string | null;
  readonly center: DyadicComplexJSON;
  readonly entryScale: BinaryScale;
  readonly targetScale: BinaryScale;
  readonly targetStops: number;
  readonly guardBits: number;
}

export interface CreateReferenceDomainTargetOptions {
  readonly id: string;
  readonly parentDomainId?: string | null;
  readonly center: DyadicComplexJSON;
  readonly entryScale: BinaryScale;
  readonly targetStops?: number;
  readonly guardBits?: number;
}

export interface ExactChartLineageNode {
  readonly domainId: string;
  readonly center: DyadicComplexJSON;
  readonly entryScale: BinaryScale;
  readonly targetScale: BinaryScale;
}

export interface ReferenceValidationEvidence {
  readonly checkedSamples: number;
  readonly glitchCount: number;
  readonly domainExitCount: number;
  readonly maximumRelativeError: number;
  readonly relativeErrorTolerance: number;
}

export interface ReferenceDomainOrbitMetadata {
  readonly cacheKey: string;
  readonly precisionBits: number;
  readonly guardBits: number;
  readonly completeIterations: number;
  readonly sampleCount: number;
  readonly escapeRadius: number;
  readonly termination: ReferenceOrbitTermination;
}

/** Immutable, renderer-independent metadata for one validated reference domain. */
export interface ReferenceDomainMetadata {
  readonly id: string;
  readonly parentDomainId: string | null;
  readonly rootDomainId: string;
  readonly depth: number;
  readonly lineage: readonly ExactChartLineageNode[];
  readonly center: DyadicComplexJSON;
  readonly entryScale: BinaryScale;
  readonly targetScale: BinaryScale;
  readonly targetStops: number;
  readonly spatialRadiusAtEntryScale: number;
  readonly orbit: ReferenceDomainOrbitMetadata;
  readonly validation: ReferenceValidationEvidence;
}

export interface ReferenceAtlas {
  readonly revision: number;
  readonly activeDomainId: string | null;
  readonly domains: readonly ReferenceDomainMetadata[];
}

export interface ReferenceDomainCandidate {
  readonly target: ReferenceDomainTarget;
  readonly orbit: MandelbrotReferenceOrbit;
  readonly requiredIterations: number;
  readonly validation: ReferenceValidationEvidence;
  readonly spatialRadiusAtEntryScale?: number;
}

export type ReferenceValidationFailureCode =
  | 'duplicate-id'
  | 'missing-parent'
  | 'invalid-iterations'
  | 'missing-exact-center'
  | 'center-mismatch'
  | 'center-rounded'
  | 'numeric-bound'
  | 'reference-exhausted'
  | 'missing-packed-orbit'
  | 'packed-length-mismatch'
  | 'insufficient-guard-bits'
  | 'insufficient-precision'
  | 'insufficient-validation-samples'
  | 'validation-glitch'
  | 'validation-domain-exit'
  | 'validation-error';

export interface ReferenceValidationFailure {
  readonly code: ReferenceValidationFailureCode;
  readonly message: string;
}

export type ReferenceCandidateValidation =
  | {
    readonly ok: true;
    readonly sourceAtlasRevision: number;
    readonly domain: ReferenceDomainMetadata;
    readonly failures: readonly [];
  }
  | {
    readonly ok: false;
    readonly sourceAtlasRevision: number;
    readonly domain: null;
    readonly failures: readonly ReferenceValidationFailure[];
  };

export interface ReferenceDomainQuery {
  readonly center: DyadicComplexJSON;
  readonly chartScale: BinaryScale;
  readonly requiredIterations: number;
  /** If supplied, rejects domains belonging to another exact chart branch. */
  readonly expectedRootDomainId?: string | null;
}

export type ReferenceDomainExitReason =
  | 'lineage-exit'
  | 'shallow-scale-exit'
  | 'depth-domain-exit'
  | 'spatial-domain-exit';

export interface ReferenceDomainExitCheck {
  readonly exited: boolean;
  readonly reasons: readonly ReferenceDomainExitReason[];
  /** Offset from the reference center, measured in entry-scale units. */
  readonly normalizedOffset: readonly [real: number, imaginary: number];
  readonly normalizedRadius: number;
}

export interface PerturbationGlitchObservation {
  readonly referenceMagnitudeSquared: number;
  readonly perturbedMagnitudeSquared: number;
  readonly threshold?: number;
}

export type PerturbationGlitchReason = 'none' | 'cancellation' | 'non-finite';

export interface PerturbationGlitchCheck {
  readonly glitch: boolean;
  readonly reason: PerturbationGlitchReason;
  readonly ratio: number;
  readonly threshold: number;
}

export type ReferenceUseFailureReason =
  | ReferenceDomainExitReason
  | 'reference-exhausted'
  | 'perturbation-glitch';

export interface ReferenceUseCheck {
  readonly usable: boolean;
  readonly reason: 'usable' | ReferenceUseFailureReason;
  readonly domainExit: ReferenceDomainExitCheck;
  readonly glitch: PerturbationGlitchCheck | null;
}

export interface ReferenceAtlasSelection {
  readonly domain: ReferenceDomainMetadata | null;
  readonly checks: readonly {
    readonly domainId: string;
    readonly check: ReferenceUseCheck;
  }[];
}

function positiveFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and positive`);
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
  const id = value.trim();
  if (id.length === 0) {
    throw new TypeError(`${name} cannot be empty`);
  }
  return id;
}

function freezeDyadic(value: DyadicJSON): DyadicJSON {
  return Object.freeze(dyadicToJSON(dyadicFromJSON(value)));
}

function freezeCenter(value: DyadicComplexJSON): DyadicComplexJSON {
  return Object.freeze({
    real: freezeDyadic(value.real),
    imaginary: freezeDyadic(value.imaginary),
  });
}

function freezeScale(value: BinaryScale): BinaryScale {
  return Object.freeze({ ...normalizeBinaryScale(value) });
}

function sameDyadic(first: DyadicJSON, second: DyadicJSON): boolean {
  const a = dyadicToJSON(dyadicFromJSON(first));
  const b = dyadicToJSON(dyadicFromJSON(second));
  return a.coefficient === b.coefficient && a.exponent2 === b.exponent2;
}

function sameCenter(first: DyadicComplexJSON, second: DyadicComplexJSON): boolean {
  return sameDyadic(first.real, second.real)
    && sameDyadic(first.imaginary, second.imaginary);
}

function freezeLineageNode(value: ExactChartLineageNode): ExactChartLineageNode {
  return Object.freeze({
    domainId: canonicalId(value.domainId, 'lineage domain id'),
    center: freezeCenter(value.center),
    entryScale: freezeScale(value.entryScale),
    targetScale: freezeScale(value.targetScale),
  });
}

function freezeEvidence(value: ReferenceValidationEvidence): ReferenceValidationEvidence {
  return Object.freeze({ ...value });
}

function freezeOrbitMetadata(value: ReferenceDomainOrbitMetadata): ReferenceDomainOrbitMetadata {
  return Object.freeze({ ...value });
}

function freezeDomain(value: ReferenceDomainMetadata): ReferenceDomainMetadata {
  const lineage = value.lineage.map(freezeLineageNode);
  return Object.freeze({
    ...value,
    lineage: Object.freeze(lineage),
    center: freezeCenter(value.center),
    entryScale: freezeScale(value.entryScale),
    targetScale: freezeScale(value.targetScale),
    orbit: freezeOrbitMetadata(value.orbit),
    validation: freezeEvidence(value.validation),
  });
}

function freezeAtlas(value: ReferenceAtlas): ReferenceAtlas {
  return Object.freeze({
    revision: value.revision,
    activeDomainId: value.activeDomainId,
    domains: Object.freeze(value.domains.map(freezeDomain)),
  });
}

export function createReferenceDomainTarget(
  options: CreateReferenceDomainTargetOptions,
): ReferenceDomainTarget {
  const targetStops = positiveInteger(
    options.targetStops ?? DEFAULT_MANUAL_REFERENCE_TARGET_STOPS,
    'targetStops',
  );
  const guardBits = positiveInteger(
    options.guardBits ?? DEFAULT_MANUAL_REFERENCE_GUARD_BITS,
    'guardBits',
  );
  const entryScale = freezeScale(options.entryScale);
  return Object.freeze({
    id: canonicalId(options.id, 'reference domain id'),
    parentDomainId: options.parentDomainId === undefined || options.parentDomainId === null
      ? null
      : canonicalId(options.parentDomainId, 'parent domain id'),
    center: freezeCenter(options.center),
    entryScale,
    targetScale: freezeScale(shiftBinaryScale(entryScale, -targetStops)),
    targetStops,
    guardBits,
  });
}

export function createReferenceAtlas(): ReferenceAtlas {
  return freezeAtlas({ revision: 0, activeDomainId: null, domains: [] });
}

export function getReferenceDomain(
  atlas: ReferenceAtlas,
  domainId: string,
): ReferenceDomainMetadata | null {
  const id = canonicalId(domainId, 'reference domain id');
  return atlas.domains.find((domain) => domain.id === id) ?? null;
}

function failure(
  failures: ReferenceValidationFailure[],
  code: ReferenceValidationFailureCode,
  message: string,
): void {
  failures.push(Object.freeze({ code, message }));
}

function validateEvidence(
  evidence: ReferenceValidationEvidence,
  failures: ReferenceValidationFailure[],
): void {
  if (!Number.isSafeInteger(evidence.checkedSamples) || evidence.checkedSamples <= 0) {
    failure(
      failures,
      'insufficient-validation-samples',
      'At least one validation sample is required.',
    );
  }
  if (!Number.isSafeInteger(evidence.glitchCount) || evidence.glitchCount !== 0) {
    failure(failures, 'validation-glitch', 'Validation detected a perturbation glitch.');
  }
  if (!Number.isSafeInteger(evidence.domainExitCount) || evidence.domainExitCount !== 0) {
    failure(
      failures,
      'validation-domain-exit',
      'Validation samples left the proposed reference domain.',
    );
  }
  if (
    !Number.isFinite(evidence.maximumRelativeError)
    || evidence.maximumRelativeError < 0
    || !Number.isFinite(evidence.relativeErrorTolerance)
    || evidence.relativeErrorTolerance <= 0
    || evidence.maximumRelativeError > evidence.relativeErrorTolerance
  ) {
    failure(
      failures,
      'validation-error',
      'The measured relative error exceeds the validation tolerance.',
    );
  }
}

/** Validate an orbit and extract only immutable metadata for atlas storage. */
export function validateReferenceDomainCandidate(
  atlas: ReferenceAtlas,
  candidate: ReferenceDomainCandidate,
): ReferenceCandidateValidation {
  const failures: ReferenceValidationFailure[] = [];
  const target = candidate.target;
  const existing = getReferenceDomain(atlas, target.id);
  if (existing !== null) {
    failure(failures, 'duplicate-id', `Reference domain ${target.id} already exists.`);
  }
  const parent = target.parentDomainId === null
    ? null
    : getReferenceDomain(atlas, target.parentDomainId);
  if (target.parentDomainId !== null && parent === null) {
    failure(
      failures,
      'missing-parent',
      `Parent reference domain ${target.parentDomainId} does not exist.`,
    );
  }

  const requiredIterations = candidate.requiredIterations;
  if (!Number.isSafeInteger(requiredIterations) || requiredIterations <= 0) {
    failure(failures, 'invalid-iterations', 'requiredIterations must be a positive integer.');
  }
  const orbit = candidate.orbit;
  const metadata = orbit.metadata;
  if (orbit.centerExact === undefined) {
    failure(failures, 'missing-exact-center', 'The reference orbit has no exact center.');
  } else if (!sameCenter(orbit.centerExact, target.center)) {
    failure(failures, 'center-mismatch', 'The orbit center does not match the exact chart target.');
  }
  if (metadata?.centerRounded === true) {
    failure(
      failures,
      'center-rounded',
      'The fixed-point orbit rounded the exact chart center.',
    );
  }
  if (metadata?.termination === 'numeric-bound') {
    failure(failures, 'numeric-bound', 'The reference builder reached its numeric bound.');
  }
  if (orbit.completeIterations < requiredIterations) {
    failure(
      failures,
      'reference-exhausted',
      'The orbit does not contain every required recurrence iterate.',
    );
  }

  const packed = orbit.splitFloat32;
  if (packed === undefined || metadata === undefined) {
    failure(
      failures,
      'missing-packed-orbit',
      'A fixed-point metadata record and split-f32 samples are required.',
    );
  } else {
    const expectedComponents = (orbit.completeIterations + 1) * packed.componentsPerSample;
    if (
      packed.componentsPerSample !== 4
      || packed.valuesHiLo.length !== expectedComponents
      || packed.derivativesHiLo.length !== expectedComponents
    ) {
      failure(
        failures,
        'packed-length-mismatch',
        'Packed orbit arrays do not match completeIterations + 1.',
      );
    }
    if (metadata.guardBits < target.guardBits) {
      failure(
        failures,
        'insufficient-guard-bits',
        `The orbit has ${metadata.guardBits} guard bits; ${target.guardBits} are required.`,
      );
    }
    const requiredPrecision = precisionBitsForReferenceScale(
      target.targetScale,
      1,
      target.guardBits,
    );
    if (metadata.precisionBits < requiredPrecision) {
      failure(
        failures,
        'insufficient-precision',
        `The target needs ${requiredPrecision} bits; the orbit has ${metadata.precisionBits}.`,
      );
    }
  }
  validateEvidence(candidate.validation, failures);

  if (failures.length > 0 || metadata === undefined) {
    return Object.freeze({
      ok: false,
      sourceAtlasRevision: atlas.revision,
      domain: null,
      failures: Object.freeze(failures),
    });
  }

  const radius = positiveFinite(
    candidate.spatialRadiusAtEntryScale ?? DEFAULT_REFERENCE_DOMAIN_RADIUS,
    'spatialRadiusAtEntryScale',
  );
  const lineageNode = freezeLineageNode({
    domainId: target.id,
    center: target.center,
    entryScale: target.entryScale,
    targetScale: target.targetScale,
  });
  const lineage = Object.freeze([
    ...(parent?.lineage ?? []),
    lineageNode,
  ]);
  const domain = freezeDomain({
    id: target.id,
    parentDomainId: target.parentDomainId,
    rootDomainId: parent?.rootDomainId ?? target.id,
    depth: parent === null ? 0 : parent.depth + 1,
    lineage,
    center: target.center,
    entryScale: target.entryScale,
    targetScale: target.targetScale,
    targetStops: target.targetStops,
    spatialRadiusAtEntryScale: radius,
    orbit: {
      cacheKey: metadata.cacheKey,
      precisionBits: metadata.precisionBits,
      guardBits: metadata.guardBits,
      completeIterations: orbit.completeIterations,
      sampleCount: orbit.completeIterations + 1,
      escapeRadius: metadata.escapeRadius,
      termination: metadata.termination,
    },
    validation: candidate.validation,
  });
  return Object.freeze({
    ok: true,
    sourceAtlasRevision: atlas.revision,
    domain,
    failures: Object.freeze([]) as readonly [],
  });
}

/** Commit a previously validated domain without mutating either snapshot. */
export function commitReferenceDomain(
  atlas: ReferenceAtlas,
  validation: ReferenceCandidateValidation,
): ReferenceAtlas {
  if (!validation.ok) {
    throw new TypeError('Cannot commit a failed reference validation.');
  }
  if (validation.sourceAtlasRevision !== atlas.revision) {
    throw new Error('Reference validation is stale relative to the atlas revision.');
  }
  if (getReferenceDomain(atlas, validation.domain.id) !== null) {
    throw new Error(`Reference domain ${validation.domain.id} already exists.`);
  }
  if (
    validation.domain.parentDomainId !== null
    && getReferenceDomain(atlas, validation.domain.parentDomainId) === null
  ) {
    throw new Error('The validated parent is no longer present in the atlas.');
  }
  return freezeAtlas({
    revision: atlas.revision + 1,
    activeDomainId: validation.domain.id,
    domains: [...atlas.domains, validation.domain],
  });
}

export function activateReferenceDomain(
  atlas: ReferenceAtlas,
  domainId: string | null,
): ReferenceAtlas {
  if (domainId !== null && getReferenceDomain(atlas, domainId) === null) {
    throw new RangeError(`Reference domain ${domainId} does not exist.`);
  }
  if (atlas.activeDomainId === domainId) {
    return atlas;
  }
  return freezeAtlas({
    revision: atlas.revision + 1,
    activeDomainId: domainId,
    domains: atlas.domains,
  });
}

export function checkReferenceDomainExit(
  domain: ReferenceDomainMetadata,
  query: ReferenceDomainQuery,
): ReferenceDomainExitCheck {
  positiveInteger(query.requiredIterations, 'requiredIterations');
  const chartScale = normalizeBinaryScale(query.chartScale);
  const entryLog2 = binaryScaleLog2(domain.entryScale);
  const targetLog2 = binaryScaleLog2(domain.targetScale);
  const queryLog2 = binaryScaleLog2(chartScale);
  const center = freezeCenter(query.center);
  const realOffset = dyadicToLocalNumber(
    dyadicFromJSON(center.real),
    dyadicFromJSON(domain.center.real),
    domain.entryScale,
  );
  const imaginaryOffset = dyadicToLocalNumber(
    dyadicFromJSON(center.imaginary),
    dyadicFromJSON(domain.center.imaginary),
    domain.entryScale,
  );
  const normalizedRadius = Math.hypot(realOffset, imaginaryOffset);
  const reasons: ReferenceDomainExitReason[] = [];
  if (
    query.expectedRootDomainId !== undefined
    && query.expectedRootDomainId !== null
    && query.expectedRootDomainId !== domain.rootDomainId
  ) {
    reasons.push('lineage-exit');
  }
  if (queryLog2 > entryLog2 + Number.EPSILON * 8) {
    reasons.push('shallow-scale-exit');
  }
  if (queryLog2 < targetLog2 - Number.EPSILON * 8) {
    reasons.push('depth-domain-exit');
  }
  if (!Number.isFinite(normalizedRadius) || normalizedRadius > domain.spatialRadiusAtEntryScale) {
    reasons.push('spatial-domain-exit');
  }
  return Object.freeze({
    exited: reasons.length > 0,
    reasons: Object.freeze(reasons),
    normalizedOffset: Object.freeze([realOffset, imaginaryOffset]) as readonly [number, number],
    normalizedRadius,
  });
}

/** Same cancellation test used by the perturbation recurrence. */
export function checkPerturbationGlitch(
  observation: PerturbationGlitchObservation,
): PerturbationGlitchCheck {
  const threshold = observation.threshold ?? DEFAULT_REFERENCE_GLITCH_THRESHOLD;
  if (!Number.isFinite(threshold) || threshold < 0) {
    throw new RangeError('glitch threshold must be finite and non-negative');
  }
  if (
    !Number.isFinite(observation.referenceMagnitudeSquared)
    || observation.referenceMagnitudeSquared < 0
    || !Number.isFinite(observation.perturbedMagnitudeSquared)
    || observation.perturbedMagnitudeSquared < 0
  ) {
    return Object.freeze({
      glitch: true,
      reason: 'non-finite',
      ratio: Number.NaN,
      threshold,
    });
  }
  const ratio = observation.referenceMagnitudeSquared === 0
    ? Number.POSITIVE_INFINITY
    : observation.perturbedMagnitudeSquared / observation.referenceMagnitudeSquared;
  const glitch = observation.referenceMagnitudeSquared > 0 && ratio < threshold;
  return Object.freeze({
    glitch,
    reason: glitch ? 'cancellation' : 'none',
    ratio,
    threshold,
  });
}

export function checkReferenceUse(
  domain: ReferenceDomainMetadata,
  query: ReferenceDomainQuery,
  perturbation?: PerturbationGlitchObservation,
): ReferenceUseCheck {
  const domainExit = checkReferenceDomainExit(domain, query);
  if (domainExit.exited) {
    return Object.freeze({
      usable: false,
      reason: domainExit.reasons[0] ?? 'spatial-domain-exit',
      domainExit,
      glitch: null,
    });
  }
  if (query.requiredIterations > domain.orbit.completeIterations) {
    return Object.freeze({
      usable: false,
      reason: 'reference-exhausted',
      domainExit,
      glitch: null,
    });
  }
  const glitch = perturbation === undefined ? null : checkPerturbationGlitch(perturbation);
  if (glitch?.glitch === true) {
    return Object.freeze({
      usable: false,
      reason: 'perturbation-glitch',
      domainExit,
      glitch,
    });
  }
  return Object.freeze({ usable: true, reason: 'usable', domainExit, glitch });
}

/** Choose the deepest compatible exact-chart domain; no atlas mutation occurs. */
export function selectReferenceDomain(
  atlas: ReferenceAtlas,
  query: ReferenceDomainQuery,
): ReferenceAtlasSelection {
  const checks = atlas.domains.map((domain) => Object.freeze({
    domainId: domain.id,
    check: checkReferenceUse(domain, query),
  }));
  const usable = atlas.domains.filter((_domain, index) => checks[index]?.check.usable === true);
  usable.sort((first, second) => {
    if (first.depth !== second.depth) {
      return second.depth - first.depth;
    }
    return binaryScaleLog2(first.entryScale) - binaryScaleLog2(second.entryScale);
  });
  return Object.freeze({
    domain: usable[0] ?? null,
    checks: Object.freeze(checks),
  });
}

/** Select and activate the best domain, returning the original atlas if unchanged. */
export function adaptReferenceAtlas(
  atlas: ReferenceAtlas,
  query: ReferenceDomainQuery,
): { readonly atlas: ReferenceAtlas; readonly selection: ReferenceAtlasSelection } {
  const selection = selectReferenceDomain(atlas, query);
  return Object.freeze({
    atlas: activateReferenceDomain(atlas, selection.domain?.id ?? null),
    selection,
  });
}
