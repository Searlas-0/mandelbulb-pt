import { getCameraPose } from '../camera/math';
import type { RenderInput, ResolvedRenderPolicy } from '../exhibit/types';
import { computePrecisionPolicy } from './precision';

export const FIELD_OF_VIEW = 42;
export function resolvePolicy(input: RenderInput, deepAvailable: boolean): ResolvedRenderPolicy {
  const pose = getCameraPose(input.camera);
  const config = input.config;
  const depth = Math.max(1e-20, Math.min(pose.distance, input.projectionDistance ?? pose.distance));
  const precision = computePrecisionPolicy({ pivot: input.camera.pivot, distance: depth,
    coordinateScale: pose.distance, renderHeight: input.height, fovDegrees: FIELD_OF_VIEW,
    deepAvailable: input.deep && deepAvailable && config.shape.kind === 'mandelbulb' });
  const detail = Math.max(0, Math.ceil(Math.log2(Math.max(1, config.epsilon / precision.pixelWorldSize))));
  const automatic = config.optimise;
  const tier = config.shape.kind !== 'mandelbulb' && precision.tier === 'deep-unavailable'
    ? 'limit' : precision.tier;
  return {
    iterations: automatic ? (input.moving ? 48 : Math.min(256, 128 + detail * 4)) : Math.round(config.iterations),
    marchSteps: automatic ? (input.moving ? 160 : 512) : Math.round(config.marchSteps),
    stepFraction: automatic ? (input.moving ? 0.65 : 0.45) : config.stepFraction,
    epsilon: Math.max(precision.precisionFloorWorld, automatic
      ? Math.min(config.epsilon, precision.pixelWorldSize * 0.25) : config.epsilon),
    automatic,
    precision: tier as ResolvedRenderPolicy['precision'],
    precisionFloor: precision.precisionFloorWorld,
    bounces: input.moving ? 1 : config.bounces,
  };
}
