import type {
  BinaryScale,
  DyadicJSON,
  LandscapeChart,
  SceneState,
} from './types';

export const DEFAULT_SCENE: SceneState = {
  kind: 'mandelbulb',
  wheelBehavior: 'shrink-explorer',
  explorerScale: { octave: 0, fraction: 0 },
  focusScale: { octave: 0, fraction: 0 },
  lightingMode: 'geological-studio',
  labView: 'beauty',
  denoiserEnabled: true,
  compositionGuide: 'none',
  landscape: {
    focusReal: { coefficient: '-743643887037151', exponent2: -50 },
    focusImaginary: { coefficient: '131825904205330', exponent2: -50 },
    focusWorld: [0, 0, 0],
    coordinateScale: { octave: -1, fraction: 0 },
    qNear: -8,
    qFar: 3,
    heightAmplitude: 1.25,
  },
};

const SCALE_FRACTION_LIMIT = 0.5;

export function normalizeBinaryScale(
  candidate: Partial<BinaryScale> | undefined,
  fallback: BinaryScale = { octave: 0, fraction: 0 },
): BinaryScale {
  const candidateOctave = candidate?.octave;
  const candidateFraction = candidate?.fraction;
  let octave = typeof candidateOctave === 'number' && Number.isSafeInteger(candidateOctave)
    ? candidateOctave
    : fallback.octave;
  let fraction = typeof candidateFraction === 'number' && Number.isFinite(candidateFraction)
    ? candidateFraction
    : fallback.fraction;
  const carry = Math.floor(fraction + SCALE_FRACTION_LIMIT);
  octave += carry;
  fraction -= carry;
  return {
    octave: Math.max(-1_000_000, Math.min(1_000_000, octave)),
    fraction: Math.max(-SCALE_FRACTION_LIMIT, Math.min(SCALE_FRACTION_LIMIT, fraction)),
  };
}

export function addScaleOctaves(scale: BinaryScale, delta: number): BinaryScale {
  return normalizeBinaryScale({
    octave: scale.octave,
    fraction: scale.fraction + (Number.isFinite(delta) ? delta : 0),
  }, scale);
}

/** Safe only for a local shader multiplier; the exact octave remains available separately. */
export function binaryScaleMantissa(scale: BinaryScale): number {
  return 2 ** normalizeBinaryScale(scale).fraction;
}

export function binaryScaleLog2(scale: BinaryScale): number {
  const normalized = normalizeBinaryScale(scale);
  return normalized.octave + normalized.fraction;
}

export function binaryScaleApproximate(scale: BinaryScale): number {
  const normalized = normalizeBinaryScale(scale);
  return 2 ** Math.max(-1_074, Math.min(1_023, normalized.octave + normalized.fraction));
}

export function normalizeDyadic(value: DyadicJSON, fallback: DyadicJSON): DyadicJSON {
  try {
    let coefficient = BigInt(value.coefficient);
    let exponent2 = Number.isSafeInteger(value.exponent2) ? value.exponent2 : fallback.exponent2;
    if (coefficient === 0n) {
      return { coefficient: '0', exponent2: 0 };
    }
    while ((coefficient & 1n) === 0n) {
      coefficient >>= 1n;
      exponent2 += 1;
    }
    return { coefficient: coefficient.toString(), exponent2 };
  } catch {
    return { ...fallback };
  }
}

function cloneLandscape(chart: LandscapeChart): LandscapeChart {
  return {
    focusReal: { ...chart.focusReal },
    focusImaginary: { ...chart.focusImaginary },
    focusWorld: [...chart.focusWorld],
    coordinateScale: { ...chart.coordinateScale },
    qNear: chart.qNear,
    qFar: chart.qFar,
    heightAmplitude: chart.heightAmplitude,
  };
}

export function cloneScene(scene: SceneState): SceneState {
  return {
    ...scene,
    explorerScale: { ...scene.explorerScale },
    focusScale: { ...scene.focusScale },
    landscape: cloneLandscape(scene.landscape),
  };
}

export function sanitizeScene(
  candidate: Partial<SceneState>,
  fallback: SceneState = DEFAULT_SCENE,
): SceneState {
  const landscapeCandidate = candidate.landscape ?? fallback.landscape;
  const qNear = Number.isFinite(landscapeCandidate.qNear)
    ? Math.max(-64, Math.min(0, landscapeCandidate.qNear))
    : fallback.landscape.qNear;
  const qFar = Number.isFinite(landscapeCandidate.qFar)
    ? Math.max(qNear + 0.25, Math.min(32, landscapeCandidate.qFar))
    : fallback.landscape.qFar;
  const heightAmplitude = Number.isFinite(landscapeCandidate.heightAmplitude)
    ? Math.max(0.05, Math.min(8, landscapeCandidate.heightAmplitude))
    : fallback.landscape.heightAmplitude;

  return {
    kind: candidate.kind === 'mandelbrot-landscape' ? candidate.kind : candidate.kind === 'mandelbulb' ? candidate.kind : fallback.kind,
    wheelBehavior: candidate.wheelBehavior === 'magnify-focus' ? candidate.wheelBehavior : candidate.wheelBehavior === 'shrink-explorer' ? candidate.wheelBehavior : fallback.wheelBehavior,
    explorerScale: normalizeBinaryScale(candidate.explorerScale, fallback.explorerScale),
    focusScale: normalizeBinaryScale(candidate.focusScale, fallback.focusScale),
    lightingMode: candidate.lightingMode === 'cave-headlamp' ? candidate.lightingMode : candidate.lightingMode === 'geological-studio' ? candidate.lightingMode : fallback.lightingMode,
    labView: candidate.labView ?? fallback.labView,
    denoiserEnabled: candidate.denoiserEnabled ?? fallback.denoiserEnabled,
    compositionGuide: candidate.compositionGuide ?? fallback.compositionGuide,
    landscape: {
      focusReal: normalizeDyadic(landscapeCandidate.focusReal, fallback.landscape.focusReal),
      focusImaginary: normalizeDyadic(landscapeCandidate.focusImaginary, fallback.landscape.focusImaginary),
      focusWorld: landscapeCandidate.focusWorld.map((value, index) =>
        Number.isFinite(value) ? value : fallback.landscape.focusWorld[index] ?? 0,
      ) as [number, number, number],
      coordinateScale: normalizeBinaryScale(
        landscapeCandidate.coordinateScale,
        fallback.landscape.coordinateScale,
      ),
      qNear,
      qFar,
      heightAmplitude,
    },
  };
}

export function sceneStatesEqual(first: SceneState, second: SceneState): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}
