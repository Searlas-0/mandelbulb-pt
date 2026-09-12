export type Vec3 = [number, number, number];

export interface CameraState {
  /** Virtual look target in scene coordinates; free look moves it to keep the camera position fixed. */
  pivot: Vec3;
  /** Azimuth of the target-to-camera direction in the Z-up frame. */
  yawDegrees: number;
  /** Elevation of the target-to-camera direction in the Z-up frame. */
  pitchDegrees: number;
  /** Base-two logarithm of the camera-to-pivot distance. */
  log2Distance: number;
  /** Absolute world units travelled per second before proximity braking. */
  movementRate: number;
}
