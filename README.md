# Mandelbulb — From Iteration to Light

An interactive WebGPU exhibit that follows one implicit fractal through three mathematical stages: the Mandelbulb recurrence, exterior distance estimation with sphere tracing, and Monte Carlo path tracing.

![Classic Mandelbulb preset rendered by the demo](poster/hero.png)

The repository also contains a print-ready, three-column A1 landscape poster. Each column is a distinct topic:

1. Integer spherical power dynamics and compensated high–low coordinates
2. Exterior distance estimation, screen-space sphere tracing, and visible geometry
3. Camera-dome illumination and Monte Carlo path tracing of the rendering equation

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

- Click the viewport: enter pointer lock
- Mouse movement while locked: look around
- Right or middle drag: pan
- Mouse wheel: logarithmic dolly toward the latest center-surface hit
- `W A S D`: move in the camera plane
- `Q` / `E`: move down / up
- Hold `Shift`: move faster
- `F`: freeze or unfreeze the camera while samples continue accumulating
- `R`: reset the camera
- Gamepad: left stick moves, right stick looks, triggers dolly, bumpers move vertically, and `A` toggles freeze

The gamepad response uses a radial `0.12` deadzone, cubic shaping, and approximately 120 ms of smoothing. Classic, Ember, and Abyss replace the complete scene and camera state; editing an individual parameter creates a custom state.

The controls expose the integer Mandelbulb power, escape-orbit depth, orbit-trap palette, path depth, lens field of view, exposure, and advanced marching tolerances. Lighting is deliberately easy to read: a broad neutral hemisphere sits behind the camera and follows the view, neutral environment light fills the rest of the sphere, and a restrained indirect term preserves crevice structure without hard cast shadows.

`Save PNG` exports the current tone-mapped render at its internal render resolution. Export waits for a full geometry pass and a complete four-phase indirect sample, so it never saves an unfilled checkerboard.

## Animation studio

The Animation Studio can record up to 30 seconds of canonical camera states or generate a procedural zoom, orbit, or view-relative pan. Procedural zooms and pans use quintic minimum-jerk timing; orbits use constant angular velocity. Every path is resampled at exactly 30 fps.

Offline WebM rendering is deterministic and independent of live viewport quality. It offers 1080p, 1440p, and 4K output with these presets:

| Quality | Samples per pixel | Bounces | DE iterations | March steps |
| --- | ---: | ---: | ---: | ---: |
| Draft | 64 | 2 | 128 | 384 |
| Final | 256 | 3 | 256 | 512 |
| Ultra | 1024 | 3 | 256 | 512 |

Frames are rendered in fixed 512 × 512 GPU tiles, encoded as VP9 WebM when supported with VP8 fallback, and shown in a looping inline player with a download link. Rendering can be cancelled between batches. High resolutions and quality levels are intentionally expensive; the progress display reports both frame and within-frame tile progress.

## Rendering model

During camera or structural interaction, the app enters **flight mode** with cheaper orbit and march limits and an adaptive `40% / 50% / 67%` internal scale. After 150 ms without interaction it returns to **convergence mode**. Settled rendering is capped at a 2560 × 1440 pixel budget.

Convergence is split into two stages. First, one deterministic full-resolution pass computes only the first surface visible at each camera pixel and stores a compact G-buffer. That sharp geometry is retained while lighting or palette parameters change. Subsequent passes start indirect paths from the cached visible hits in a 2 × 2 phase pattern; they do not repeatedly path trace primary camera rays or attempt to materialize the complete fractal. The running mean has no user or scheduler sample cap and continues for as long as the camera and radiance inputs remain unchanged.

Hit and normal tolerances track the projected world-space pixel footprint. As the camera approaches a surface, settled rendering raises the orbit budget toward 256 iterations and the primary march budget toward 512 steps. This lets geometry resolution improve with the displayed scale rather than remaining fixed at the initial view.

For deep views, the CPU sends the orbit pivot as a high–low pair and the WGSL recurrence uses compensated double-single addition and multiplication with integer repeated-squaring power maps. A startup GPU self-test enables this path only when it behaves correctly. Telemetry exposes geometry status, active precision tier, effective epsilon, pixel footprint, and magnification. Navigation stops at a conservative precision-derived limit instead of silently repeating or inventing detail.

The renderer uses 8 × 8 WGSL compute workgroups, tetrahedral normal differences, cosine-weighted diffuse directions, an explicit one-to-three-interaction path-depth limit, an ACES-style tone map, and sRGB transfer.

The Mandelbulb estimate is not an exact signed-distance function or a proven lower bound. The march-safety control reduces overshoot risk but cannot provide the guarantees of sphere tracing an exact SDF; this distinction is also made explicit on the poster.

## Validation

```bash
npm run check
npm run test:e2e:install   # once, if Playwright Chromium is not installed
npm run test:e2e
```

`npm run check` runs ESLint, 65 unit tests, strict TypeScript checking, and the production build. The Playwright test launches Chromium with WebGPU enabled and verifies full-detail uncapped accumulation, precision telemetry, camera freeze, path recording, preset and control updates, non-destructive exposure changes, and PNG download integrity.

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

The committed `poster/hero.png` is a 1920 × 600 Classic-preset PNG exported by the current cached-geometry renderer after 64 complete indirect samples. Replacing that file and rebuilding updates the hero figure in the PDF.

## Source layout

- `src/shaders/` — WGSL distance estimation, ray marching, path tracing, accumulation, presentation, and capture
- `src/renderer/` — WebGPU device, pipeline, resource, scheduling, and PNG-readback layer
- `src/state/` — presets, settings validation, invalidation rules, render modes, and resolution policy
- `src/camera/` — Z-up camera mathematics and pointer/keyboard navigation
- `src/animation/` — versioned camera paths, recording, fixed-rate resampling, and procedural shots
- `src/offline/` — quality presets, 512-pixel tiling, cancellation, and Mediabunny WebM encoding
- `src/ui/` — framework-free accessible controls, overlays, and telemetry
- `poster/` — three-column LaTeX poster, generated hero, and compiled PDF
- `tests/` — real-browser WebGPU integration test
