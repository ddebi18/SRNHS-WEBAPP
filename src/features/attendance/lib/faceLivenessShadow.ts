import type { FaceDetectionRegion } from './faceNetEngine';

const MAX_SAMPLE_GAP_MS = 5000;
const KEYPOINT_COUNT = 5;

export type FaceLivenessShadowObservation =
  | {
      status: 'unavailable';
      reason:
        | 'non_scrfd_detector'
        | 'invalid_geometry_or_timestamp'
        | 'missing_keypoints'
        | 'invalid_keypoint_coordinates';
      normalizedLandmarkMotion: null;
    }
  | {
      status: 'first_observation';
      reason: 'new_track' | 'identity_changed' | 'non_increasing_timestamp' | 'sample_gap_exceeded';
      normalizedLandmarkMotion: null;
    }
  | { status: 'observed'; normalizedLandmarkMotion: number };

interface PreviousObservation {
  identity: string | null;
  timestamp: number;
  normalizedLandmarks: Array<[number, number]>;
}

export class FaceLivenessShadowObserver {
  private readonly previousByTrack = new Map<string, PreviousObservation>();

  observe(
    trackId: string,
    identity: string | null,
    region: FaceDetectionRegion,
    timestamp: number
  ): FaceLivenessShadowObservation {
    const { x, y, width, height, landmarks } = region;
    const unavailable = (reason: Extract<FaceLivenessShadowObservation, { status: 'unavailable' }>['reason']) => {
      this.previousByTrack.delete(trackId);
      return { status: 'unavailable' as const, reason, normalizedLandmarkMotion: null };
    };
    if (region.detectorSource !== 'scrfd') return unavailable('non_scrfd_detector');
    if (![x, y, width, height, timestamp].every(Number.isFinite) || width <= 0 || height <= 0) {
      return unavailable('invalid_geometry_or_timestamp');
    }
    if (!landmarks || landmarks.length < KEYPOINT_COUNT) return unavailable('missing_keypoints');
    if (landmarks.slice(0, KEYPOINT_COUNT).some(point =>
      !point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])
    )) return unavailable('invalid_keypoint_coordinates');

    const normalizedLandmarks = landmarks.slice(0, KEYPOINT_COUNT).map(([px, py]) => [
      (px - x) / width,
      (py - y) / height,
    ] as [number, number]);
    const previous = this.previousByTrack.get(trackId);
    this.previousByTrack.set(trackId, { identity, timestamp, normalizedLandmarks });

    if (!previous) return { status: 'first_observation', reason: 'new_track', normalizedLandmarkMotion: null };
    if (previous.identity !== identity) {
      return { status: 'first_observation', reason: 'identity_changed', normalizedLandmarkMotion: null };
    }
    if (timestamp <= previous.timestamp) {
      return { status: 'first_observation', reason: 'non_increasing_timestamp', normalizedLandmarkMotion: null };
    }
    if (timestamp - previous.timestamp > MAX_SAMPLE_GAP_MS) {
      return { status: 'first_observation', reason: 'sample_gap_exceeded', normalizedLandmarkMotion: null };
    }

    const normalizedLandmarkMotion = normalizedLandmarks.reduce((total, point, index) => {
      const previousPoint = previous.normalizedLandmarks[index]!;
      return total + Math.hypot(point[0] - previousPoint[0], point[1] - previousPoint[1]);
    }, 0) / KEYPOINT_COUNT;

    return { status: 'observed', normalizedLandmarkMotion };
  }

  retainTracks(activeTrackIds: ReadonlySet<string>, timestamp: number): void {
    for (const [trackId, previous] of this.previousByTrack) {
      if (!activeTrackIds.has(trackId)) {
        this.previousByTrack.delete(trackId);
      } else if (timestamp - previous.timestamp > MAX_SAMPLE_GAP_MS) {
        // Keep active tracks observable; observe() will start a fresh baseline if the gap is too large.
        this.previousByTrack.delete(trackId);
      }
    }
  }
}
