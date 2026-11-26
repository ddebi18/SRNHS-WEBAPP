import { describe, expect, it } from 'vitest';
import { getFaceLivenessMode } from '@/features/attendance/lib/faceOptimizationFlags';
import { FaceLivenessShadowObserver } from '@/features/attendance/lib/faceLivenessShadow';

const region = (offset = 0) => ({
  x: 10,
  y: 20,
  width: 100,
  height: 100,
  detectorSource: 'scrfd' as const,
  landmarks: [
    [30 + offset, 50],
    [70 + offset, 50],
    [50 + offset, 70],
    [35 + offset, 90],
    [65 + offset, 90],
  ] as [number, number][],
});

describe('face liveness shadow observer', () => {
  it('defaults the mode to off and accepts only explicit shadow mode', () => {
    expect(getFaceLivenessMode()).toBe('off');
    expect(getFaceLivenessMode('shadow')).toBe('shadow');
    expect(getFaceLivenessMode('enabled')).toBe('off');
  });

  it('measures normalized landmark motion without issuing a liveness verdict', () => {
    const observer = new FaceLivenessShadowObserver();
    expect(observer.observe('track-1', null, region(), 1000)).toMatchObject({
      status: 'first_observation',
      reason: 'new_track',
      normalizedLandmarkMotion: null,
    });

    const next = observer.observe('track-1', null, region(5), 1200);
    expect(next.status).toBe('observed');
    if (next.status === 'observed') {
      expect(next.normalizedLandmarkMotion).toBeCloseTo(0.05);
    }
    expect(next).not.toHaveProperty('passed');
    expect(next).not.toHaveProperty('isLive');
  });

  it('starts fresh when the track identity changes or its history expires', () => {
    const observer = new FaceLivenessShadowObserver();
    observer.observe('track-1', 'student-a', region(), 1000);
    expect(observer.observe('track-1', 'student-b', region(5), 1200).status).toBe('first_observation');
    expect(observer.observe('track-1', 'student-b', region(8), 6500).status).toBe('first_observation');
  });

  it('clears state when landmarks are unavailable or the track disappears', () => {
    const observer = new FaceLivenessShadowObserver();
    observer.observe('track-1', null, region(), 1000);
    expect(observer.observe('track-1', null, { ...region(), detectorSource: 'fallback' }, 1200))
      .toMatchObject({ status: 'unavailable', reason: 'non_scrfd_detector' });
    expect(observer.observe('track-1', null, region(), 1400).status).toBe('first_observation');

    observer.retainTracks(new Set(), 1500);
    expect(observer.observe('track-1', null, region(5), 1600).status).toBe('first_observation');
  });

  it('rejects invalid keypoint coordinates as unavailable telemetry', () => {
    const observer = new FaceLivenessShadowObserver();
    const invalidRegion = {
      ...region(),
      landmarks: [[Number.NaN, 20] as [number, number], ...region().landmarks.slice(1)],
    };
    expect(observer.observe('track-1', null, invalidRegion, 1000))
      .toMatchObject({ status: 'unavailable', reason: 'invalid_keypoint_coordinates' });
  });

  it('reports identity changes and sample gaps as fresh baselines', () => {
    const observer = new FaceLivenessShadowObserver();
    observer.observe('track-1', 'student-a', region(), 1000);
    expect(observer.observe('track-1', 'student-b', region(), 1200))
      .toMatchObject({ status: 'first_observation', reason: 'identity_changed' });
    expect(observer.observe('track-1', 'student-b', region(), 6500))
      .toMatchObject({ status: 'first_observation', reason: 'sample_gap_exceeded' });
    expect(observer.observe('track-1', 'student-b', region(), 6400))
      .toMatchObject({ status: 'first_observation', reason: 'non_increasing_timestamp' });
  });
});
