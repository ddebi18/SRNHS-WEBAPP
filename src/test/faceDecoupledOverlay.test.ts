import { describe, expect, it } from 'vitest';
import {
  FaceDecoupledOverlay,
  type DecoupledRecognitionResult,
} from '@/features/attendance/lib/faceDecoupledOverlay';
import { getFaceDecoupledBoxesEnabled } from '@/features/attendance/lib/faceOptimizationFlags';

const box = (x: number, capturedAt: number, detectedAt = capturedAt + 10) => ({
  x,
  y: 80,
  width: 60,
  height: 70,
  videoWidth: 640,
  videoHeight: 480,
  frameCapturedAt: capturedAt,
  detectionResultAt: detectedAt,
  frameTimestamp: capturedAt / 1000,
});

describe('decoupled face overlay', () => {
  it('keeps the feature flag off unless explicitly enabled', () => {
    expect(getFaceDecoupledBoxesEnabled()).toBe(false);
    expect(getFaceDecoupledBoxesEnabled('true')).toBe(true);
    expect(getFaceDecoupledBoxesEnabled('false')).toBe(false);
  });

  it('predicts a moving box and caps extrapolation at 400ms', () => {
    const overlay = new FaceDecoupledOverlay();
    overlay.updateDetections([box(100, 1000)], 1010);
    overlay.updateDetections([box(120, 1200)], 1210);

    expect(overlay.getVisible(1310)[0]?.box.x).toBeCloseTo(130);
    expect(overlay.getVisible(1700)[0]?.box.x).toBeCloseTo(160);
  });

  it('drops tracks after 600ms without new detection support', () => {
    const overlay = new FaceDecoupledOverlay();
    overlay.updateDetections([box(100, 1000)], 1010);

    expect(overlay.getVisible(1609)).toHaveLength(1);
    expect(overlay.getVisible(1611)).toHaveLength(0);
  });

  it('attaches recognition to the matching track without replacing its current box', () => {
    const overlay = new FaceDecoupledOverlay();
    overlay.updateDetections([box(100, 1000)], 1010);
    overlay.updateDetections([box(130, 1200)], 1210);
    const result: DecoupledRecognitionResult = {
      box: box(100, 1000),
      student: { id: 'student-a', name: 'Student A' },
      status: 'recognized',
      diagnostic: {},
    };

    overlay.attachRecognition([result]);
    const visible = overlay.getVisible(1220);
    expect(visible).toHaveLength(1);
    expect(visible[0]?.box.x).toBeGreaterThan(130);
    expect(visible[0]?.recognition?.student?.id).toBe('student-a');
  });

  it('keeps recognition attached to the correct track when two detections reverse order', () => {
    const overlay = new FaceDecoupledOverlay();
    const first = [box(100, 1000), box(300, 1000)];
    overlay.updateDetections(first, 1010);
    const recognitionResults: DecoupledRecognitionResult[] = [
      { box: first[0]!, student: { id: 'student-a', name: 'A' }, status: 'recognized', diagnostic: {} },
      { box: first[1]!, student: { id: 'student-b', name: 'B' }, status: 'recognized', diagnostic: {} },
    ];
    overlay.attachRecognition(recognitionResults);
    overlay.updateDetections([box(140, 1100), box(260, 1100)], 1110);
    overlay.updateDetections([box(180, 1200), box(220, 1200)], 1210);
    overlay.updateDetections([box(180, 1300), box(220, 1300)], 1310);

    expect(overlay.getVisible(1310).map(track => [
      track.recognition?.student?.id,
      track.box.x,
    ])).toEqual([
      ['student-a', 220],
      ['student-b', 180],
    ]);
  });

  it('shows new tracks as scanning before any recognition result arrives', () => {
    const overlay = new FaceDecoupledOverlay();
    overlay.updateDetections([box(100, 1000)], 1010);

    expect(overlay.getVisible(1010)[0]?.status).toBe('scanning');
  });
});
