import type { ExhibitConfig, SceneId, Shape } from '../exhibit/types';
import type { CameraState } from '../state/types';

export interface SceneDefinition {
  readonly id: SceneId;
  readonly label: string;
  readonly description: string;
  readonly estimator: 'exact-distance' | 'distance-bound' | 'distance-estimate';
  readonly deep: boolean;
}

export interface ShapeControl {
  readonly key: 'power' | 'scale' | 'depth';
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly help: string;
}

export const SCENES: readonly SceneDefinition[] = [
  { id: 'mandelbulb', label: 'Mandelbulb', description: 'Repeat a spherical power rule. Change the power and predict how the shape changes.', estimator: 'distance-estimate', deep: true },
  { id: 'mandelbox', label: 'Mandelbox', description: 'Fold space into a box, apply a sphere fold, then scale and repeat.', estimator: 'distance-estimate', deep: false },
  { id: 'menger', label: 'Menger sponge', description: 'Divide a cube into 27 pieces and keep 20. How much volume survives each level?', estimator: 'distance-bound', deep: false },
  { id: 'sierpinski', label: 'Sierpiński tetrahedron', description: 'Keep four half-size corner tetrahedra. Each level halves the remaining volume.', estimator: 'distance-bound', deep: false },
  { id: 'sphere', label: 'Sphere · distance lesson', description: 'An exact distance gives a provably empty ball around each point outside this sphere.', estimator: 'exact-distance', deep: false },
];

export function getScene(kind: SceneId): SceneDefinition {
  return SCENES.find((scene) => scene.id === kind) ?? SCENES[0]!;
}

export function shapeControl(shape: Shape): ShapeControl | null {
  switch (shape.kind) {
    case 'mandelbulb': return { key: 'power', label: 'Power', min: 2, max: 16, step: 1, help: 'The exponent in the repeated spherical power rule.' };
    case 'mandelbox': return { key: 'scale', label: 'Fold scale', min: -2.5, max: -1.5, step: 0.05, help: 'Scale applied after each box and sphere fold. Fold radii stay fixed.' };
    case 'menger': return { key: 'depth', label: 'Construction depth', min: 0, max: 6, step: 1, help: 'Each level keeps 20 of 27 cubes. This defines a finite solid.' };
    case 'sierpinski': return { key: 'depth', label: 'Construction depth', min: 0, max: 8, step: 1, help: 'Each level keeps four half-size tetrahedra. This defines a finite solid.' };
    case 'sphere': return null;
  }
}

export function shapeId(shape: Shape): number {
  return { mandelbulb: 0, mandelbox: 1, menger: 2, sierpinski: 3, sphere: 4 }[shape.kind];
}

export function shapeParameter(shape: Shape): number {
  switch (shape.kind) {
    case 'mandelbulb': return Math.round(clamp(shape.power, 2, 16));
    case 'mandelbox': return clamp(shape.scale, -2.5, -1.5);
    case 'menger': return Math.round(clamp(shape.depth, 0, 6));
    case 'sierpinski': return Math.round(clamp(shape.depth, 0, 8));
    case 'sphere': return 1;
  }
}

/** Conservative enclosure radius in the field's world-coordinate units. */
export function shapeBounds(shape: Shape): number {
  switch (shape.kind) {
    case 'mandelbulb': return 2.15;
    case 'mandelbox': return 2 * Math.sqrt(3);
    case 'menger':
    case 'sierpinski': return Math.sqrt(3);
    case 'sphere': return 1;
  }
}

export const sceneBounds = shapeBounds;

export function homeCamera(shape: Shape): CameraState {
  const distance = shape.kind === 'mandelbox' ? 7.8 : shape.kind === 'mandelbulb' ? 3.4 : 4.5;
  return { pivot: [0, 0, 0], yawDegrees: 35, pitchDegrees: 18, log2Distance: Math.log2(distance), movementRate: 0.8 };
}

export function createConfig(kind: SceneId = 'mandelbulb'): ExhibitConfig {
  const shapes: Record<SceneId, Shape> = {
    mandelbulb: { kind: 'mandelbulb', power: 8 },
    mandelbox: { kind: 'mandelbox', scale: -2 },
    menger: { kind: 'menger', depth: 3 },
    sierpinski: { kind: 'sierpinski', depth: 5 },
    sphere: { kind: 'sphere' },
  };
  return {
    shape: shapes[kind], optimise: true, epsilon: 0.0005, iterations: 48,
    marchSteps: 192, stepFraction: 0.65, bounces: 4, roughness: 0.5,
    exposure: 1, lightIntensity: 3, environmentIntensity: 0.4,
    palette: ['#253646', '#67b7b0', '#efbe7d'], colourMode: 'beauty',
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
}
