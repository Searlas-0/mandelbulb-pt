import type { ExhibitConfig, Shape } from './types';

export const EPSILON_STEPS = Array.from({ length: 14 }, (_, index) =>
  [1, 2, 5].map(value => value * 10 ** (index - 15)),
).flat().filter(value => value <= 0.010000001);

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function normalizeShape(shape: Shape): Shape {
  switch (shape.kind) {
    case 'mandelbulb': return { kind: shape.kind, power: Math.round(clamp(shape.power, 2, 16, 8)) };
    case 'mandelbox': return { kind: shape.kind, scale: clamp(shape.scale, -2.5, -1.5, -2) };
    case 'menger': return { kind: shape.kind, depth: Math.round(clamp(shape.depth, 0, 6, 3)) };
    case 'sierpinski': return { kind: shape.kind, depth: Math.round(clamp(shape.depth, 0, 8, 5)) };
    case 'sphere': return { kind: 'sphere' };
  }
}

export function updateConfig(config: ExhibitConfig, patch: Partial<ExhibitConfig>): ExhibitConfig {
  const next = { ...structuredClone(config), ...patch };
  next.shape = normalizeShape(next.shape);
  next.epsilon = clamp(next.epsilon, 1e-15, 0.01, config.epsilon);
  next.iterations = Math.round(clamp(next.iterations, 4, 256, config.iterations));
  next.marchSteps = Math.round(clamp(next.marchSteps, 32, 768, config.marchSteps));
  next.stepFraction = clamp(next.stepFraction, 0.1, 1, config.stepFraction);
  next.bounces = Math.round(clamp(next.bounces, 1, 8, config.bounces));
  next.roughness = clamp(next.roughness, 0.05, 1, config.roughness);
  next.exposure = clamp(next.exposure, 0.05, 8, config.exposure);
  next.lightIntensity = clamp(next.lightIntensity, 0, 8, config.lightIntensity);
  next.environmentIntensity = clamp(next.environmentIntensity, 0, 3, config.environmentIntensity);
  return next;
}

export function adjustShape(shape: Shape, direction: number): Shape {
  switch (shape.kind) {
    case 'mandelbulb': return normalizeShape({ ...shape, power: shape.power + direction });
    case 'mandelbox': return normalizeShape({ ...shape, scale: Math.round((shape.scale + direction * 0.05) * 100) / 100 });
    case 'menger': case 'sierpinski': return normalizeShape({ ...shape, depth: shape.depth + direction });
    default: return shape;
  }
}

export function adjustEpsilon(value: number, direction: number): number {
  const index = EPSILON_STEPS.reduce((nearest, candidate, i) =>
    Math.abs(Math.log(candidate / value)) < Math.abs(Math.log(EPSILON_STEPS[nearest]! / value)) ? i : nearest, 0);
  return EPSILON_STEPS[Math.max(0, Math.min(EPSILON_STEPS.length - 1, index + direction))]!;
}
