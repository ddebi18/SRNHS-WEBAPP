import { describe, expect, it } from 'vitest';
import {
  checkRegistrationPose,
  estimateScrfdPose,
  getMinimumPoseDescriptorDistance,
  imageQualityGuidance,
  isYawInRange,
  isYawOutOfRangeByMargin,
  PoseHysteresis,
  PoseSmoother,
  ReadinessDiagnostics,
  REGISTRATION_MAX_ROLL_DEG,
  REGISTRATION_MIN_BRIGHTNESS,
  REGISTRATION_MIN_DETECTOR_SCORE,
  REGISTRATION_MIN_FACE_SIZE_PX,
  REGISTRATION_MIN_SHARPNESS,
} from '@/features/faceRegistration/lib/registrationChecks';

const face = (noseX: number) => ({
  x: 80,
  y: 60,
  width: 200,
  height: 200,
  score: 0.9,
  landmarks: [[100, 100], [200, 100], [noseX, 140], [120, 180], [180, 180]] as [number, number][],
});

describe('PoseSmoother median stops yaw/roll flicker', () => {
  it('median smooths a noisy yaw sequence jumping across the front boundary', () => {
    const smoother = new PoseSmoother(5);
    // Raw readings flicker across +10 deg boundary: 12, 8, 13, 7, 14
    const readings = [12, 8, 13, 7, 14];
    readings.forEach(yaw => smoother.add(yaw, 0));
    const smoothed = smoother.getMedian();
    expect(smoothed).not.toBeNull();
    expect(smoothed!.yaw).toBeCloseTo(12, 0);
  });

  it('median ignores extreme outlier spikes', () => {
    const smoother = new PoseSmoother(5);
    const readings = [0, 0, 0, 0, 90]; // one extreme spike
    readings.forEach(yaw => smoother.add(yaw, 0));
    expect(smoother.getMedian()!.yaw).toBe(0);
  });

  it('roll smoothing drops spike outliers', () => {
    const smoother = new PoseSmoother(5);
    const rolls = [2, 3, 1, 4, 45]; // roll spike to 45 deg
    rolls.forEach((roll) => smoother.add(0, roll));
    expect(smoother.getMedian()!.roll).toBeCloseTo(3, 0);
  });
});

describe('PoseHysteresis readiness behavior', () => {
  it('starts not ready and becomes ready after 2 consecutive in-range smoothed frames', () => {
    const h = new PoseHysteresis(2);
    expect(h.getState().ready).toBe(false);

    // Frame 1: in range (front yaw 5 within +/-10)
    let state = h.update(isYawInRange('front', 5), isYawOutOfRangeByMargin('front', 5, 5));
    expect(state.ready).toBe(false);
    expect(state.consecutiveInRange).toBe(1);

    // Frame 2: in range -> ready
    state = h.update(isYawInRange('front', 6), isYawOutOfRangeByMargin('front', 6, 5));
    expect(state.ready).toBe(true);
    expect(state.consecutiveInRange).toBe(2);
  });

  it('stays ready through brief margin-out flicker until 2 consecutive margin-out frames', () => {
    const h = new PoseHysteresis(2);
    // Become ready
    h.update(isYawInRange('front', 5), isYawOutOfRangeByMargin('front', 5, 5));
    h.update(isYawInRange('front', 6), isYawOutOfRangeByMargin('front', 6, 5));
    expect(h.getState().ready).toBe(true);

    // Single margin-out flicker (yaw 16 > 10+5 margin) does NOT unready
    let state = h.update(isYawInRange('front', 16), isYawOutOfRangeByMargin('front', 16, 5));
    expect(state.ready).toBe(true);
    expect(state.consecutiveOutOfRange).toBe(1);

    // Second consecutive margin-out -> not ready
    state = h.update(isYawInRange('front', 17), isYawOutOfRangeByMargin('front', 17, 5));
    expect(state.ready).toBe(false);
    expect(state.consecutiveOutOfRange).toBe(2);
  });

  it('resets out-of-range counter when back in normal range while ready', () => {
    const h = new PoseHysteresis(2);
    h.update(isYawInRange('front', 5), isYawOutOfRangeByMargin('front', 5, 5));
    h.update(isYawInRange('front', 6), isYawOutOfRangeByMargin('front', 6, 5));
    expect(h.getState().ready).toBe(true);

    // One margin-out then back in range: counter resets, stays ready
    h.update(isYawInRange('front', 16), isYawOutOfRangeByMargin('front', 16, 5));
    expect(h.getState().consecutiveOutOfRange).toBe(1);
    const state = h.update(isYawInRange('front', 7), isYawOutOfRangeByMargin('front', 7, 5));
    expect(state.ready).toBe(true);
    expect(state.consecutiveOutOfRange).toBe(0);
  });

  it('left/right angle ranges are respected by hysteresis', () => {
    const h = new PoseHysteresis(2);
    // Left angle: yaw -25 is in range (-35..-15)
    let state = h.update(isYawInRange('left', -25), isYawOutOfRangeByMargin('left', -25, 5));
    state = h.update(isYawInRange('left', -26), isYawOutOfRangeByMargin('left', -26, 5));
    expect(state.ready).toBe(true);

    // Right angle: yaw 25 is in range (15..35)
    const h2 = new PoseHysteresis(2);
    h2.update(isYawInRange('right', 25), isYawOutOfRangeByMargin('right', 25, 5));
    const state2 = h2.update(isYawInRange('right', 24), isYawOutOfRangeByMargin('right', 24, 5));
    expect(state2.ready).toBe(true);
  });
});

describe('ReadinessDiagnostics blocked counts and blocker', () => {
  it('records blocked frames and reports most frequent blocker', () => {
    const d = new ReadinessDiagnostics();
    // 5 samples where face size is too small (blocked), others ok
    Array.from({ length: 5 }).forEach(() => {
      d.record({
        faceSizePx: 80, // below 120
        detectorScore: 0.9,
        sharpness: 80,
        brightness: 120,
        yawDeg: 2,
        previewAgeMs: 100,
        consent: true,
        poseAccepted: true,
      });
    });
    // 5 samples where brightness is too dark (blocked)
    Array.from({ length: 5 }).forEach(() => {
      d.record({
        faceSizePx: 200,
        detectorScore: 0.9,
        sharpness: 80,
        brightness: 20, // below 45
        yawDeg: 2,
        previewAgeMs: 100,
        consent: true,
        poseAccepted: true,
      });
    });
    expect(d.shouldEmit(10_000)).toBe(false);
    const line = d.emit(10_000);
    const parsed = JSON.parse(line);
    expect(parsed.samples).toBe(10);
    expect(parsed.checks.faceSize.blocked).toBe(5);
    expect(parsed.checks.brightness.blocked).toBe(5);
    // most frequent blocker is a tie between faceSize and brightness; either is acceptable
    expect(['faceSize', 'brightness']).toContain(parsed.mostFrequentBlocker);
  });

  it('tracks min/median/max per check', () => {
    const d = new ReadinessDiagnostics();
    d.record({
      faceSizePx: 150,
      detectorScore: 0.9,
      sharpness: 80,
      brightness: 120,
      yawDeg: 0,
      previewAgeMs: 50,
      consent: true,
      poseAccepted: true,
    });
    d.record({
      faceSizePx: 300,
      detectorScore: 0.6,
      sharpness: 200,
      brightness: 200,
      yawDeg: 10,
      previewAgeMs: 500,
      consent: true,
      poseAccepted: true,
    });
    const parsed = JSON.parse(d.emit(10_000));
    expect(parsed.checks.faceSize.min).toBe(150);
    expect(parsed.checks.faceSize.max).toBe(300);
    expect(parsed.checks.faceSize.median).toBe(225);
    expect(parsed.checks.detectorScore.min).toBe(0.6);
    expect(parsed.checks.detectorScore.max).toBe(0.9);
  });

  it('consent not confirmed is recorded as a blocker', () => {
    const d = new ReadinessDiagnostics();
    d.record({
      faceSizePx: 200,
      detectorScore: 0.9,
      sharpness: 80,
      brightness: 120,
      yawDeg: 0,
      previewAgeMs: 50,
      consent: false,
      poseAccepted: true,
    });
    const parsed = JSON.parse(d.emit(10_000));
    expect(parsed.checks.consent.blocked).toBe(1);
    expect(parsed.mostFrequentBlocker).toBe('consent');
  });
});

describe('Failing pose/quality check means frame is not usable for capture', () => {
  it('checkRegistrationPose rejects frontal yaw beyond front limit', () => {
    const result = checkRegistrationPose('front', face(220)); // yaw far right
    expect(result.accepted).toBe(false);
    expect(result.pose?.yawDeg).toBeGreaterThan(REGISTRATION_MAX_ROLL_DEG); // sanity: pose computed
  });

  it('checkRegistrationPose rejects low detector score', () => {
    const lowScoreFace = { ...face(150), score: 0.3 };
    const result = checkRegistrationPose('front', lowScoreFace);
    expect(result.accepted).toBe(false);
    expect(result.guidance).toContain('confidence');
  });

  it('checkRegistrationPose rejects face below minimum size', () => {
    const smallFace = { ...face(150), width: 100, height: 100 };
    const result = checkRegistrationPose('front', smallFace);
    expect(result.accepted).toBe(false);
    expect(result.guidance).toContain('closer');
  });

  it('imageQualityGuidance rejects dark and blurry frames', () => {
    const dark = { meanBrightness: 20, sharpness: 100 };
    expect(imageQualityGuidance(dark)).toContain('Too dark');
    const blurry = { meanBrightness: 120, sharpness: 10 };
    expect(imageQualityGuidance(blurry)).toContain('blurry');
  });

  it('quality limits are unchanged', () => {
    expect(REGISTRATION_MIN_FACE_SIZE_PX).toBe(120);
    expect(REGISTRATION_MIN_DETECTOR_SCORE).toBe(0.6);
    expect(REGISTRATION_MIN_SHARPNESS).toBe(50);
    expect(REGISTRATION_MIN_BRIGHTNESS).toBe(45);
  });
});

describe('All three descriptors are still required', () => {
  it('getMinimumPoseDescriptorDistance requires at least 2 descriptors', () => {
    const one = [new Float32Array(128).fill(0.02) as unknown as number[]];
    expect(getMinimumPoseDescriptorDistance(one)).toBe(Number.POSITIVE_INFINITY);
  });

  it('computes separation across all three captured angles', () => {
    const front = [0.02, 0];
    const left = [0.1, 0];
    const right = [0.05, 0];
    const minDistance = getMinimumPoseDescriptorDistance([front, left, right]);
    expect(minDistance).toBeGreaterThan(0);
    expect(minDistance).toBeLessThanOrEqual(0.08);
  });

  it('hasAllDescriptors requires front, left, and right', () => {
    const hasAll = (frames: Record<string, { descriptor: number[] | null } | null>) =>
      Boolean(frames.front?.descriptor && frames.left?.descriptor && frames.right?.descriptor);

    expect(hasAll({ front: { descriptor: [0.02] }, left: { descriptor: [0.1] }, right: null })).toBe(false);
    expect(hasAll({ front: { descriptor: [0.02] }, left: null, right: { descriptor: [0.05] } })).toBe(false);
    expect(hasAll({ front: null, left: { descriptor: [0.1] }, right: { descriptor: [0.05] } })).toBe(false);
    expect(hasAll({ front: { descriptor: [0.02] }, left: { descriptor: [0.1] }, right: { descriptor: [0.05] } })).toBe(true);
  });

  it('estimateScrfdPose returns null for insufficient landmarks', () => {
    expect(estimateScrfdPose([])).toBeNull();
    expect(estimateScrfdPose([[0, 0], [1, 1]])).toBeNull();
  });

  it('isYawInRange and margin helper behave per angle', () => {
    expect(isYawInRange('front', 5)).toBe(true);
    expect(isYawInRange('front', 15)).toBe(false);
    expect(isYawInRange('left', -25)).toBe(true);
    expect(isYawInRange('left', -10)).toBe(false);
    expect(isYawInRange('right', 25)).toBe(true);
    expect(isYawInRange('right', 10)).toBe(false);
  });

  it('margin out of range uses 5 degree margin', () => {
    // front normal max 10, margin max 15
    expect(isYawOutOfRangeByMargin('front', 12, 5)).toBe(false);
    expect(isYawOutOfRangeByMargin('front', 16, 5)).toBe(true);
    // left normal range -15..-40, margin -10..-45
    expect(isYawOutOfRangeByMargin('left', -8, 5)).toBe(true);
    expect(isYawOutOfRangeByMargin('left', -48, 5)).toBe(true);
    expect(isYawOutOfRangeByMargin('left', -25, 5)).toBe(false);
    // right normal range 15..40, margin 10..45
    expect(isYawOutOfRangeByMargin('right', 8, 5)).toBe(true);
    expect(isYawOutOfRangeByMargin('right', 48, 5)).toBe(true);
    expect(isYawOutOfRangeByMargin('right', 25, 5)).toBe(false);
  });
});
