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
| Mouse while pointer-locked | Look from the current camera position; the camera does not orbit the fractal |
| Middle-drag outside pointer lock | Pan the camera and its focal point together |
| `W` / `S` or `↑` / `↓` | Move forward / backward |
| `A` / `D` or `←` / `→` | Move left / right |
| `Q` / `E` | Move down / up |
| Hold `Shift` | Boost keyboard or gamepad translation |
| Mouse wheel | Physically dolly along the current view axis at fixed FOV |
| `Shift` + wheel | Change base movement speed without moving the camera |
| `Ctrl` + wheel | Dolly while suppressing pointer-lock look input for a steady axis |
| Hold right mouse, then left-drag | Draw a sensor-aspect target rectangle; release left to dolly toward its visible surface |
| Release right mouse / `Esc` | Cancel target framing |
| `F` | Freeze or unfreeze the camera; accumulation continues while frozen |
| `R` | Reset the camera |
| `G` when prompted | Build and validate the next exact precision domain |
| Shift-click a pixel | Inspect that pixel in Render Lab |

With a gamepad, the left stick moves, the right stick looks, triggers dolly, bumpers move vertically, a stick button boosts, and `A` toggles freeze. Stick input uses a radial `0.12` deadzone, cubic response, and about `0.12` seconds of smoothing in normal exploration.

### What the wheel does

The wheel is a translation, not a lens zoom and not a second scale-control mode. It moves the pinhole camera forward or backward while field of view stays unchanged. Inward steps use the latest visible center hit as a convergence bound, so repeated wheel input approaches a surface instead of taking one large step through it. Dolly sensitivity, mouse sensitivity, base speed, and every keyboard binding can be changed in the **Controls** tab.

### Scale-aware navigation and collision

Movement is view-relative. A configurable base speed is multiplied by a proximity factor derived from the latest visible surface plane. The factor tends toward zero at the surface and is approximately relative-scale preserving, so entering a crevice makes movement finer without introducing a separate finite-sized camera. A swept plane backstop removes only the component that would cross the most recent surface; tangential and outward motion remain available.

Collision is intentionally a navigation aid, not a proof that wall crossing is impossible. The integrated live constraint uses the most recent visible surface point and normal as a local plane. A stale hit, thin feature, strongly curved surface, unseen wall, or inaccurate distance estimate can defeat that approximation.

### Right-side tool panel

The minimizable panel is split into independent **Scene**, **Appearance**, **Controls**, **Performance**, **Render Lab**, and **Animation** tabs. Long numerical groups remain collapsible inside their tab. In **Performance**, every slider reads left-to-right as performance-to-fidelity; the overall slider moves geometry and transport settings together, while grouped controls still allow separate tuning. Opening or operating the panel keeps the renderer on its inexpensive navigation path so controls remain responsive. Visual changes invalidate only the geometry, radiance, or presentation data they affect.

The Controls tab can enable a single centre-point reticle and a compact yaw/pitch compass. Its angles are errors relative to the direction from the camera to the Mandelbulb origin, so `0°, 0°` means the view is aimed at the centre.

## Motion rendering and stationary rendering

The transition is a four-stage state machine rather than an immediate preview/final switch:

1. **Navigating** uses the fast deterministic view during active input.
2. **Idle confirming** keeps that inexpensive view for 500 ms, avoiding a costly mode change during a brief mouse pause.
3. **Geometry refining** builds full settled primary geometry with one-bounce lighting.
4. **Transport refining** begins progressive multi-bounce sampling only after the current geometry epoch is complete.

Any new interaction selects navigating for the next pass, invalidates obsolete work, and leaves no queued stationary backlog. This prevents a completed low-frame-rate transport pass from spawning more expensive work after movement resumes.

### Flight mode

Flight mode is a deterministic primary ray-marched view with analytic Lambert diffuse and GGX dielectric specular shading, ambient occlusion, and environment lighting. It does not accumulate noisy Monte Carlo samples. Cheaper orbit and march limits keep navigation responsive, and GPU timing selects a `100%`, `75%`, `50%`, or `33%` internal render scale around a 20 fps target. Geometry and spatial awareness take priority over photorealism during motion.

### Converging mode

The first settled stage computes a full-resolution primary geometry buffer, giving a defined image before stochastic transport begins. Later passes retrace jittered primary camera rays and trace secondary implicit-surface rays for shadows and bounces. Samples are interleaved in a 2 × 2 phase pattern; one displayed sample is complete after all four phases.

The stationary integrator includes:

- Lambert diffuse and dielectric GGX reflection
- camera-relative soft-dome next-event estimation
- multiple importance sampling between light and BSDF samples
- shadow rays and BSDF-sampled continuation rays
- Russian roulette after the third surface interaction
- one to eight configurable interactions, with a shader maximum of eight

There is no configured stationary sample cap. Accumulation continues while camera, geometry, material, and radiance inputs remain unchanged. “Uncapped” here is practical rather than mathematical: JavaScript counters, GPU buffers, running floating-point statistics, device lifetime, and browser lifetime are all finite.

As the camera approaches a surface, stationary rendering increases the fractal orbit budget toward 256 iterations and the primary march budget toward 512 steps. The displayed image is capped at a settled pixel budget of 2560 × 1440. A nonzero aperture enables stochastic thin-lens depth of field; aperture zero gives a sharp pinhole camera.

The default is a sharp pinhole view with the denoiser disabled. The optional clean-view filter is depth- and normal-aware and its contribution falls as sample count grows. **Raw accumulation** in Render Lab is never filtered. Presentation uses an ACES-style tone map followed by sRGB transfer; changing exposure is presentation-only and does not restart accumulation.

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

## Precision frontier and checkpoints

The application compares estimated arithmetic error against three independent quantities: the visible pixel footprint, the accepted surface epsilon, and an explicit arithmetic-error budget. Hysteresis prevents the warning from flickering around a threshold. When one of those budgets is exhausted, a **Precision frontier · G resolve deeper** prompt appears. Inward travel is held at that point, but lateral and outward movement still work.

Pressing `G` freezes the current exact chart focus and constructs the next domain. Every domain covers **12 binary depth stops** and is built with a **64-bit guard**. The candidate is not used merely because construction returned: its packed orbit error, lineage, iteration coverage, scale interval, and exact centre must validate first. `Esc` cancels construction. Leaving the committed spatial, depth, scale, or lineage domain releases the lock and causes a new prompt when appropriate.

The lock authorizes settled work only. Motion continues with a bounded direct renderer so navigation remains interactive; a committed landscape frame uses the host-built fixed-point reference and exponent-scaled GPU perturbation, then refines ray-marched geometry at the requested screen footprint. The three-dimensional Mandelbulb instead uses its available compensated absolute-coordinate distance estimator. A lock is therefore not a claim that either fractal or its distance estimate has become mathematically exact.

## Cinematic recording, automatic tours, and offline rendering

Pressing **Record** activates a recording-only cinematic control profile. Translation, rotation, and wheel input pass through a deterministic exponential servo: motion reaches about 90% of a new command in 0.4 seconds and releases or reverses over about 0.8 seconds. Mouse deltas are consumed as a backlog, so fast hand movement intentionally produces smooth drone-like lag. The **Drone master speed** control scales translation, rotation, and physical dolly together from `0.25×` to `2×`.

The recorder samples the collision-corrected applied pose at 30 fps into a V2 path. Each path includes exact dyadic position, orientation, explorer scale, wheel behaviour, and a scene snapshot. Stopping rejects new input and records the smooth coast until three settled frames or a two-second settling limit. Recording begins this settling phase automatically at 58 seconds, enforcing a 60-second total cap.

This is deterministic, fixed-step-friendly control logic, but capture is scheduled by the browser at 30 fps. It should not be interpreted as replaying raw input events on a separate fixed simulation clock. Recorded paths are currently kept only in the running page; there is no path-file export or persistence across reloads.

### Automatic depth tours

The Animation tab can produce a deterministic depth tour from the current applied pose to the exact target scale `2^-N`. The user chooses `N`, a seed, output resolution, a duration computed from depth or a bounded override, stationary quality, and optionally a fixed-aspect viewport region whose visible features should be favoured. The planner samples camera-visible distance-field results, scores detail, clearance, continuity, and occlusion risk, validates short sweeps, and stores an exact V3 path containing dyadic positions, quaternion orientation, cinematic bank, and explicit checkpoint lineage.

The supported target is deliberately scene-dependent:

- **3D Mandelbulb:** `N ≤ 40`. Its shader evaluates an absolute three-dimensional distance estimate and cannot soundly rebase an arbitrary exact checkpoint origin below the legacy camera floor. The UI and production entry point both enforce this cap rather than rendering a different bulb by accident.
- **Mandelbrot landscape:** `N ≤ 4000`. This host guard leaves guard space beneath the fixed-point provider's 4096-bit ceiling. The exact view exponent remains split instead of underflowing to a JavaScript or GPU `f32` zero.

The path inserts a stationary projection checkpoint after at most every 12 binary depth stops. For each output frame the production loop visibly moves with the real-time direct proxy, freezes at the target pose, builds or activates the 64-guard-bit checkpoint when required, refines stationary geometry, accumulates transport, encodes the frame, and persists progress before proceeding. Deep landscape motion is intentionally only the direct local proxy; the settled frame is the reference-perturbed and refined result. This makes very deep production possible without pretending that arbitrary-precision full-frame rendering is real-time.

Automatic production uses an adaptive statistical stop rather than the Draft/Final/Ultra sample counts as a fixed target. Statistical acceptance requires at least **64 samples per pixel** and an absolute luminance standard error of at most **0.01**. Hard safety ceilings stop work at **4096 spp** or **120 seconds** for the whole frame; the time ceiling can necessarily interrupt a later tile below the statistical minimum. Frames that hit a safety ceiling before the error target are retained, but their achieved sample count, variance, standard-error note, and under-converged reason are recorded in the asset manifest and shown in the library.

Frames are streamed sequentially into WebM rather than retained as a full uncompressed movie in memory. Manifests and progress checkpoints are stored in IndexedDB; video bytes use the browser's Origin Private File System when available and fall back to an IndexedDB Blob. On reload, a job left in `rendering` is converted into an explicit interrupted state. The local **Animation library** can play and export complete videos, restart a draft or interrupted job from its saved deterministic camera path, inspect under-converged-frame details, and delete assets. Restart begins a fresh adaptive encode from the saved request and exact path; camera poses repeat, but wall-clock safety stopping can produce a different achieved sample count. A partially muxed WebM is discarded because it is not a safely resumable final asset. Storage is local to the current browser profile and origin and remains subject to privacy mode, quota, and site-data deletion.

### Recorded and procedural offline shots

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
- Exact V3 paths can preserve dyadic positions and split binary scales after an ordinary `number` would lose the displacement. That storage representation does not make the distance estimator arbitrary precision. In particular, automatic 3D Mandelbulb production is capped at `N = 40` (`2^-40`) because the current shader has no exact checkpoint-origin term for its absolute three-dimensional recurrence.
- A settled Mandelbrot landscape below the direct-precision threshold builds a cached fixed-point `BigInt` reference orbit at the exact dyadic complex focus. Each accepted domain spans 12 binary stops and adds 64 guard bits. Precision grows with requested depth plus that guard, up to the provider's configured 4096-bit bound; the automatic-tour UI applies the stricter `N = 4000` host guard. The GPU evaluates visible rays with exponent-scaled perturbations, so a viewport delta such as `2^-800` never has to exist as an ordinary `f32`. This is a one-dimensional host reference calculation, not CPU full-frame rendering.
- Moving deep landscape frames deliberately use a bounded direct local proxy. Only settled frames are authorized to use the committed perturbation reference and higher geometry/refinement budgets. The live proxy can plateau beyond its direct exponent range, while the next stationary frame resolves the requested chart. GPU perturbation deltas, the 256-iteration reference coverage, reference exhaustion, spatial chart radius, and the host bit bound are still finite. Render Lab reports domain exit or exhaustion rather than presenting it as certified geometry.
- At the interactive precision frontier, inward travel is paused until `G` successfully builds and validates a reference. Lateral and outward motion are left available. A committed reference is released on depth, spatial, focus, scale, scene, or lineage exit, so it cannot silently authorize a different chart.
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

The Playwright suite exercises WebGPU startup, staged accumulation, precision telemetry, camera freeze, remappable controls, fixed-aspect targeting, cancellable automatic-tour preparation, scene-specific depth caps, cinematic recording, Render Lab, and PNG export. WebGPU-dependent cases skip when the test browser cannot expose a usable adapter.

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
- `src/camera/` — Z-up camera mathematics, exact coordinate types, direct controls, cinematic smoothing primitives, and collision helpers
- `src/animation/` — exact V3 checkpoint paths, automatic planning/production, cinematic smoothing, local asset persistence, and legacy path migration
- `src/offline/` — quality and resolution presets, tiled rendering, cancellation, and WebM encoding
- `src/ui/` — framework-free tool tabs, automatic-tour controls, local animation library, Render Lab, overlays, and telemetry
- `poster/` — LaTeX poster, hero image, and compiled PDF
- `tests/` — browser-level WebGPU integration tests
