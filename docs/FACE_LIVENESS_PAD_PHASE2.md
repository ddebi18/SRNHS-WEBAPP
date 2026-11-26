# Face Liveness / PAD — Phase 2 (Shadow Telemetry) Spec

## Status
- **Phase 0/1 (stabilization):** materially stabilized in supported scenarios (recovery/cadence/track continuity/shadow comparability improved; speed accepted). Residual `no_face_in_crop`/misalignment can still occur under extreme pose, scale, occlusion, or small/secondary faces.
- **Phase 2 (shadow-only passive RGB PAD telemetry):** **implemented (prototype/telemetry-ready)** in `src/features/attendance/hooks/useFaceRecognition.ts`. Not a liveness verdict and not enforcement.
- **Phase 3/4:** gated (see below). **Not implemented.**

## Guardrails (must remain true)
- No changes to `FACENET_DISTANCE_THRESHOLD` (0.43), recognition/matching, attendance writes, confirmation, or enforcement.
- `VITE_FACE_LIVENESS_MODE=shadow` only: telemetry/analysis, **no verdict, no attendance impact**.
- **Landmark motion ≠ liveness or spoof resistance.** PAD-shadow signals are observational inputs only.
- All outputs labeled `pad:"not_evaluated"`, `enforcement:"none"` and must not influence `resolveMatch`, track/UI status, or attendance.

## Runtime signals (10s window, shadow mode)
Emitted after existing `[FaceLiveness] Shadow telemetry`:
- `[FaceLiveness][PAD-shadow] (not verdict, no enforcement)` (object)
- `[FaceLiveness][PAD-shadow] (compact)` (JSON)

Payload (from existing pipeline/counters; no new capture):
- `mode:"shadow"`, `pad:"not_evaluated"`, `enforcement:"none"`, `note` (observational only)
- `scans`, `faces`, `scansWithFaces`
- `trackContinuity`: `tracksObserved`, `trackObservations`, `keypointSamplesCollected`, `motionSamples`, `baselineReasons`, `samplesDiscarded`, `observerSkippedFaces`, `continuityStable`
  - `continuityStable = (no baseline reasons, no discards, no missing_track skips)`
- `motion`: `normalizedMotionAverage`, `normalizedMotionP90`, `motionCoverage = motionSamples / keypointSamplesCollected` (or null)
- `descriptorOutcomes`: `descriptor|failed|quality_rejected|skipped`, `successRate`
- `cropTelemetry`: `attempts`, `failureCounts`, `successByStep`
- `observationQuality`: `insufficient | unstable | baseline_ok | strong_baseline` (analysis label only)
  - `insufficient`: no meaningful samples (`scans==0` or `keypointSamplesCollected < 3`)
  - `unstable`: scans present but little/no comparable motion or descriptor success
  - `baseline_ok`: some comparable motion or descriptor success present
  - `strong_baseline`: `continuityStable && motionSamples >= 3 && descriptorSuccessRate >= 0.25`

## Supported scope (passive RGB, current flow)
- Cooperative single-user, frontal-to-moderate pose, conditions where detection/crop/recognition baseline is stable.
- Signals derived from existing SCRFD landmarks/regions, track continuity, crop/retry outcomes, and descriptor outcomes.

## Out of scope / limitations (not claimed)
- No detection/guarantee against print, replay/video, screen, depth, 3D mask, or adversarial spoofs.
- No cross-device/generalization claim; confounded by pose extremes, occlusion, distance/scale, motion blur, lighting, small/secondary faces, and `no_face_in_crop`/misalignment.
- `continuityStable:false` or low `descriptorSuccessRate` in a window can reflect tracking/crop conditions (e.g. multi-face, skips, small faces), not spoofing.

## Calibration / Phase 2 closure checklist
Collect `[FaceLiveness] Shadow telemetry (compact)` and `[FaceLiveness][PAD-shadow] (compact)` plus distances and `Page-open to first successful recognition` for:
1. Steady single-face (20–30s, pause-and-scan)
2. Slow natural head movement
3. Faster movement / walking (supported range)
4. Brief occlusion/hand-away and return
5. Multi-face
6. Distance/pose/lighting extremes (expected degradation)

**Close Phase 2 when:** steady/baseline scenarios show sustained comparable motion/continuity with stable, interpretable `observationQuality` bands and no disruption to recognition/attendance; residual failure modes documented. Produce go/no-go summary from collected windows.

## Phase 3 / Phase 4 gates (blocked until approved)
- **Phase 3 (optional UI hint only):** shadow-derived, non-blocking, clearly labeled, no enforcement, no attendance impact. Separate tested integration.
- **Phase 4 (any enforcement/integration):** only after explicit approval, validated signals in supported scope, defined false-positive/negative handling and fallback, and separate tested changes. Default remains no impact.

## Implementation notes
- Phase 0/1 stabilization preserved: recovery chain/budgets, scan cadence/cooldown, track retention/assignment, early shadow sampling, 5s comparable-sample gap/retain semantics, `willReadFrequently` contexts.
- `cropTelemetry.failureCounts/successByStep` in PAD-shadow are accumulated per crop attempt within descriptor-outcome accounting; use alongside existing crop logs/aggregates for diagnosis.
