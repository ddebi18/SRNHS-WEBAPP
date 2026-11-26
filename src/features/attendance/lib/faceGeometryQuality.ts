import * as faceapi from '@vladmandic/face-api';

export const MINIMUM_EYE_DISTANCE_PX = 32;
export const RECOMMENDED_EYE_DISTANCE_PX = 64;
export const MINIMUM_FACE_SIZE_EYE_DISTANCE_PX = 80;
export const OPTIMAL_FACE_SIZE_EYE_DISTANCE_PX = 100;

export const MAX_FACE_ROLL_DEG = 15;
export const MAX_FACE_PITCH_DEG = 15;
export const MAX_FACE_YAW_DEG = 15;
export const MULTI_VIEW_MAX_FACE_PITCH_DEG = 25;

export interface EyeCenterPoints {
  leftEyeCenter: { x: number; y: number };
  rightEyeCenter: { x: number; y: number };
}

export interface HeadPoseResult {
  rollDeg: number;   // Tilt left/right
  pitchDeg: number;  // Nod up/down
  yawDeg: number;    // Turn left/right
}

export interface FaceGeometryQualityResult {
  passed: boolean;
  eyeDistancePx: number;
  pose: HeadPoseResult;
  meetsMinimumFaceSize: boolean;
  meetsRecommendedEyeDistance: boolean;
  rejectionReason:
    | null
    | 'MULTIPLE_FACES'
    | 'IOD_CRITICAL_TOO_LOW'
    | 'IOD_BELOW_RECOMMENDED'
    | 'IOD_BELOW_MINIMUM_FACE_SIZE'
    | 'ROLL_TOLERANCE_EXCEEDED'
    | 'PITCH_TOLERANCE_EXCEEDED'
    | 'YAW_TOLERANCE_EXCEEDED';
  userGuidance: string;
}

export interface FaceGeometryQualityOptions {
  isMaskWorn?: boolean;
  multiViewEnrolled?: boolean;
  requireMinimumFaceSize?: boolean;
}

/**
 * Computes native eye centers from standard 68-point facial landmarks.
 * Left eye: points 36 to 41
 * Right eye: points 42 to 47
 */
export function computeNativeEyeCenters(
  pts: Array<{ x: number; y: number }> | faceapi.Point[]
): EyeCenterPoints {
  let leftX = 0;
  let leftY = 0;
  for (let i = 36; i <= 41; i++) {
    leftX += pts[i]?.x || 0;
    leftY += pts[i]?.y || 0;
  }

  let rightX = 0;
  let rightY = 0;
  for (let i = 42; i <= 47; i++) {
    rightX += pts[i]?.x || 0;
    rightY += pts[i]?.y || 0;
  }

  return {
    leftEyeCenter: { x: leftX / 6, y: leftY / 6 },
    rightEyeCenter: { x: rightX / 6, y: rightY / 6 },
  };
}

/**
 * Native Interpupillary Distance (IOD) in pixels.
 * Must be computed from native camera frame pixels, not scaled down.
 */
export function computeEyeDistancePx(
  pts: Array<{ x: number; y: number }> | faceapi.Point[]
): number {
  if (!pts || pts.length < 48) return 0;
  const { leftEyeCenter, rightEyeCenter } = computeNativeEyeCenters(pts);
  return Math.hypot(rightEyeCenter.x - leftEyeCenter.x, rightEyeCenter.y - leftEyeCenter.y);
}

/**
 * Computes Head Roll, Pitch, and Yaw based on 68 landmarks.
 * - Roll: Eye-line tilt angle relative to horizontal axis
 * - Pitch: Vertical ratio comparing eye-to-nose vs. nose-to-mouth distances
 * - Yaw: Horizontal ratio of nose tip to outer eye corners
 */
export function computeHeadPose(
  pts: Array<{ x: number; y: number }> | faceapi.Point[]
): HeadPoseResult {
  if (!pts || pts.length < 68) {
    return { rollDeg: 0, pitchDeg: 0, yawDeg: 0 };
  }

  const { leftEyeCenter, rightEyeCenter } = computeNativeEyeCenters(pts);

  // 1. Head Roll (tilt) in degrees
  const deltaX = rightEyeCenter.x - leftEyeCenter.x;
  const deltaY = rightEyeCenter.y - leftEyeCenter.y;
  let rollRad = Math.atan2(deltaY, deltaX);
  let rollDeg = rollRad * (180 / Math.PI);
  // Normalize to [-180, 180]
  if (rollDeg > 180) rollDeg -= 360;
  if (rollDeg < -180) rollDeg += 360;

  // 2. Head Yaw (turn left/right)
  // Nose tip is point 30. Left eye outer corner is 36, Right eye outer corner is 45.
  const noseTip = pts[30]!;
  const leftOuter = pts[36]!;
  const rightOuter = pts[45]!;

  const distToLeftEye = Math.hypot(noseTip.x - leftOuter.x, noseTip.y - leftOuter.y);
  const distToRightEye = Math.hypot(noseTip.x - rightOuter.x, noseTip.y - rightOuter.y);
  const totalEyeSpan = distToLeftEye + distToRightEye;

  // Yaw estimation: centered face has ratio ~ 0.5; deviation indicates turn
  const yawRatio = totalEyeSpan > 1e-4 ? (distToLeftEye - distToRightEye) / totalEyeSpan : 0;
  // Scaled approximately to degrees: 0.33 yaw ratio corresponds to ~30 degrees
  const yawDeg = Math.max(-90, Math.min(90, yawRatio * 90));

  // 3. Head Pitch (nod up/down)
  // Midpoint between eyes:
  const eyeMidY = (leftEyeCenter.y + rightEyeCenter.y) / 2;
  // Mouth center: midpoint between mouth corners 48 and 54
  const mouthMidY = ((pts[48]?.y || 0) + (pts[54]?.y || 0)) / 2;
  const eyeToNose = noseTip.y - eyeMidY;
  const noseToMouth = mouthMidY - noseTip.y;
  const totalVerticalSpan = eyeToNose + noseToMouth;

  // Ideal frontal ratio: eye-to-nose is ~40-45% of eye-to-mouth
  const pitchRatio = totalVerticalSpan > 1e-4 ? (eyeToNose - noseToMouth * 0.8) / totalVerticalSpan : 0;
  const pitchDeg = Math.max(-45, Math.min(45, pitchRatio * 65));

  return {
    rollDeg: Math.round(rollDeg * 10) / 10,
    pitchDeg: Math.round(pitchDeg * 10) / 10,
    yawDeg: Math.round(yawDeg * 10) / 10,
  };
}

/**
 * Measures eye distance and estimates face roll, pitch, and yaw from landmarks.
 */
export function evaluateFaceGeometryQuality(
  pts: Array<{ x: number; y: number }> | faceapi.Point[] | null | undefined,
  _box?: { width: number; height: number } | null,
  options?: FaceGeometryQualityOptions
): FaceGeometryQualityResult {
  if (!pts || pts.length < 68) {
    return {
      passed: false,
      eyeDistancePx: 0,
      pose: { rollDeg: 0, pitchDeg: 0, yawDeg: 0 },
      meetsMinimumFaceSize: false,
      meetsRecommendedEyeDistance: false,
      rejectionReason: 'IOD_CRITICAL_TOO_LOW',
      userGuidance: 'Please position your face within the camera frame.',
    };
  }

  const eyeDistancePx = Math.round(computeEyeDistancePx(pts));
  const meetsMinimumFaceSize = eyeDistancePx >= MINIMUM_FACE_SIZE_EYE_DISTANCE_PX;
  const meetsRecommendedEyeDistance = eyeDistancePx >= RECOMMENDED_EYE_DISTANCE_PX;
  const pose = computeHeadPose(pts);
  const isMask = Boolean(options?.isMaskWorn);
  const multiView = Boolean(options?.multiViewEnrolled);

  const maxPitch = multiView ? MULTI_VIEW_MAX_FACE_PITCH_DEG : MAX_FACE_PITCH_DEG;
  const maxYaw = MAX_FACE_YAW_DEG;

  if (eyeDistancePx < MINIMUM_EYE_DISTANCE_PX) {
    return {
      passed: false,
      eyeDistancePx,
      pose,
      meetsMinimumFaceSize,
      meetsRecommendedEyeDistance,
      rejectionReason: 'IOD_CRITICAL_TOO_LOW',
      userGuidance: `Move closer to camera (eye distance ${eyeDistancePx}px / min ${MINIMUM_EYE_DISTANCE_PX}px).`,
    };
  }

  if (Math.abs(pose.rollDeg) > MAX_FACE_ROLL_DEG) {
    return {
      passed: false,
      eyeDistancePx,
      pose,
      meetsMinimumFaceSize,
      meetsRecommendedEyeDistance,
      rejectionReason: 'ROLL_TOLERANCE_EXCEEDED',
      userGuidance: `Keep your head upright (tilt: ${Math.abs(pose.rollDeg)}° > max ${MAX_FACE_ROLL_DEG}°).`,
    };
  }

  if (Math.abs(pose.yawDeg) > maxYaw) {
    return {
      passed: false,
      eyeDistancePx,
      pose,
      meetsMinimumFaceSize,
      meetsRecommendedEyeDistance,
      rejectionReason: 'YAW_TOLERANCE_EXCEEDED',
      userGuidance: `Look directly at the camera (turn angle: ${Math.abs(pose.yawDeg)}° > max ${maxYaw}°).`,
    };
  }

  if (!isMask && Math.abs(pose.pitchDeg) > maxPitch) {
    return {
      passed: false,
      eyeDistancePx,
      pose,
      meetsMinimumFaceSize,
      meetsRecommendedEyeDistance,
      rejectionReason: 'PITCH_TOLERANCE_EXCEEDED',
      userGuidance: `Level your head with the camera (pitch: ${Math.abs(pose.pitchDeg)}° > max ${maxPitch}°).`,
    };
  }

  if (options?.requireMinimumFaceSize && !meetsMinimumFaceSize) {
    return {
      passed: false,
      eyeDistancePx,
      pose,
      meetsMinimumFaceSize,
      meetsRecommendedEyeDistance,
      rejectionReason: 'IOD_BELOW_MINIMUM_FACE_SIZE',
      userGuidance: `Step closer (eye distance ${eyeDistancePx}px / min ${MINIMUM_FACE_SIZE_EYE_DISTANCE_PX}px).`,
    };
  }

  const userGuidance = !meetsRecommendedEyeDistance
    ? `Step closer for a larger face in the frame (eye distance ${eyeDistancePx}px / recommended ${RECOMMENDED_EYE_DISTANCE_PX}px).`
    : 'Face aligned. Hold steady.';

  return {
    passed: true,
    eyeDistancePx,
    pose,
    meetsMinimumFaceSize,
    meetsRecommendedEyeDistance,
    rejectionReason: null,
    userGuidance,
  };
}
