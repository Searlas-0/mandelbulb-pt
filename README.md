# Fractal mathematics exhibit

An interactive WebGPU exhibit for a university open morning: explore a fractal on the main screen and inspect real ray/path calculations in an independent teaching window. The visitor can predict a change, try it, and explain the result.

## Run locally

Use Node.js 22.13 or newer (the repository `.nvmrc` selects a compatible Node 22 release), npm, and a browser/GPU with WebGPU support.

```sh
npm ci
npm run dev
```

For the stall, build once and run the production preview:

```sh
npm run build
npm run preview
```

Open the printed localhost URL. WebGPU requires a secure context; localhost qualifies. Use **Open teaching view**, then move the new window to the second display. The teaching window belongs to the main application; keep the main page open. Browser popup blocking may require allowing this user-initiated window.

Rehearse with the actual laptop, browser, GPU, and two displays. Frame rate depends on resolution, selected fractal, numerical settings, and hardware. No fixed frame-rate claim substitutes for this check.

## Explore and experiment

| Control | Action |
| --- | --- |
| Click a viewport | Capture the mouse for that viewport's camera |
| Mouse | Look around |
| WASD / arrow keys | Move horizontally / forward / backward |
| Q / E | Move down / up |
| Shift | Move faster |
| Wheel | Move toward / away from the view |
| Shift + wheel | Change movement speed |
| Esc | Release the mouse |
| F | Freeze the explorer camera; lighting can keep accumulating |
| R | Return the explorer to its home view |
| V | Open or focus the teaching window |
| O | Toggle automatic numerical optimisation |
| 1, 2, 3 | Select the shape, tolerance, or orbit-iteration control |
| − / + | Adjust the selected control |
| M | Toggle the continuous demonstration camera |
| G | Toggle supported Mandelbulb deep precision |

The permanent controls show the **shape family**, its main parameter, **hit tolerance**, **orbit iterations**, and a colour view showing either the picture or numerical work. Orbit iterations apply to the two escape-orbit fractals; the finite constructions have their own construction-depth control.

**Optimise** chooses effective numerical settings automatically. Turn it off for controlled experiments with the saved manual values. Manual geometry settings remain fixed when movement stops; subsequent accumulation improves the lighting estimate. The unavoidable arithmetic precision floor is reported separately. Opening presenter settings does not pause stationary accumulation. For a clean initial view, the explorer display blends from its deterministic preview to the lighting average over the first 32 successful samples. Raw light estimates and the teaching image are unaffected. The explorer reports full lighting passes; rays that reach a work or numerical limit appear purple and do not add a partial result to the light average.

Presenter settings contain march budget, step fraction, surface interactions, material/lighting, exposure, palette, deep precision, and PNG export. Changing exposure changes presentation without restarting the light estimate. Other image-changing inputs invalidate the relevant results.

Demo mode requests fullscreen, hides the controls, and moves around the selected shape continuously. Press M again to restore the saved settings at the shape's home view. Numerical optimisation is enabled during the demonstration.

Navigation slows near the sampled visible surface and keeps retreat available. This is a local navigation aid, not a proof against every possible wall crossing. A gamepad can also move the focused viewport: left stick translates, right stick looks, triggers move forward/backward, bumpers move vertically, and A freezes the explorer.

## Five mathematical scenes

| Scene | Main parameter | Field used for marching |
| --- | --- | --- |
| Mandelbulb | Integer power 2–16; default 8 | Exterior distance estimate |
| Mandelbox | Scale −2.5 to −1.5; default −2 | Exterior distance estimate |
| Menger sponge | Finite construction depth 0–6; default 3 | Conservative signed distance bound |
| Sierpiński tetrahedron | Finite construction depth 0–8; default 5 | Conservative signed distance bound |
| Unit sphere | Fixed radius 1 | Exact signed distance |

### Repeating a rule

The familiar starting point is `z₀ = 0`, `zₖ₊₁ = zₖ² + c`. Try `c = 0`, `−1`, and `1`: the sequences stay fixed, alternate, and escape. With complex parameters, the bounded-orbit choices form the Mandelbrot set.

The **Mandelbulb** is a chosen three-dimensional analogue. In polar coordinates, with polar angle measured from +z and azimuth from +x, its spherical-power map raises the radius to power `n` and multiplies both angles by `n`. The iteration is `zₖ₊₁ = Pₙ(zₖ) + c`. Cartesian integer powers evaluate this convention without inverse-trigonometric branch seams. The renderer uses a scalar radial-derivative surrogate to form an exterior distance estimate. It is neither an exact SDF nor a guaranteed conservative lower bound.

The **Mandelbox** repeatedly applies the box fold `2 clamp(z, −1, 1) − z`, then a sphere fold, then the selected negative scale and addition of the parameter. The fixed sphere fold multiplies by 4 for radius below 0.5, by `1/r²` between 0.5 and 1, and by 1 outside. The supported negative scales give a parameter enclosure `[-2, 2]³`; the orbit bailout is 32. The distance value is an estimate, not an exact membership certificate.

An orbit that has not escaped after the chosen budget is **not yet known to escape**. This is different from a proof of boundedness forever. Changing the orbit budget changes the numerical approximation.

### Building finite copies

The **Menger sponge** keeps 20 of 27 subcubes at each level. After depth `n`, its volume is `(20/27)ⁿ` times the original volume. The **Sierpiński tetrahedron** keeps four copies at half the edge length, so each level halves its volume. These are finite solids: their construction depth defines the actual displayed object. Zooming does not silently add construction levels.

Their folded fields are conservative distance bounds with the correct finite-solid boundary. They need not equal the exact Euclidean distance at corners. The sphere's field `|p| − 1` is exact.

The finite constructions still have positive volume. Dimensions of their infinite limits—`log(20)/log(3)` for the sponge and `2` for the tetrahedron—should not be confused with the dimension of each finite solid.

## Follow a real path

The teaching window has a fixed source camera, an independently movable observer, a coarse **64 × 36** image, and an inspector for the current calculation event. Its own scene selector does not change the explorer. The observer changes only the viewpoint of the explanation. Its muted surface context is a cached point cloud sampled from six directions; it provides orientation around the recorded rays.

| Teaching control | Action |
| --- | --- |
| Space | Pause / resume playback |
| Step | Advance one recorded event while paused |
| Replay path | Revisit a captured path without counting another sample |
| [ / ] | Decrease / increase playback speed |
| T | Switch between the remembered slow and fast speeds |
| Home observer / R in the teaching window | Restore the observer viewpoint |
| Clear image | Start the teaching accumulation again |

A **march step** advances along a straight ray. An **orbit iteration** evaluates the fractal rule at one query point. A **lighting sample** combines contributions found while following a random camera path. These are different loops.

The source camera stays fixed, but subpixel jitter gives successive samples slightly different primary rays and surface hits. They estimate the same pixel rather than exactly the same surface point.

The recorded events come from actual calculation: distance queries, threshold refinement, surface hits, bounces, light-visibility connections, contributions, and termination. A halo represents the current field value; its meaning depends on the selected scene's field type. The actual advance and effective stopping tolerance are displayed separately. Shadow and bounce rays can query hidden or off-screen locations.

A sample takes five playback seconds at 1×. The scheduler starts at the centre pixel and visits ten samples of one pixel before moving to another, then revisits pixels in later passes. The fixed pixel order spreads spatially across the image without selecting favourable lighting results. Capturing ahead does not update the image: samples count only when playback completes them. Replaying an example does not improve the statistical estimate. Raw linear radiance is averaged before display tone mapping.

At low speed the individual path is the lesson; higher speeds reveal the growing image. A literal 64 × 36 image at ten samples per pixel and five seconds per sample would need 32 hours at 1×, so the fast controls are useful during an open morning. Generation may limit the achieved fast-forward rate; waiting does not invent samples. Pausing or returning to a slow speed regenerates missing event detail without changing completed image samples.

At fast speeds, newly generated samples record detailed events for the first sample of each ten-sample group. The other samples use the same lighting calculation without recording the full event list. Numerically incomplete paths are flagged and excluded from the successful-sample count. Truncating an event log is different from failing to complete the calculation.

One replaceable local teaching checkpoint is stored in IndexedDB, updated approximately every five seconds when progress changes. Reloading can restore completed progress; a partially displayed sample is regenerated. Checkpoint version 2 records the schedule that starts at the centre; earlier development checkpoints are incompatible. Malformed or incompatible records are rejected without preventing startup, including invalid scenes and inconsistent per-pixel sample accounting. Storage belongs to this browser profile and origin. Private browsing, quotas, or clearing site data can prevent persistence.

## Precision and rendering limits

The Mandelbulb retains compensated double-single and triple-single arithmetic for deeper exploration, gated by a GPU arithmetic self-test. This is finite expansion arithmetic, not arbitrary precision or Mandelbrot reference perturbation. Precision limits, finite orbit convergence, and the distance estimate still constrain what is resolved.

The additional scenes use f32 and stop inward travel at their own numerical limit. Their scene bounds and orbit rules are separate from the bulb's. A finite construction reaching its smallest feature is distinct from hitting an arithmetic precision limit.

G records the Mandelbulb entry view and enables a finite forty-binary-stop expansion window if the GPU self-test passes. Press G again to return to that entry view. Changing the shape or returning Home ends the deep session.

Light transport includes diffuse/GGX material response, sampled-light visibility tests, random continuation, and a finite surface-interaction budget. Random paths are followed backwards from the camera. More samples reduce sampling noise; they do not remove geometry errors, an inadequate march budget, or finite-bounce approximations.

## A three-minute stall conversation

1. **Predict a shape change.** Keep the camera still and change just the Mandelbulb power, or ask how much volume remains after the next sponge level.
2. **Find a surface.** Use the sphere teaching scene to explain its exact empty-distance ball, then compare a fractal. Pause a step and ask where the next query will be.
3. **Make a reliable picture from random answers.** Watch several estimates of the same pixel. Ask how many samples are needed to halve typical noise: approximately four times as many, because noise decreases like `1/√N` under finite-variance assumptions.

For an interested visitor, compare `c = 0.24` and `c = 0.26` in the real quadratic recurrence. The fixed-point equation `z = z² + c` connects the transition at `c = 1/4` to familiar quadratics.

The printable [A1 poster](poster/mandelbulb-poster.pdf) develops these ideas with short activities. Its [LaTeX source](poster/main.tex) contains diagrams, not invented application screenshots.

## Development

```sh
npm run check
npm run test:e2e
npm run poster:check
# Optional 30-minute automated two-window rehearsal:
npm run test:soak
```

The poster needs LuaLaTeX, latexmk, the TeX Gyre and Latin Modern fonts, Poppler tools, and ripgrep. Build it with `npm run poster`. Browser tests need Playwright's Chromium (`npm run test:e2e:install`) and actual WebGPU support for GPU-specific checks. A GPU-dependent skipped test is not hardware validation.

See [outline.md](outline.md) for the application boundaries and mathematical invariants, and [the validation record](docs/validation.md) for the tested hardware and rehearsal results. The scene tests compare finite folded fields with independently constructed low-order solids; they do not merely inspect shader source strings.

This exhibit replaces the old Mandelbrot landscape, animation recorder, automatic depth tours, and offline production library. It does not read, migrate, or delete the previous animation database or video files. The prior implementation and formats remain in Git history.
