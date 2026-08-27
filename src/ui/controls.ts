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

function samples(value: number): string {
  return `${integer.format(value)} spp`;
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
    summary: 'Adjust the spherical power map and the detail retained by the escape orbit.',
    includesPalette: true,
    controls: [
      {
        key: 'power',
        label: 'Power',
        help: 'Exponent n in the spherical map P\u2099.',
        step: 0.1,
        format: (value) => number.format(value),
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
    summary: 'Position a finite sun and balance it against environment illumination.',
    controls: [
      {
        key: 'sunAzimuth',
        label: 'Sun azimuth',
        help: 'Horizontal direction of the sun around the fractal.',
        step: 1,
        format: degrees,
      },
      {
        key: 'sunElevation',
        label: 'Sun elevation',
        help: 'Height of the sun above the horizon.',
        step: 1,
        format: degrees,
      },
      {
        key: 'sunAngularRadius',
        label: 'Sun radius',
        help: 'Angular radius of the sampled light; larger values soften shadows.',
        step: 0.05,
        format: degrees,
      },
      {
        key: 'sunIntensity',
        label: 'Sun intensity',
        help: 'Radiance scale of direct sunlight.',
        step: 0.1,
        format: (value) => number.format(value),
      },
      {
        key: 'skyIntensity',
        label: 'Sky intensity',
        help: 'Radiance scale of the surrounding environment.',
        step: 0.05,
        format: (value) => number.format(value),
      },
    ],
  },
  {
    id: 'path-tracing',
    title: 'Path tracing',
    summary: 'Trade render time for deeper light transport and cleaner convergence.',
    controls: [
      {
        key: 'maxBounces',
        label: 'Surface bounces',
        help: 'Maximum number of diffuse surface interactions per camera path.',
        step: 1,
        format: (value) => integer.format(value),
      },
      {
        key: 'maxSamples',
        label: 'Sample limit',
        help: 'Maximum progressive samples accumulated per pixel.',
        step: 1,
        format: samples,
      },
    ],
  },
  {
    id: 'optics',
    title: 'Optics',
    summary: 'Control the virtual camera lens and the final display exposure.',
    controls: [
      {
        key: 'fovDegrees',
        label: 'Field of view',
        help: 'Vertical angular extent of the camera view.',
        step: 0.5,
        format: degrees,
      },
      {
        key: 'aperture',
        label: 'Aperture',
        help: 'Thin-lens radius; zero produces a pinhole camera.',
        step: 0.001,
        format: fixed(3),
      },
      {
        key: 'focalDistance',
        label: 'Focus distance',
        help: 'Distance from the camera to the sharp focal plane.',
        step: 0.1,
        format: (value) => number.format(value),
      },
      {
        key: 'exposure',
        label: 'Exposure',
        help: 'Brightness applied during tone mapping without restarting accumulation.',
        step: 0.05,
        format: (value) => `${number.format(value)}\u00d7`,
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
