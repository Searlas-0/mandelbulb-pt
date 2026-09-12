# Exhibit architecture and mathematical contracts

The application has two independently controlled experiences: a live fractal explorer and a teaching observer that animates actual calculations from a fixed source camera. The teaching source is not the explorer camera, and moving the observer never changes a captured path or the light estimate it represents.

## Responsibilities

- **Scenes** provide the discriminated shape, visitor control metadata, defaults, conservative enclosure, CPU mathematical reference, and GPU field implementation. The Mandelbulb's canonical power and compensated arithmetic retain their established convention. Additional fields operate in ordinary world-space f32 coordinates.
- **Explorer session** owns its camera, manual settings, Optimise state, freeze/demo state, and independent accumulation. Navigation uses current surface information and a precision frontier; observer navigation does not inherit explorer collision constraints.
- **Rendering** resolves one effective policy used by uniforms, telemetry, and teaching capture. Shared field/march/transport kernels supply both rendering and trace events. Capturing an event must not consume random values or otherwise change the sample.
- **Teaching session** owns its immutable source snapshot, observer camera, capture queue, playback clock, image sums/counts, and replaceable checkpoint. GPU generation ahead and playback completion are separate operations.
- **UI and input** display state and dispatch named actions. Each viewport owns its document/window input. Opening settings is not camera motion. Global commands yield to focused form controls.
- **GPU scheduling** gives explorer interaction priority and replaces obsolete queued work. Bounded submissions and queues prevent teaching capture from producing an unbounded interaction backlog.

## Numerical policy

Manual geometry settings are literal apart from explicit input validation and the reported arithmetic floor. Stopping camera movement does not silently raise orbit counts, march work, or accuracy. Optimise may select effective values while preserving the saved manual configuration. Lighting continues accumulating when stationary in either mode.

Changes to the source camera or geometry invalidate geometric and radiance results. Changes to material or lighting invalidate radiance. Exposure and teaching-observer motion do not change the underlying estimate. Stale asynchronous completions cannot advance a new scene revision.

The field's meaning is part of the scene contract:

| Family | Definition | Field and limit |
| --- | --- | --- |
| Mandelbulb | Bounded locus of the canonical spherical-power recurrence | Finite escape-orbit DE; f32/DS/TS with finite precision frontier |
| Mandelbox | Box fold, fixed sphere fold, negative scale, parameter addition | Finite orbit DE; supported scale −2.5…−1.5, f32 |
| Menger | Finite union of retained subcubes | 1-Lipschitz signed CSG distance bound; depth 0…6 |
| Sierpiński | Finite union of corner tetrahedra | Reflection-folded signed plane-distance bound; depth 0…8 |
| Sphere | Unit-radius ball | Exact signed Euclidean distance |

For finite fields, correct sign/zero set and a conservative exterior distance are required. They need not be exact SDFs at edges and corners. Orbit-budget exhaustion is not a membership proof. A ray leaving the enclosure is distinct from a ray exhausting its work budget.

Mandelbox enclosure and bailout are separate. For box-fold limit 1, sphere-fold factor at least 1, and scale `−a` with `a > 1`, any parameter coordinate outside `[-2,2]` forces escape. The cube is therefore enclosed by radius `2√3`. Since `|z_next| ≥ a(|z| − 2√3) − |c|`, a sufficient escape threshold is `(2√3 a + |c|)/(a−1)`. Over the supported scale interval and parameter cube this is at most `10√3`; bailout 32 is conservative. Changing these constants requires revisiting the proof and tests.

The Menger field is the maximum of the base-box field and scaled periodic cross-removal fields. The tetrahedron uses nonexpansive reflection folds, scale-two similarity transforms, and a normalized maximum of face-plane distances. These constructions preserve a unit Lipschitz bound. Their finite-solid membership and exterior bound are verified against explicit low-order geometry.

## Honest path playback

One lighting sample is identified by source revision, pixel, sample index, and seed. Its trace contains actual primary/secondary marching, refinement, light checks, bounces, contributions, and termination. The displayed path follows the computation backwards from the camera, not photons in elapsed physical time.

Event logging has bounded storage. Truncating the log must not alter the computed radiance. The interface distinguishes an incomplete numerical path from a complete path with an incomplete event history. A light check is a contribution branch, not another continuation bounce.

The playback clock grants five nominal seconds per sample at 1×, independent of event count. Only completion updates raw linear sums and per-pixel counts. Ten samples form a scheduling group, not a lifetime cap. The fixed pixel permutation starts at the image centre and never selects paths based on brightness or visual appeal. Replay contributes nothing new. A queue running empty pauses effective progress rather than accumulating imaginary work.

Version 2 checkpoints contain the fixed source, completed cursor, image sums/counts, and incomplete flags. Earlier development checkpoints used a different pixel schedule and are rejected. A checkpoint replaces one record rather than storing a growing sequence of full-image snapshots. Partial samples regenerate from their identity after restoration. Legacy animation storage is left untouched.

Restoration validates the source scene/configuration, camera ranges, fixed dimensions, seed, and typed image arrays. The deterministic schedule reconstructs attempted samples per pixel in bounded time. Successful counts cannot exceed attempts; every deficit requires an incomplete flag, and an unvisited or entirely failed pixel has zero radiance sums. Valid failed attempts survive restoration. Bad records return no checkpoint rather than throwing during application startup.

## Verification

Verify the canonical power against an independent spherical-coordinate oracle; finite fields against explicit low-order cubes/tetrahedra and triangle distances; exact sphere intersections; supported scene bounds; and finite values at fold transitions. Test GPU/CPU field agreement and captured/uncaptured sample parity on actual GPU execution.

Policy tests cover manual values, Optimise round trips, stable geometry on stopping, and invalidation. Session tests cover separate cameras and source state, replay/step/speed changes, exactly-once accumulation, checkpoint replacement/restoration, cancellation, stale captures, and disposal. Browser tests exercise actual controls and two-window focus/pointer-lock behaviour.

Before a stall, run a sustained two-display rehearsal on the intended hardware: navigate during capture, change all shape families, inspect a deep-precision boundary, pause/replay teaching, close/reopen the observer, and confirm recovery after interruption. Automated checks do not establish a universal frame-rate guarantee.
