import {
  assignFaceDetectionTracks,
  predictFaceTrackBox,
} from './faceTracking';
import type { VideoFaceBox } from '@/lib/faceOverlayGeometry';

const MAX_BOX_SUPPORT_MS = 600;
const MAX_HISTORY = 64;
const MAX_PREDICTION_MS = 400;

export type FaceOverlayStatus =
  | 'recognized'
  | 'unknown'
  | 'scanning'
  | 'quality_rejected'
  | 'processing_failed';

export interface DecoupledRecognitionResult {
  box: VideoFaceBox;
  student: { id: string; name: string } | null;
  status: FaceOverlayStatus;
  diagnostic: {
    reason?: string;
    timeToConfirmMs?: number;
    scansUsed?: number;
  };
}

export interface DecoupledFaceOverlayTrack {
  id: string;
  box: VideoFaceBox;
  velocityX: number;
  velocityY: number;
  lastSeenAt: number;
  studentId: string | null;
  history: VideoFaceBox[];
  recognition: DecoupledRecognitionResult | null;
  status: FaceOverlayStatus;
}

export class FaceDecoupledOverlay {
  private tracks: DecoupledFaceOverlayTrack[] = [];
  private nextTrackId = 1;
  private lastDetectionResultAt = Number.NEGATIVE_INFINITY;

  updateDetections(detections: readonly VideoFaceBox[], now: number): void {
    if (detections.length === 0) return;
    const detectionResultAt = Math.max(
      ...detections.map(box => box.detectionResultAt ?? box.frameCapturedAt ?? now)
    );
    if (detectionResultAt <= this.lastDetectionResultAt) return;
    this.lastDetectionResultAt = detectionResultAt;
    this.tracks = this.tracks.filter(
      track => detectionResultAt - track.lastSeenAt <= MAX_BOX_SUPPORT_MS
    );

    const assignments = assignFaceDetectionTracks(
      detections.map(({ x, y, width, height }) => ({ x, y, width, height })),
      this.tracks.map(track => ({
        box: track.box,
        velocityX: track.velocityX,
        velocityY: track.velocityY,
        lastSeenAt: track.lastSeenAt,
        studentId: track.studentId,
      })),
      detections.map(() => null),
      detectionResultAt
    );
    const usedTracks = new Set<number>();
    detections.forEach((box, detectionIndex) => {
      const trackIndex = assignments[detectionIndex];
      let track = trackIndex === null || trackIndex === undefined
        ? undefined
        : this.tracks[trackIndex];
      if (track && trackIndex !== null && trackIndex !== undefined) usedTracks.add(trackIndex);
      if (!track) {
        track = {
          id: `overlay-face-${this.nextTrackId++}`,
          box,
          velocityX: 0,
          velocityY: 0,
          lastSeenAt: detectionResultAt,
          studentId: null,
          history: [],
          recognition: null,
          status: 'scanning',
        };
        this.tracks.push(track);
      } else {
        const previousAt = track.box.frameCapturedAt ?? track.lastSeenAt;
        const currentAt = box.frameCapturedAt ?? detectionResultAt;
        const elapsed = currentAt - previousAt;
        if (elapsed > 0) {
          track.velocityX = (box.x - track.box.x) / elapsed;
          track.velocityY = (box.y - track.box.y) / elapsed;
        }
        track.box = box;
        track.lastSeenAt = detectionResultAt;
      }
      track.history = [...track.history, box].slice(-MAX_HISTORY);
    });

    this.tracks = this.tracks.filter((track, index) =>
      usedTracks.has(index) || track.lastSeenAt === detectionResultAt ||
      detectionResultAt - track.lastSeenAt <= MAX_BOX_SUPPORT_MS
    );
  }

  attachRecognition(results: readonly DecoupledRecognitionResult[]): void {
    const groups = new Map<number, DecoupledRecognitionResult[]>();
    for (const result of results) {
      const captureTime = result.box.frameCapturedAt;
      if (captureTime === undefined) continue;
      groups.set(captureTime, [...(groups.get(captureTime) ?? []), result]);
    }

    for (const [captureTime, frameResults] of groups) {
      const candidates = this.tracks.flatMap(track => {
        const snapshot = track.history.find(box => box.frameCapturedAt === captureTime);
        return snapshot ? [{ track, box: snapshot }] : [];
      });
      if (candidates.length === 0) continue;
      const assignments = assignFaceDetectionTracks(
        frameResults.map(result => result.box),
        candidates.map(({ track, box }) => ({
          box,
          velocityX: 0,
          velocityY: 0,
          lastSeenAt: captureTime,
          studentId: track.studentId,
        })),
        frameResults.map(result => result.student?.id ?? null),
        captureTime
      );
      frameResults.forEach((result, index) => {
        const candidate = candidates[assignments[index] ?? -1];
        if (!candidate) return;
        if (result.status === 'scanning' && candidate.track.recognition?.student) return;
        candidate.track.recognition = result;
        candidate.track.studentId = result.student?.id ?? candidate.track.studentId;
        candidate.track.status = result.status;
      });
    }
  }

  reset(): void {
    this.tracks = [];
    this.lastDetectionResultAt = Number.NEGATIVE_INFINITY;
  }

  getVisible(now: number): DecoupledFaceOverlayTrack[] {
    this.tracks = this.tracks.filter(track => now - track.lastSeenAt <= MAX_BOX_SUPPORT_MS);
    return this.tracks.map(track => ({
      ...track,
      box: {
        ...track.box,
        ...predictFaceTrackBox(
          track.box,
          track.velocityX,
          track.velocityY,
          track.lastSeenAt,
          now,
          MAX_PREDICTION_MS
        ),
      },
      recognition: track.recognition,
      studentId: track.studentId,
      status: track.recognition?.status ?? 'scanning',
    }));
  }
}

export function areDecoupledOverlayTracksEqual(
  first: readonly DecoupledFaceOverlayTrack[],
  second: readonly DecoupledFaceOverlayTrack[]
): boolean {
  return first.length === second.length && first.every((track, index) => {
    const other = second[index]!;
    return track.id === other.id &&
      track.box.x === other.box.x &&
      track.box.y === other.box.y &&
      track.box.width === other.box.width &&
      track.box.height === other.box.height &&
      track.box.detectionResultAt === other.box.detectionResultAt &&
      track.status === other.status &&
      track.recognition?.student?.id === other.recognition?.student?.id &&
      track.recognition?.diagnostic.reason === other.recognition?.diagnostic.reason;
  });
}
