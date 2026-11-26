import { euclideanDistance } from '@/features/attendance/lib/faceNetMatcher';
import type { CaptureAngle } from '../types';

export const FACE_REGISTRATION_POSE_CHECK_ENABLED =
  import.meta.env.VITE_FACE_REGISTRATION_POSE_CHECK?.toLowerCase() !== 'false';

export const REGISTRATION_MIN_FACE_SIZE_PX = 120;
export const REGISTRATION_MIN_DETECTOR_SCORE = 0.6;
export const REGISTRATION_MIN_SHARPNESS = 50;
export const REGISTRATION_MIN_BRIGHTNESS = 45;
export const REGISTRATION_MAX_ROLL_DEG = 15;
export const REGISTRATION_FRONT_MAX_YAW_DEG = 10;

export const REGISTRATION_SIDE_YAW_MIN_DEG = (() => {
  const v = Number(import.meta.env.VITE_FACE_REG_SIDE_YAW_MIN);
  return Number.isFinite(v) && v >= 0 ? v : 15;
})();

export const REGISTRATION_SIDE_YAW_MAX_DEG = (() => {
  const v = Number(import.meta.env.VITE_FACE_REG_SIDE_YAW_MAX);
  return Number.isFinite(v) && v >= 0 ? v : 40;
})();

export const REGISTRATION_MIN_POSE_DESCRIPTOR_DISTANCE = 0.08;

export interface RegistrationFaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  score?: number;
  landmarks?: [number, number][];
  detectionResultAt?: number;
}

export interface FacePose {
  yawDeg: number;
  rollDeg: number;
}

export interface RegistrationPoseCheck {
  accepted: boolean;
  guidance: string;
  pose: FacePose | null;
}

export interface ImageQuality {
  meanBrightness: number;
  sharpness: number;
}

export interface ImageQualityTimings {
  qualityCopyMs: number;
  brightnessMs: number;
  sharpnessMs: number;
}

export interface RegistrationCapturePreview {
  angle: CaptureAngle;
  canvas: HTMLCanvasElement;
  sampledAt: number;
  face: RegistrationFaceBox;
  poseCheck: RegistrationPoseCheck;
  quality: ImageQuality | null;
  frameCopyMs: number;
  poseMs: number;
  qualityCopyMs: number;
  brightnessMs: number;
  sharpnessMs: number;
}

export function getRegistrationPreviewAgeMs(
  preview: RegistrationCapturePreview | null,
  now = performance.now()
): number {
  return preview
    ? now - (preview.face.detectionResultAt ?? preview.sampledAt)
    : Number.POSITIVE_INFINITY;
}

export function estimateScrfdPose(landmarks?: [number, number][]): FacePose | null {
  if (!landmarks || landmarks.length < 3) return null;
  const [leftEye, rightEye, nose] = landmarks;
  if (
    !leftEye || !rightEye || !nose ||
    ![...leftEye, ...rightEye, ...nose].every(Number.isFinite)
  ) return null;

  const leftEyeDistance = Math.hypot(nose[0] - leftEye[0], nose[1] - leftEye[1]);
  const rightEyeDistance = Math.hypot(nose[0] - rightEye[0], nose[1] - rightEye[1]);
  const distanceSum = leftEyeDistance + rightEyeDistance;
  if (distanceSum < 1) return null;

  const yawRatio = (leftEyeDistance - rightEyeDistance) / distanceSum;
  const rollDeg = Math.atan2(rightEye[1] - leftEye[1], rightEye[0] - leftEye[0]) * (180 / Math.PI);
  return {
    yawDeg: Math.max(-90, Math.min(90, yawRatio * 90)),
    rollDeg,
  };
}

export function checkRegistrationPose(
  angle: CaptureAngle,
  face: RegistrationFaceBox | null | undefined
): RegistrationPoseCheck {
  const pose = estimateScrfdPose(face?.landmarks);
  if (!face || !pose) {
    return { accepted: false, guidance: 'Pose unavailable. Use the SCRFD face detector and try again.', pose };
  }
  if (typeof face.score !== 'number' || face.score < REGISTRATION_MIN_DETECTOR_SCORE) {
    return { accepted: false, guidance: 'Face detection confidence is low. Hold still and try again.', pose };
  }
  if (Math.min(face.width, face.height) < REGISTRATION_MIN_FACE_SIZE_PX) {
    return { accepted: false, guidance: 'Move closer to the camera.', pose };
  }
  if (Math.abs(pose.rollDeg) > REGISTRATION_MAX_ROLL_DEG) {
    return { accepted: false, guidance: 'Keep your head upright.', pose };
  }

  const yaw = pose.yawDeg;
  const accepted = angle === 'front'
    ? Math.abs(yaw) <= REGISTRATION_FRONT_MAX_YAW_DEG
    : angle === 'left'
      ? yaw <= -REGISTRATION_SIDE_YAW_MIN_DEG && yaw >= -REGISTRATION_SIDE_YAW_MAX_DEG
      : yaw >= REGISTRATION_SIDE_YAW_MIN_DEG && yaw <= REGISTRATION_SIDE_YAW_MAX_DEG;
  if (accepted) return { accepted: true, guidance: 'Pose looks good. Capture now.', pose };

  if (angle === 'front') {
    return { accepted: false, guidance: 'Look straight at the camera.', pose };
  }
  const expectedSign = angle === 'left' ? -1 : 1;
  const tooFar = yaw * expectedSign > REGISTRATION_SIDE_YAW_MAX_DEG;
  return {
    accepted: false,
    guidance: tooFar
      ? 'Turn back slightly toward the camera.'
      : `Turn slightly ${angle}.`,
    pose,
  };
}

export function measureImageQuality(
  image: ImageData,
  onTimings?: (timings: ImageQualityTimings) => void
): ImageQuality {
  const { data, width, height } = image;
  const brightnessStartedAt = onTimings ? performance.now() : 0;
  let brightnessTotal = 0;
  const grayscale = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const brightness = 0.299 * (data[offset] ?? 0) +
        0.587 * (data[offset + 1] ?? 0) +
        0.114 * (data[offset + 2] ?? 0);
      brightnessTotal += brightness;
      grayscale[y * width + x] = brightness;
    }
  }

  const brightnessMs = onTimings ? performance.now() - brightnessStartedAt : 0;
  const sharpnessStartedAt = onTimings ? performance.now() : 0;
  let laplacianMean = 0;
  let laplacianSquaredDelta = 0;
  let laplacianCount = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const center = grayscale[y * width + x]!;
      const left = grayscale[y * width + x - 1]!;
      const right = grayscale[y * width + x + 1]!;
      const up = grayscale[(y - 1) * width + x]!;
      const down = grayscale[(y + 1) * width + x]!;
      const laplacian = left + right + up + down - 4 * center;
      laplacianCount++;
      const delta = laplacian - laplacianMean;
      laplacianMean += delta / laplacianCount;
      laplacianSquaredDelta += delta * (laplacian - laplacianMean);
    }
  }
  const sharpness = laplacianCount
    ? laplacianSquaredDelta / laplacianCount
    : 0;
  if (onTimings) {
    onTimings({
      qualityCopyMs: 0,
      brightnessMs,
      sharpnessMs: performance.now() - sharpnessStartedAt,
    });
  }

  return {
    meanBrightness: data.length ? brightnessTotal / (data.length / 4) : 0,
    sharpness,
  };
}

export function measureDownscaledCanvasQuality(
  source: HTMLCanvasElement,
  qualityCanvas: HTMLCanvasElement,
  scale = 0.9,
  onTimings?: (timings: ImageQualityTimings) => void
): ImageQuality {
  const downscale = Math.min(1, Math.max(0.1, scale));
  const width = Math.max(1, Math.round(source.width * downscale));
  const height = Math.max(1, Math.round(source.height * downscale));
  if (qualityCanvas.width !== width) qualityCanvas.width = width;
  if (qualityCanvas.height !== height) qualityCanvas.height = height;
  const context = qualityCanvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Could not initialize the registration quality canvas.');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  const qualityCopyStartedAt = onTimings ? performance.now() : 0;
  context.drawImage(source, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);
  const qualityCopyMs = onTimings ? performance.now() - qualityCopyStartedAt : 0;
  return measureImageQuality(image, timings => onTimings?.({ ...timings, qualityCopyMs }));
}

export function imageQualityGuidance(quality: ImageQuality): string | null {
  if (quality.meanBrightness < REGISTRATION_MIN_BRIGHTNESS) return 'Too dark. Improve the lighting and try again.';
  if (quality.sharpness < REGISTRATION_MIN_SHARPNESS) return 'Image is blurry. Hold still and try again.';
  return null;
}

export function getMinimumPoseDescriptorDistance(descriptors: number[][]): number {
  if (descriptors.length < 2) return Number.POSITIVE_INFINITY;
  let minimum = Number.POSITIVE_INFINITY;
  for (let i = 0; i < descriptors.length; i++) {
    for (let j = i + 1; j < descriptors.length; j++) {
      minimum = Math.min(minimum, euclideanDistance(descriptors[i]!, descriptors[j]!));
    }
  }
  return minimum;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

export function isYawInRange(angle: CaptureAngle, yawDeg: number): boolean {
  const yaw = Math.abs(yawDeg);
  if (angle === 'front') return yaw <= REGISTRATION_FRONT_MAX_YAW_DEG;
  if (angle === 'left') return yawDeg <= -REGISTRATION_SIDE_YAW_MIN_DEG && yawDeg >= -REGISTRATION_SIDE_YAW_MAX_DEG;
  return yawDeg >= REGISTRATION_SIDE_YAW_MIN_DEG && yawDeg <= REGISTRATION_SIDE_YAW_MAX_DEG;
}

export function isYawOutOfRangeByMargin(angle: CaptureAngle, yawDeg: number, marginDeg: number): boolean {
  const min = angle === 'front' ? 0 : REGISTRATION_SIDE_YAW_MIN_DEG - marginDeg;
  const max = angle === 'front' ? REGISTRATION_FRONT_MAX_YAW_DEG + marginDeg : REGISTRATION_SIDE_YAW_MAX_DEG + marginDeg;
  if (angle === 'front') return Math.abs(yawDeg) > max;
  if (angle === 'left') return yawDeg > -min || yawDeg < -max;
  return yawDeg < min || yawDeg > max;
}

export class PoseSmoother {
  private buffer: { yaw: number; roll: number }[] = [];
  constructor(private maxSize = 5) {}
  add(yaw: number, roll: number): void {
    this.buffer.push({ yaw, roll });
    if (this.buffer.length > this.maxSize) this.buffer.shift();
  }
  getMedian(): { yaw: number; roll: number } | null {
    if (this.buffer.length === 0) return null;
    const yaws = this.buffer.map(b => b.yaw);
    const rolls = this.buffer.map(b => b.roll);
    return { yaw: median(yaws), roll: median(rolls) };
  }
  reset(): void {
    this.buffer = [];
  }
}

export interface PoseHysteresisState {
  ready: boolean;
  consecutiveInRange: number;
  consecutiveOutOfRange: number;
}

export class PoseHysteresis {
  private state: PoseHysteresisState = { ready: false, consecutiveInRange: 0, consecutiveOutOfRange: 0 };
  constructor(private requiredConsecutive = 2) {}
  update(normalInRange: boolean, marginOutOfRange: boolean): PoseHysteresisState {
    if (this.state.ready) {
      if (marginOutOfRange) {
        this.state.consecutiveOutOfRange += 1;
        this.state.consecutiveInRange = 0;
        if (this.state.consecutiveOutOfRange >= this.requiredConsecutive) {
          this.state.ready = false;
        }
      } else {
        this.state.consecutiveOutOfRange = 0;
      }
    } else {
      if (normalInRange) {
        this.state.consecutiveInRange += 1;
        this.state.consecutiveOutOfRange = 0;
        if (this.state.consecutiveInRange >= this.requiredConsecutive) {
          this.state.ready = true;
        }
      } else {
        this.state.consecutiveInRange = 0;
      }
    }
    return { ...this.state };
  }
  getState(): PoseHysteresisState {
    return { ...this.state };
  }
  reset(): void {
    this.state = { ready: false, consecutiveInRange: 0, consecutiveOutOfRange: 0 };
  }
}

export interface ReadinessCheckSnapshot {
  faceSizePx: number | null;
  detectorScore: number | null;
  sharpness: number | null;
  brightness: number | null;
  yawDeg: number | null;
  previewAgeMs: number | null;
  consent: boolean;
  poseAccepted: boolean;
}

interface CheckAccumulator {
  blocked: number;
  total: number;
  min: number | null;
  max: number | null;
  values: number[];
}

export class ReadinessDiagnostics {
  private windowStartedAt = performance.now();
  private checks: Record<string, CheckAccumulator> = {
    faceSize: { blocked: 0, total: 0, min: null, max: null, values: [] },
    detectorScore: { blocked: 0, total: 0, min: null, max: null, values: [] },
    sharpness: { blocked: 0, total: 0, min: null, max: null, values: [] },
    brightness: { blocked: 0, total: 0, min: null, max: null, values: [] },
    pose: { blocked: 0, total: 0, min: null, max: null, values: [] },
    previewFreshness: { blocked: 0, total: 0, min: null, max: null, values: [] },
    consent: { blocked: 0, total: 0, min: null, max: null, values: [] },
  };
  private blockerCounts: Record<string, number> = {};
  private sampleCount = 0;

  record(snapshot: ReadinessCheckSnapshot): void {
    this.sampleCount += 1;
    const now = performance.now();
    const previewAge = snapshot.previewAgeMs ?? now;
    const blocks: string[] = [];

    const faceSizeOk = snapshot.faceSizePx !== null && snapshot.faceSizePx >= REGISTRATION_MIN_FACE_SIZE_PX;
    this.accumulate('faceSize', snapshot.faceSizePx ?? 0, !faceSizeOk);
    if (!faceSizeOk) blocks.push('faceSize');

    const scoreOk = snapshot.detectorScore !== null && snapshot.detectorScore >= REGISTRATION_MIN_DETECTOR_SCORE;
    this.accumulate('detectorScore', snapshot.detectorScore ?? 0, !scoreOk);
    if (!scoreOk) blocks.push('detectorScore');

    const sharpnessOk = snapshot.sharpness !== null && snapshot.sharpness >= REGISTRATION_MIN_SHARPNESS;
    this.accumulate('sharpness', snapshot.sharpness ?? 0, !sharpnessOk);
    if (!sharpnessOk) blocks.push('sharpness');

    const brightnessOk = snapshot.brightness !== null && snapshot.brightness >= REGISTRATION_MIN_BRIGHTNESS;
    this.accumulate('brightness', snapshot.brightness ?? 0, !brightnessOk);
    if (!brightnessOk) blocks.push('brightness');

    this.accumulate('pose', snapshot.yawDeg ?? 0, !snapshot.poseAccepted);
    if (!snapshot.poseAccepted) blocks.push('pose');

    const freshOk = snapshot.previewAgeMs !== null && previewAge <= 4000;
    this.accumulate('previewFreshness', previewAge, !freshOk);
    if (!freshOk) blocks.push('previewFreshness');

    const consentOk = snapshot.consent;
    this.accumulate('consent', consentOk ? 1 : 0, !consentOk);
    if (!consentOk) blocks.push('consent');

    for (const blocker of blocks) {
      this.blockerCounts[blocker] = (this.blockerCounts[blocker] ?? 0) + 1;
    }
  }

  private accumulate(key: string, value: number, blocked: boolean): void {
    const acc = this.checks[key];
    if (!acc) return;
    acc.total += 1;
    if (blocked) acc.blocked += 1;
    acc.values.push(value);
    acc.min = acc.min === null ? value : Math.min(acc.min, value);
    acc.max = acc.max === null ? value : Math.max(acc.max, value);
  }

  shouldEmit(windowMs = 10_000): boolean {
    return performance.now() - this.windowStartedAt >= windowMs;
  }

  emit(windowMs = 10_000): string {
    const elapsedMs = performance.now() - this.windowStartedAt;
    const mostFrequentBlocker = Object.entries(this.blockerCounts)
      .sort((a, b) => b[1] - a[1])[0];
    const checks: Record<string, { blocked: number; total: number; min: number | null; max: number | null; median: number }> = {};
    for (const [key, acc] of Object.entries(this.checks)) {
      checks[key] = {
        blocked: acc.blocked,
        total: acc.total,
        min: acc.min,
        max: acc.max,
        median: acc.values.length ? Number(median(acc.values).toFixed(2)) : 0,
      };
    }
    const line = JSON.stringify({
      mode: 'registration_readiness',
      windowMs,
      elapsedMs: Number(elapsedMs.toFixed(0)),
      samples: this.sampleCount,
      checks,
      mostFrequentBlocker: mostFrequentBlocker ? mostFrequentBlocker[0] : null,
      blockerCounts: this.blockerCounts,
    });
    this.resetWindow();
    return line;
  }

  resetWindow(): void {
    this.windowStartedAt = performance.now();
    this.checks = {
      faceSize: { blocked: 0, total: 0, min: null, max: null, values: [] },
      detectorScore: { blocked: 0, total: 0, min: null, max: null, values: [] },
      sharpness: { blocked: 0, total: 0, min: null, max: null, values: [] },
      brightness: { blocked: 0, total: 0, min: null, max: null, values: [] },
      pose: { blocked: 0, total: 0, min: null, max: null, values: [] },
      previewFreshness: { blocked: 0, total: 0, min: null, max: null, values: [] },
      consent: { blocked: 0, total: 0, min: null, max: null, values: [] },
    };
    this.blockerCounts = {};
    this.sampleCount = 0;
  }
}
