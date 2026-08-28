# Mandelbulb — From Iteration to Light

An interactive WebGPU exhibit for exploring two implicit fractal scenes and seeing how distance estimation, ray marching, and Monte Carlo light transport fit together.

![Classic Mandelbulb preset rendered by the demo](poster/hero.png)

The live application has two scenes:

- **Mandelbulb** — a three-dimensional escape-time fractal rendered directly from its exterior distance estimate.
- **Mandelbrot landscape** — a navigable height field derived from the complex quadratic map. It is a mathematical visualization of the exterior distance estimate, not a claim that the Mandelbrot set is literally a 3D surface.

While the camera is moving, a deterministic marcher prioritizes sharp geometry and responsive navigation. When movement stops, the application keeps that sharp result and progressively replaces its lighting with an uncapped path-traced estimate. The repository also contains a LaTeX A1 poster explaining the mathematics.

## Quick start

Requirements:

- Node.js 22.13 or newer; the repository's [`.nvmrc`](.nvmrc) currently selects Node 22.23.1
- npm
- A browser and GPU driver with WebGPU support

On WSL, Linux, or macOS with `nvm` installed:

```bash
git clone https://github.com/Searlas-0/mandelbulb-pt.git
cd mandelbulb-pt
nvm install
nvm use
node --version
npm ci
npm run dev
```

Open the local URL printed by Vite. If `nvm` is not available, install Node.js 22 with the official installer or a platform-appropriate version manager, verify `node --version`, and then run `npm ci`. Distribution-provided `npm` packages can install an older Node release than this project supports.

For a production build:

```bash
npm run build
npm run preview
```

WebGPU generally requires a secure context when deployed; `localhost` is accepted for local development.

## The two mathematical scenes

### Mandelbulb

The Mandelbulb generalizes the iteration idea behind the Mandelbrot set using an integer spherical power map. Starting at the sampled point, the orbit is iterated until it escapes or reaches the configured iteration limit. The orbit and its derivative produce an exterior distance estimate that the ray marcher uses to approach the visible surface.

This is an implicit procedural surface: the program does not construct and store a global triangle mesh. Only field values needed by current camera, shadow, and bounce rays are evaluated.

### Mandelbrot landscape

The complex recurrence is

```text
z₀ = 0,                 zₙ₊₁ = zₙ² + c
D₀ = 0,                 Dₙ₊₁ = 2 zₙ Dₙ + 1
```

For an escaped orbit, the exterior distance estimate is approximately

```text
d(c) = ½ |z| log|z| / |D|.
```

The main cardioid and period-two bulb are certified as interior. Other points are classified as escaped or as bounded at the current finite iteration limit. A scale-normalized, smoothed logarithm of the distance estimate becomes the landscape height. Ray marching uses a conservative global safety factor and bracket refinement after a sign crossing, because this height field is not an exact signed-distance function.

The landscape provides a more literal view of complex-plane structure, while the Mandelbulb demonstrates a fully spatial fractal surface. The **Classic**, **Ember**, and **Abyss** presets replace the complete scene, camera, material, and lighting state.

## Controls

| Input | Action |
| --- | --- |
| Click the viewport | Enter pointer lock |
| Mouse while pointer-locked | Look from the current camera position |
| Right- or middle-drag | Pan when pointer lock is not active |
| `W` / `S` or `↑` / `↓` | Move forward / backward |
| `A` / `D` or `←` / `→` | Move left / right |
| `Q` / `E` | Move down / up |
| Hold `Shift` | Boost movement speed |
| Mouse wheel | Apply the selected scale behavior; it does not change lens focal length or FOV |
| `F` | Freeze or unfreeze the camera; accumulation continues while frozen |
| `R` | Reset the camera |
| Shift-click a pixel | Inspect that pixel in Render Lab |

With a gamepad, the left stick moves, the right stick looks, triggers apply the selected wheel-scale operation, bumpers move vertically, a stick button boosts, and `A` toggles freeze. Stick input uses a radial `0.12` deadzone, cubic response, and about `0.12` seconds of smoothing in normal exploration.

### What the wheel does

The wheel is deliberately separate from the physical camera lens. Field of view remains an independent optics control.

- **Shrink explorer** is the default. An inward gesture reduces `explorerScale` while leaving the physical camera pose and fractal chart fixed. Translation speed and collision radius shrink with it, so the explorer behaves like a smaller camera moving through the same space. There should be no instantaneous lens-zoom jump.
- **Magnify about focus** uses the latest surface hit at the center of the image as a pinned focus. An inward gesture reduces the fractal chart scale about that point, making nearby structure larger while preserving the camera's physical position and FOV. In the landscape scene, the corresponding complex-plane focus is updated too.

The default mapping is one base-two octave per 480 wheel pixels; negative/inward input reduces the selected scale. Scale is stored canonically as an integer base-two octave plus a normalized fractional octave, so the host can retain scale state far beyond ordinary floating-point underflow. V2 camera paths also store positions as exact dyadic values. This representation does **not** make the live GPU recurrence arbitrarily precise; see [Numerical limits](#numerical-limits).

Switching wheel behavior only changes how future gestures are interpreted and does not itself move the view.

### Scale-aware navigation and collision

Movement is view-relative and proportional to the smaller of `explorerScale` and the active focus scale, with a small numerical floor. Thus either shrinking the explorer or enlarging the geometry makes translation finer. Near the latest visible center surface, a smooth proximity curve slows the camera. A shrinking spherical camera body removes the into-surface component of a requested move and preserves tangential motion, producing a sliding response rather than an abrupt stop.

Collision is intentionally a navigation aid, not a proof that wall crossing is impossible. The integrated live constraint uses the most recent visible surface point and normal as a local plane. A stale hit, thin feature, strongly curved surface, unseen wall, or inaccurate distance estimate can defeat that approximation.

## Motion rendering and stationary rendering

Interaction immediately selects **flight mode**. After 150 ms without interaction, the renderer changes to **converging mode**.

### Flight mode

Flight mode is a deterministic primary ray-marched view with analytic Lambert diffuse and GGX dielectric specular shading, ambient occlusion, and environment lighting. It does not accumulate noisy Monte Carlo samples. Cheaper orbit and march limits keep navigation responsive, and GPU timing selects a `100%`, `75%`, `50%`, or `33%` internal render scale around a 20 fps target. Geometry and spatial awareness take priority over photorealism during motion.

### Converging mode

The first stationary pass computes a full-resolution primary geometry buffer, giving a defined image immediately. Later passes retrace jittered primary camera rays and trace secondary implicit-surface rays for shadows and bounces. Samples are interleaved in a 2 × 2 phase pattern; one displayed sample is complete after all four phases.

The stationary integrator includes:

- Lambert diffuse and dielectric GGX reflection
- camera-relative soft-dome next-event estimation
- multiple importance sampling between light and BSDF samples
- shadow rays and BSDF-sampled continuation rays
- Russian roulette after the third surface interaction
- one to eight configurable interactions, with a shader maximum of eight

There is no configured stationary sample cap. Accumulation continues while camera, geometry, material, and radiance inputs remain unchanged. “Uncapped” here is practical rather than mathematical: JavaScript counters, GPU buffers, running floating-point statistics, device lifetime, and browser lifetime are all finite.

As the camera approaches a surface, stationary rendering increases the fractal orbit budget toward 256 iterations and the primary march budget toward 512 steps. The displayed image is capped at a settled pixel budget of 2560 × 1440. A nonzero aperture enables stochastic thin-lens depth of field; aperture zero gives a sharp pinhole camera.

The default clean view applies a 5 × 5 depth- and normal-aware filter after progressive phases. Its contribution falls as the sample count grows. **Raw accumulation** in Render Lab is never filtered. Presentation uses an ACES-style tone map followed by sRGB transfer; changing exposure is presentation-only and does not restart accumulation.

`Save PNG` exports the current tone-mapped internal render resolution. If necessary, export waits for full geometry and at least one complete four-phase sample rather than saving a partially filled interleave.

## Material and lighting

Orbit-trap values and escape iterations choose the surface albedo from the selected three-colour palette. Those colours are pigments, not literal “shadow”, “midtone”, and “highlight” light values. Illumination is evaluated separately with Lambert diffuse reflection, a scalar dielectric Fresnel reflectance (`F₀`), and a GGX roughness model, so changing palette does not remove material response.

Two lighting rigs are available:

- **Geological studio** uses a broad warm-neutral, camera-relative dome plus environment fill. The lit hemisphere follows camera yaw while retaining an elevated component, so frontal cliffs and upward-facing terrain remain readable and hard cast shadows are reduced.
- **Cave headlamp** uses a narrower camera-relative source for stronger depth and cave-exploration cues.

Occlusion and shadow rays remain physically meaningful in both modes; the broad rig softens them rather than disabling them. **Crevice contrast** is a small distance-field ambient-occlusion term, not simulated indirect light.

## Render Lab

Render Lab separates geometry, material, transport, noise, and numerical behaviour. The displayed buffer can be changed to:

- clean beauty or untouched raw accumulation
- albedo, normal, camera depth, or distance estimate
- escape iterations, orbit classification, or march steps
- direct, diffuse, or specular transport
- path variance or active precision tier

The edge-aware denoiser toggle affects only the clean beauty view. Composition overlays include a center cross, rule of thirds, and golden ratio.

Shift-clicking a pixel reports its hit distance, distance estimate, orbit iteration and classification, march work and refinement, normal, raw radiance, sample count, variance, and transport components. The shown bounce sequence is a diagnostic schematic assembled from the current pixel data; it is not a stored history of the exact random vertices from every accumulated path.

## Cinematic recording and offline rendering

Pressing **Record** activates a recording-only cinematic control profile. Translation, rotation, and wheel input pass through a deterministic exponential servo: motion reaches about 90% of a new command in 0.4 seconds and releases or reverses over about 0.8 seconds. Mouse deltas are consumed as a backlog, so fast hand movement intentionally produces smooth drone-like lag. The **Drone master speed** control scales translation, rotation, and wheel magnification together from `0.25×` to `2×`.

The recorder samples the collision-corrected applied pose at 30 fps into a V2 path. Each path includes exact dyadic position, orientation, explorer scale, wheel behaviour, and a scene snapshot. Stopping rejects new input and records the smooth coast until three settled frames or a two-second settling limit. Recording begins this settling phase automatically at 58 seconds, enforcing a 60-second total cap.

This is deterministic, fixed-step-friendly control logic, but capture is scheduled by the browser at 30 fps. It should not be interpreted as replaying raw input events on a separate fixed simulation clock. Recorded paths are currently kept only in the running page; there is no path-file export or persistence across reloads.

The Animation Studio can also generate procedural zoom, orbit, and view-relative pan shots of up to 12 seconds. Zoom and pan use quintic minimum-jerk timing; orbit uses constant angular velocity. Offline output is rendered at 30 fps in deterministic 512 × 512 tiles, with 1080p, 1440p, and 4K choices:

| Quality | Samples per pixel | Bounces | DE iterations | March steps |
| --- | ---: | ---: | ---: | ---: |
| Draft | 64 | 2 | 128 | 384 |
| Final | 256 | 3 | 256 | 512 |
| Ultra | 1024 | 3 | 256 | 512 |

Frames are encoded as VP9 WebM when supported, with VP8 fallback, and shown in a looping player with a download link. Rendering can be cancelled between batches. High resolution and quality combinations are intentionally expensive; progress reports both frame and within-frame tile work.

The offline renderer currently adapts recorded V2 paths through the legacy V1 camera format. Consequently, the exact deep-coordinate representation is not preserved all the way through offline rendering.

## How the supplied references informed the design

The restored Mandelbulb3D/BTracer material reinforces the preview/final split used here: a cheap bounded preview is useful for finding a view, while surface detail, the distance-estimator stop, and final quality must be evaluated at the requested output scale. Its global mesh workflow is deliberately not copied—the live exhibit queries an implicit field only along camera-visible and light-transport rays, avoiding cubic voxel growth and a fixed tessellation ceiling.

When supplied locally, `references/GIVoxels-pg2011-authors.pdf` is Crassin et al.'s *Interactive Indirect Illumination Using Voxel Cone Tracing*. Its view-dependent hierarchy and coarser far-field filtering are relevant ideas for a future flight-mode radiance cache. A sparse voxel octree is not used in the current renderer because the source paper assumes a bounded mesh that can be voxelized, whereas this exhibit changes procedural fractal scale continuously. Rebuilding a global voxel hierarchy after each deep-scale gesture would spend memory on off-camera geometry and would reintroduce the very resolution limit the implicit renderer avoids. The current design instead uses adaptive screen resolution in motion and unbiased per-view path refinement when stationary.

## Numerical limits

The application supports deeper and more stable exploration than a single fixed-resolution mesh, but it does not provide a mathematically infinite or arbitrary-precision render.

- The Mandelbulb formula is an exterior distance **estimate**, not an exact signed-distance function or a proven lower bound. Safety factors reduce overshoot; they cannot guarantee exact sphere tracing.
- Live deep Mandelbulb arithmetic uses compensated high/low `f32` operations—roughly double-single precision—after a startup GPU self-test. It is not an arbitrary-length multi-limb implementation. Telemetry reports `f32`, `deep`, `limit`, or `deep unavailable` rather than silently promising detail.
- The host can preserve exact dyadic positions and extremely large binary-scale octaves even after a live shader has exhausted useful precision. Continuing to turn the wheel beyond that point can change state without revealing genuinely new geometry.
- A settled Mandelbrot landscape below the direct-precision threshold builds a cached fixed-point `BigInt` reference orbit at the exact dyadic focus. Precision grows with requested depth plus guard bits, up to a configured 4096-bit bound. The GPU then evaluates every visible ray with exponent-scaled perturbations, so viewport deltas such as `2^-800` do not have to exist as ordinary `f32` values. This is a one-dimensional host reference calculation, not CPU full-frame rendering.
- The moving Mandelbrot preview deliberately remains a bounded direct-`f32` proxy and can plateau beyond roughly 120 exponent octaves; the settled reference path replaces it. GPU perturbation deltas, the 256-iteration live orbit limit, reference exhaustion, and the 4096-bit host bound are still finite. Render Lab marks an exhausted reference rather than presenting it as certified geometry.
- Orbit iterations, march steps, path interactions, image resolution, and numeric epsilons remain finite. At extreme scale, epsilon floors and coordinate conversion dominate.
- Path tracing here means tracing random camera paths through surfaces found by ray marching. It is not forward photon mapping, and darkness does not allow geometry to be skipped safely because rays still need geometry to determine visibility.
- Collision is based on a local, latest-hit proxy and therefore cannot guarantee that the camera never crosses every fractal wall.

These limits are exposed because they are part of the numerical story: apparent detail is meaningful only while recurrence precision, distance estimation, screen-space tolerance, and sampling support it.

## LaTeX poster

The print-ready [poster PDF](poster/mandelbulb-poster.pdf) and editable [LuaLaTeX source](poster/main.tex) use a strict three-row by three-column A1 landscape layout:

| Row | Column 1 | Column 2 | Column 3 |
| --- | --- | --- | --- |
| I — Fractal dynamics | Quadratic Mandelbrot set | Exterior-distance landscape | Mandelbulb |
| II — Implicit geometry | Exact SDF versus fractal DE | Pixel-scale sphere tracing | Normals, visible geometry, and collision |
| III — Light transport | Rendering equation and physical material | NEE, MIS, and Russian roulette | Camera-relative light and continuing accumulation |

The poster includes mathematical figures and concise explanations intended to stand on their own beside the demo. It requires LuaLaTeX, `latexmk`, and the packages referenced by `poster/main.tex`, including `beamerposter`, `fontspec`, `unicode-math`, TikZ, and `qrcode`.

```bash
npm run poster
npm run poster:check
```

`poster:check` verifies a one-page A1 landscape PDF, embedded fonts, expected dimensions, and layout warnings. The committed `poster/hero.png` is a 1920 × 600 image used by both the README and poster.

## Validation

Run the full static and unit validation:

```bash
npm run check
```

This runs ESLint, the unit suite, strict TypeScript checking, and the production build. For real-browser checks:

```bash
npm run test:e2e:install   # once, if Playwright Chromium is not installed
npm run test:e2e
```

The Playwright suite exercises WebGPU startup, stationary accumulation, precision telemetry, camera freeze, cinematic recording, presets and controls, exposure without accumulation reset, and PNG export. WebGPU-dependent cases skip when the test browser cannot expose a usable adapter.

Useful individual scripts:

- `npm run test:watch` — run unit tests in watch mode
- `npm run lint` — lint TypeScript and configuration files
- `npm run build` — build the production application
- `npm run poster` — compile the poster
- `npm run poster:check` — validate the generated poster

## Source layout

- `src/fractal/` — exact fixed-point reference orbits, perturbation, scale arithmetic, and fractal helpers
- `src/shaders/` — WGSL recurrence, distance estimation, ray marching, path tracing, accumulation, presentation, and capture
- `src/renderer/` — WebGPU device, pipelines, resources, scheduling, telemetry, and readback
- `src/state/` — scenes, presets, validation, invalidation, render modes, and resolution policy
- `src/camera/` — Z-up camera mathematics, exact coordinate types, scale gestures, controls, and collision helpers
- `src/animation/` — V1/V2 camera paths, cinematic smoothing, recording, resampling, and procedural shots
- `src/offline/` — quality presets, tiled rendering, cancellation, and WebM encoding
- `src/ui/` — framework-free controls, Render Lab, overlays, and telemetry
- `poster/` — LaTeX poster, hero image, and compiled PDF
- `tests/` — browser-level WebGPU integration tests
