import { cloneCamera } from '../camera/math';
import type { CameraState } from '../state/types';

/** Analytic motion has no integration drift and always stays at the safe home radius. */
export function cinematicCamera(home: CameraState, elapsedSeconds: number): CameraState {
  const time = Math.max(0, elapsedSeconds);
  return {
    ...cloneCamera(home),
    yawDegrees: home.yawDegrees + time * 6,
    pitchDegrees: home.pitchDegrees + 8 * Math.sin(time * Math.PI / 60),
  };
}
