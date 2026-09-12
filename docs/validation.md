# Validation record

Validated on 10 September 2026 (Hong Kong time).

Local test environment: Linux, Node.js 22.23.2, Playwright Chromium 151.0.7922.34, NVIDIA Tesla P100-PCIE-16GB (Pascal), native Vulkan WebGPU. Browser launch flags are in `playwright.config.ts`.

This is the development machine, not the university's confirmed stall hardware.

## Automated checks

- `npm run check`: lint, 117 numerical/session tests, strict TypeScript and production build pass.
- `npm run test:e2e`: 14 browser/GPU tests pass (five application tests and nine renderer tests); the opt-in soak test passes separately.
- GPU tests execute the shader calculations. They cover five scenes, independent CPU/GPU field comparisons, Mandelbulb powers, recorded/unrecorded path agreement, accepted hit thresholds, stable geometry, enhanced precision, PNG export and device replacement.
- Lighting tests check terminal environment contributions, the GGX distribution and sampler over the supported roughness range, complementary MIS weights, unchanged averages after failed calculations, and the preview-to-lighting display transition.
- Application tests cover manual controls and Optimise, continued refinement with settings open, freeze, demo restoration, independent windows, playback shortcuts, checkpoint restoration and shared-device recovery.
- `npm run poster:check`: one A1 landscape page, embedded fonts and no layout warnings.

## Sustained two-window rehearsal

Command: `EXHIBIT_URL=http://127.0.0.1:4185 SOAK_MINUTES=30 npm run test:e2e -- tests/soak.spec.ts --output=test-results-soak` against the production preview.

The test uses a 1280 × 720 explorer, cycles all four fractals, alternates demo motion and stationary refinement, moves the camera, continuously runs teaching playback at 100×, and closes/reopens the teaching window every ten cycles. Every cycle checks progress, browser errors, queue bounds and Chromium's coarse JavaScript heap counter.

Passed: **1813 seconds**, **89 scene/motion cycles**, **8 teaching-window reopenings**, **36,240 completed teaching samples**, and **zero browser errors**.

| Scene | Demo motion median | Observed range |
| --- | ---: | ---: |
| mandelbulb | 37.4 fps | 31.3–49.1 fps |
| mandelbox | 37.8 fps | 31.7–54.5 fps |
| menger | 43.4 fps | 28.9–62.7 fps |
| sierpinski | 45.0 fps | 34.7–59.6 fps |

These are periodic full-image presentation-rate readings during demo motion at the tested explorer viewport. They are not stationary path-tracing sample rates or a promise for other hardware. Adaptive navigation resolution was enabled.

The recorded queue never exceeded 2 outstanding scheduled jobs; the path prefetch queue never exceeded 4 items. Chromium's coarse JavaScript heap reading peaked at 33.5 MiB (the test asserts a 512 MiB ceiling). This counter does not measure GPU memory.

Detailed local results: `test-results-soak/soak-two-screen-sustained-rendering-and-bounded-queues-chromium-webgpu/progress.json`. The tested production JavaScript has SHA-256 `b609ecf4e2d33e03edce6edda10de6df09d51362e9bb0bca17ed75db996aa9e2`.

## Stall rehearsal

Repeat the checks with the intended computer, browser and both displays at their actual resolutions. A six-hour run on that hardware has not been performed here. Verify controller input, popup/fullscreen permissions and display placement before visitors arrive. The production build uses local assets and has no runtime package dependencies.
