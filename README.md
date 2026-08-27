# Mandelbulb — From Iteration to Light

An interactive WebGPU exhibit that follows one implicit fractal through three mathematical stages: the Mandelbulb recurrence, exterior distance estimation with sphere tracing, and Monte Carlo path tracing.

![Classic Mandelbulb preset rendered by the demo](poster/hero.png)

The repository also contains a print-ready, three-column A1 landscape poster. Each column is a distinct topic:

1. Spherical power maps and escape-time dynamics of the Mandelbulb
2. Exterior distance estimation and sphere tracing of implicit surfaces
3. Monte Carlo path tracing of the rendering equation

The compiled poster is available at [poster/mandelbulb-poster.pdf](poster/mandelbulb-poster.pdf), with its editable LaTeX source at [poster/main.tex](poster/main.tex).

## Run the interactive exhibit

Requirements:

- Node.js 22.13 or newer
- npm
- A browser and GPU driver that expose WebGPU

```bash
npm ci
npm run dev
```

Open the local URL printed by Vite. For a production build:

```bash
npm run build
npm run preview
```

WebGPU generally requires a secure context when the production build is deployed; `localhost` is accepted for local development.

## Interaction

- Left drag: orbit
- Right or middle drag: pan
- Mouse wheel: dolly
- `W A S D`: move in the camera plane
- `Q` / `E`: move down / up
- Hold `Shift`: move faster
- `R`: reset the camera

The control panel exposes the power and escape-orbit depth, orbit-trap palette, finite sun, path depth and sample limit, thin-lens optics, and advanced sphere-tracing tolerances. Classic, Ember, and Abyss replace the complete scene and camera state; editing an individual parameter creates a custom state.

`Save PNG` exports the current tone-mapped render at its internal render resolution. Export waits for a complete progressive sampling phase, so a newly reset image is not saved with an unfilled checkerboard pattern.

## Rendering model

During camera or structural parameter interaction, the app enters **flight mode**: one lighting bounce, a coarser hit tolerance, a pinhole lens, and an adaptive `40% / 50% / 67%` internal scale. After 150 ms without interaction it returns to **convergence mode**, restores the requested settings, and progressively averages samples up to the selected limit. Settled rendering is capped at 1920 × 1080 pixels.

The renderer uses an 8 × 8 WGSL compute pipeline. It evaluates a robust Mandelbulb exterior distance estimate, marches rays through the implicit field, reconstructs normals with tetrahedral finite differences, samples a finite-angle sun and diffuse bounce directions, performs Russian roulette on longer paths, and presents the HDR mean through an ACES-style tone map and sRGB transfer function.

The Mandelbulb estimate is not an exact signed-distance function or a proven lower bound. The march-safety control reduces overshoot risk but cannot provide the guarantees of sphere tracing an exact SDF; this distinction is also made explicit on the poster.

## Validation

```bash
npm run check
npm run test:e2e:install   # once, if Playwright Chromium is not installed
npm run test:e2e
```

`npm run check` runs ESLint, 29 unit tests, strict TypeScript checking, and the production build. The Playwright test launches Chromium with WebGPU enabled and verifies live accumulation, telemetry, preset and control updates, non-destructive exposure changes, and PNG download integrity.

Other useful scripts:

- `npm run test:watch` — run unit tests in watch mode
- `npm run lint` — lint TypeScript and configuration files
- `npm run poster` — compile the poster
- `npm run poster:check` — validate page count, A1 dimensions, embedded fonts, and layout warnings

## Build the poster

The poster requires LuaLaTeX, `latexmk`, and the LaTeX packages used in `poster/main.tex`, including `beamerposter`, `fontspec`, `unicode-math`, TikZ, and `qrcode`.

```bash
npm run poster
npm run poster:check
```

The committed `poster/hero.png` is a 1920 × 600 Classic-preset PNG exported by the demo after 257 accumulated samples. Replacing that file and rebuilding updates the hero figure in the PDF.

## Source layout

- `src/shaders/` — WGSL distance estimation, ray marching, path tracing, accumulation, presentation, and capture
- `src/renderer/` — WebGPU device, pipeline, resource, scheduling, and PNG-readback layer
- `src/state/` — presets, settings validation, invalidation rules, render modes, and resolution policy
- `src/camera/` — Z-up camera mathematics and pointer/keyboard navigation
- `src/ui/` — framework-free accessible controls, overlays, and telemetry
- `poster/` — three-column LaTeX poster, generated hero, and compiled PDF
- `tests/` — real-browser WebGPU integration test
