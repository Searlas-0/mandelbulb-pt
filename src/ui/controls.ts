import { SETTING_LIMITS } from '../state';
import type { NumericSettingKey } from '../state';

export interface NumericControlDefinition {
  key: NumericSettingKey;
  label: string;
  help: string;
  step: number;
  format: (value: number) => string;
}

export interface ControlSectionDefinition {
  id: string;
  title: string;
  summary: string;
  controls: readonly NumericControlDefinition[];
  includesPalette?: boolean;
}

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

function fixed(digits: number, suffix = ''): (value: number) => string {
  return (value) => `${value.toFixed(digits)}${suffix}`;
}

function degrees(value: number): string {
  return `${number.format(value)}\u00b0`;
}

function epsilon(value: number): string {
  if (value < 0.001) {
    const [coefficient = '', exponent = ''] = value.toExponential(1).split('e');
    const superscript = exponent
      .replace('-', '\u207b')
      .replaceAll('0', '\u2070')
      .replaceAll('1', '\u00b9')
      .replaceAll('2', '\u00b2')
      .replaceAll('3', '\u00b3')
      .replaceAll('4', '\u2074')
      .replaceAll('5', '\u2075')
      .replaceAll('6', '\u2076')
      .replaceAll('7', '\u2077')
      .replaceAll('8', '\u2078')
      .replaceAll('9', '\u2079');
    return `${coefficient} \u00d7 10${superscript}`;
  }

  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

export const CONTROL_SECTIONS: readonly ControlSectionDefinition[] = [
  {
    id: 'shape',
    title: 'Shape',
    summary: 'Adjust the canonical spherical power map and the detail retained by the escape orbit.',
    includesPalette: true,
    controls: [
      {
        key: 'power',
        label: 'Power',
        help: 'Integer exponent n in the canonical polar-angle power map P\u2099.',
        step: 1,
        format: (value) => integer.format(value),
      },
      {
        key: 'maxIterations',
        label: 'Orbit iterations',
        help: 'Maximum recurrence depth used by the distance estimate.',
        step: 1,
        format: (value) => integer.format(value),
      },
      {
        key: 'palettePhase',
        label: 'Palette phase',
        help: 'Offsets orbit-trap colour bands across the surface.',
        step: 0.01,
        format: fixed(2),
      },
    ],
  },
  {
    id: 'lighting',
    title: 'Lighting',
    summary: 'Balance a broad, camera-relative view light with neutral fill and restrained crevice contrast.',
    controls: [
      {
        key: 'viewLightIntensity',
        label: 'View light',
        help: 'Intensity of the broad hemisphere behind the camera; it follows the view to keep the subject legible.',
        step: 0.1,
        format: (value) => number.format(value),
      },
      {
        key: 'creviceStrength',
        label: 'Crevice contrast',
        help: 'Retains a small amount of indirect occlusion in folds without casting a hard shadow.',
        step: 0.01,
        format: (value) => number.format(value),
      },
      {
        key: 'environmentIntensity',
        label: 'Environment',
        help: 'Neutral illumination arriving from the rest of the surrounding sphere.',
        step: 0.05,
        format: (value) => number.format(value),
      },
      {
        key: 'roughness',
        label: 'Mineral roughness',
        help: 'GGX microsurface roughness. Higher values broaden reflections without flattening the orbit pigment.',
        step: 0.01,
        format: fixed(2),
      },
      {
        key: 'specularF0',
        label: 'Dielectric F₀',
        help: 'Normal-incidence Fresnel reflectance of the physical surface, independent of pigment colour.',
        step: 0.005,
        format: fixed(3),
      },
      {
        key: 'domeAngularRadius',
        label: 'Dome size',
        help: 'Angular radius of the soft camera-following emitter. A larger source produces gentler occlusion.',
        step: 1,
        format: degrees,
      },
    ],
  },
  {
    id: 'path-tracing',
    title: 'Path tracing',
    summary: 'Choose the depth of indirect light transport. Samples continue accumulating without a fixed cap while the camera is still.',
    controls: [
      {
        key: 'maxBounces',
        label: 'Surface bounces',
        help: 'Maximum number of diffuse surface interactions per camera path.',
        step: 1,
        format: (value) => integer.format(value),
      },
      {
        key: 'denoiseStrength',
        label: 'Clean-view denoise',
        help: 'Edge-aware spatial filtering applied only to the clean view; Raw Lab remains untouched.',
        step: 0.01,
        format: fixed(2),
      },
    ],
  },
  {
    id: 'optics',
    title: 'Optics',
    summary: 'Control the camera field of view and the final display exposure.',
    controls: [
      {
        key: 'fovDegrees',
        label: 'Field of view',
        help: 'Vertical angular extent of the camera view.',
        step: 0.5,
        format: degrees,
      },
      {
        key: 'exposure',
        label: 'Exposure',
        help: 'Brightness applied during tone mapping without restarting accumulation.',
        step: 0.05,
        format: (value) => `${number.format(value)}\u00d7`,
      },
      {
        key: 'aperture',
        label: 'Aperture',
        help: 'Optional thin-lens depth of field. Zero keeps the mathematically sharp pinhole camera.',
        step: 0.001,
        format: fixed(3),
      },
    ],
  },
];

export const ADVANCED_CONTROLS: readonly NumericControlDefinition[] = [
  {
    key: 'bailout',
    label: 'Bailout radius',
    help: 'Orbit radius at which a point is considered to have escaped.',
    step: 0.5,
    format: (value) => number.format(value),
  },
  {
    key: 'hitEpsilon',
    label: 'Hit tolerance',
    help: 'Distance threshold used to accept a sphere-tracing surface hit.',
    step: 0.00001,
    format: epsilon,
  },
  {
    key: 'marchSafety',
    label: 'March safety',
    help: 'Conservative fraction of each estimated distance used as the next step.',
    step: 0.01,
    format: fixed(2),
  },
  {
    key: 'maxSteps',
    label: 'March steps',
    help: 'Maximum sphere-tracing steps allowed for a primary camera ray.',
    step: 1,
    format: (value) => integer.format(value),
  },
];

export function controlRange(control: NumericControlDefinition): {
  min: number;
  max: number;
} {
  return SETTING_LIMITS[control.key];
}
