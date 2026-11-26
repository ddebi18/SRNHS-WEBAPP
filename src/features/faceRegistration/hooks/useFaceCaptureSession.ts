import { useState, useCallback, useEffect, useRef } from 'react';
import { CaptureAngle, CapturedFrame } from '../types';
import { extractDescriptorsFromBlobsWithDiagnostics } from '@/features/attendance/lib/faceNetEngine';
import { FACE_DIAGNOSTICS_ENABLED } from '@/features/attendance/lib/faceOptimizationFlags';
import {
  getRegistrationPreviewAgeMs,
  type RegistrationCapturePreview,
} from '../lib/registrationChecks';

export type SessionStep = 'consent' | 'front' | 'left' | 'right' | 'review';

function yieldToMain(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

export interface UseFaceCaptureSessionReturn {
  currentStep: SessionStep;
  capturedFrames: Record<CaptureAngle, CapturedFrame | null>;
  consentConfirmed: boolean;
  isAllCaptured: boolean;
  hasAllDescriptors: boolean;
  isValidatingCapture: boolean;
  captureProgress: string | null;
  captureErrors: Partial<Record<CaptureAngle, string>>;
  setConsentConfirmed: (confirmed: boolean) => void;
  captureCurrentAngle: (
    preview: RegistrationCapturePreview | null,
    maxPreviewAgeMs?: number,
    refreshPreview?: () => Promise<RegistrationCapturePreview | null>
  ) => Promise<void>;
  retakeAngle: (angle: CaptureAngle) => void;
  goToStep: (step: SessionStep) => void;
  resetSession: () => void;
}

export function useFaceCaptureSession(): UseFaceCaptureSessionReturn {
  const [currentStep, setCurrentStep] = useState<SessionStep>('front');
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [isValidatingCapture, setIsValidatingCapture] = useState(false);
  const [captureProgress, setCaptureProgress] = useState<string | null>(null);
  const [captureErrors, setCaptureErrors] = useState<Partial<Record<CaptureAngle, string>>>({});
  const [capturedFrames, setCapturedFrames] = useState<Record<CaptureAngle, CapturedFrame | null>>({
    front: null,
    left: null,
    right: null,
  });

  const capturedFramesRef = useRef(capturedFrames);
  capturedFramesRef.current = capturedFrames;
  const captureInProgressRef = useRef(false);
  const captureAttemptRef = useRef(0);

  // Cleanup object URLs on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      Object.values(capturedFramesRef.current).forEach(frame => {
        if (frame?.previewUrl) {
          URL.revokeObjectURL(frame.previewUrl);
        }
      });
    };
  }, []);

  const captureCurrentAngle = useCallback(async (
    initialPreview: RegistrationCapturePreview | null,
    maxPreviewAgeMs = 1500,
    refreshPreview: () => Promise<RegistrationCapturePreview | null> = async () => null
  ) => {
    if (currentStep === 'review' || currentStep === 'consent') {
      if (FACE_DIAGNOSTICS_ENABLED) {
        console.info(
          `[FaceRegistration] Capture timing angle=${currentStep} totalCaptureMs=0.0 ` +
          'exitReason=invalid_capture_step phases=[]'
        );
      }
      return;
    }
    const angle = currentStep as CaptureAngle;
    const captureStartedAt = FACE_DIAGNOSTICS_ENABLED ? performance.now() : 0;
    let exitReason = 'accepted';
    let preview = initialPreview;
    const timings = {
      frameCopyMs: preview?.frameCopyMs ?? 0,
      poseMs: preview?.poseMs ?? 0,
      qualityCopyMs: preview?.qualityCopyMs ?? 0,
      sharpnessMs: preview?.sharpnessMs ?? 0,
      brightnessMs: preview?.brightnessMs ?? 0,
      blobEncodingMs: 0,
      stateUpdateMs: 0,
      freshDetectionMs: 0,
    };
    const logTiming = (reason: string) => {
      if (!FACE_DIAGNOSTICS_ENABLED) return;
      const totalMs = performance.now() - captureStartedAt;
      const phases = Object.entries(timings)
        .map(([name, durationMs]) => `${name}=${durationMs.toFixed(1)}ms`)
        .join(' ');
      console.info(
        `[FaceRegistration] Capture timing angle=${angle} totalCaptureMs=${totalMs.toFixed(1)} ` +
        `exitReason=${reason} phases=[${phases}]`
      );
    };

    if (captureInProgressRef.current) {
      exitReason = 'capture_already_running';
      setCaptureErrors(prev => ({
        ...prev,
        [angle]: 'A capture is already being checked. Wait for it to finish.',
      }));
      logTiming(exitReason);
      return;
    }
    const captureAttempt = ++captureAttemptRef.current;
    captureInProgressRef.current = true;
    setIsValidatingCapture(true);
    setCaptureProgress('Checking pose...');
    setCaptureErrors(prev => {
      const next = { ...prev };
      delete next[angle];
      return next;
    });

    try {
      await yieldToMain();
      // Use the latest available preview for this angle. Pose/quality are guidance only;
      // descriptor extraction and validation happen at submit time.
       let checkedPreview = preview;
       const initialStale = !checkedPreview || checkedPreview.angle !== angle || getRegistrationPreviewAgeMs(checkedPreview) > maxPreviewAgeMs;
       if (initialStale) {
         setCaptureProgress('Checking current frame...');
         const freshDetectionStartedAt = FACE_DIAGNOSTICS_ENABLED ? performance.now() : 0;
         const refreshed = await refreshPreview();
         timings.freshDetectionMs = FACE_DIAGNOSTICS_ENABLED
           ? performance.now() - freshDetectionStartedAt
           : 0;
         if (refreshed?.angle === angle) {
           checkedPreview = refreshed;
         }
       }
       if (!checkedPreview || (initialStale && getRegistrationPreviewAgeMs(checkedPreview) > maxPreviewAgeMs)) {
         exitReason = 'fresh_detection_failed';
         setCaptureErrors(prev => ({
           ...prev,
           [angle]: 'Could not get a fresh face detection. Keep your face visible and try again.',
         }));
         return;
       }

       if (!checkedPreview.poseCheck.accepted) {
         exitReason = 'pose_rejected';
         setCaptureErrors(prev => ({
           ...prev,
           [angle]: checkedPreview.poseCheck.guidance || 'Pose not accepted.',
         }));
         return;
       }
       setCaptureProgress('Encoding capture...');
      await yieldToMain();
      // Encode the checked canvas to a blob for storage. Descriptor extraction is deferred to submit time.
      const encodeStartedAt = FACE_DIAGNOSTICS_ENABLED ? performance.now() : 0;
      const blob = await new Promise<Blob>((resolve, reject) => {
        checkedPreview.canvas.toBlob(
          result => result ? resolve(result) : reject(new Error('Could not encode the captured image.')),
          'image/jpeg',
          0.92
        );
      });
      timings.blobEncodingMs = FACE_DIAGNOSTICS_ENABLED
        ? performance.now() - encodeStartedAt
        : 0;
      if (captureAttempt !== captureAttemptRef.current) {
        exitReason = 'capture_cancelled';
        setCaptureErrors(prev => ({
          ...prev,
          [angle]: 'Capture was cancelled before it could be saved. Try again.',
        }));
        return;
      }
      if (!blob) {
        exitReason = 'missing_blob';
        setCaptureErrors(prev => ({
          ...prev,
          [angle]: 'Could not encode the captured image. Retry this capture.',
        }));
        return;
      }

      setCaptureProgress('Saving capture...');
      await yieldToMain();
      const stateUpdateStartedAt = FACE_DIAGNOSTICS_ENABLED ? performance.now() : 0;
      const previewUrl = URL.createObjectURL(blob);
      // Extract descriptor at capture time (keeps submit fast and validates immediately).
      setCaptureProgress('Analyzing face...');
      await yieldToMain();
      const extractionStartedAt = FACE_DIAGNOSTICS_ENABLED ? performance.now() : 0;
      const attempts = await extractDescriptorsFromBlobsWithDiagnostics(
        [blob],
        { maxPasses: 2 }
      );
      timings.blobEncodingMs = FACE_DIAGNOSTICS_ENABLED
        ? performance.now() - extractionStartedAt
        : timings.blobEncodingMs;
      const attempt = attempts[0];
      if (!attempt?.descriptor) {
        exitReason = 'descriptor_extraction_failed';
        const failure = attempt?.failure ?? 'inference_failed';
        const message = failure === 'below_detection_confidence'
          ? 'Face detection confidence was too low. Hold still and try again.'
          : failure === 'no_face_detected'
            ? 'No face detected. Keep your full face visible.'
            : 'Face analysis could not complete. Retry this capture.';
        setCaptureErrors(prev => ({ ...prev, [angle]: message }));
        return;
      }
      const descriptor = Array.from(attempt.descriptor);
      // Reject descriptors too similar to a prior pose capture.
      const priorDescriptors = Object.values(capturedFramesRef.current)
        .filter(f => f?.descriptor)
        .map(f => f!.descriptor!);
      if (priorDescriptors.length > 0) {
        const all = [...priorDescriptors, descriptor];
        const { getMinimumPoseDescriptorDistance } = await import('../lib/registrationChecks');
        const minDist = getMinimumPoseDescriptorDistance(all);
        if (minDist <= 0.08) {
          exitReason = 'descriptor_too_similar';
          setCaptureErrors(prev => ({
            ...prev,
            [angle]: 'Pose descriptor is too similar to a previous capture. Retake with a different angle.',
          }));
          return;
        }
      }
      const newFrame: CapturedFrame = {
        id: `frame-${angle}-${Date.now()}`,
        angle,
        blob,
        descriptor,
        previewUrl,
        capturedAt: new Date().toISOString(),
      };

      setCaptureProgress('Saving capture...');
      await yieldToMain();
      setCapturedFrames(prev => {
        if (prev[angle]?.previewUrl) {
          URL.revokeObjectURL(prev[angle]!.previewUrl);
        }
        return { ...prev, [angle]: newFrame };
      });

      if (angle === 'front') {
        setCurrentStep('left');
      } else if (angle === 'left') {
        setCurrentStep('right');
      } else if (angle === 'right') {
        setCurrentStep('review');
      }
      timings.stateUpdateMs = FACE_DIAGNOSTICS_ENABLED
        ? performance.now() - stateUpdateStartedAt
        : 0;
    } catch (error) {
      exitReason = 'error';
      console.error('[FaceRegistration] Capture validation failed:', error);
      if (captureAttempt === captureAttemptRef.current) {
        setCaptureErrors(prev => ({
          ...prev,
          [angle]: 'Face analysis could not complete. Retry this capture.',
        }));
      }
    } finally {
      logTiming(exitReason);
      if (captureAttempt === captureAttemptRef.current) {
        captureInProgressRef.current = false;
        setIsValidatingCapture(false);
        setCaptureProgress(null);
      }
    }
  }, [currentStep]);

  const retakeAngle = useCallback((angle: CaptureAngle) => {
    captureAttemptRef.current++;
    captureInProgressRef.current = false;
    setIsValidatingCapture(false);
    setCaptureProgress(null);
    setCaptureErrors(prev => {
      const next = { ...prev };
      delete next[angle];
      return next;
    });
    setCapturedFrames(prev => {
      if (prev[angle]?.previewUrl) {
        URL.revokeObjectURL(prev[angle]!.previewUrl);
      }
      return { ...prev, [angle]: null };
    });
    setCurrentStep(angle as SessionStep);
  }, []);

  const goToStep = useCallback((step: SessionStep) => {
    captureAttemptRef.current++;
    captureInProgressRef.current = false;
    setIsValidatingCapture(false);
    setCaptureProgress(null);
    setCurrentStep(step);
  }, []);

  const resetSession = useCallback(() => {
    captureAttemptRef.current++;
    captureInProgressRef.current = false;
    setIsValidatingCapture(false);
    setCaptureProgress(null);
    setCaptureErrors({});
    Object.values(capturedFramesRef.current).forEach(frame => {
      if (frame?.previewUrl) {
        URL.revokeObjectURL(frame.previewUrl);
      }
    });
    setCapturedFrames({ front: null, left: null, right: null });
    setConsentConfirmed(false);
    setCurrentStep('front');
  }, []);

  const isAllCaptured = Boolean(
    capturedFrames.front && capturedFrames.left && capturedFrames.right
  );
  const hasAllDescriptors = Boolean(
    capturedFrames.front?.descriptor &&
    capturedFrames.left?.descriptor &&
    capturedFrames.right?.descriptor
  );

  return {
    currentStep,
    capturedFrames,
    consentConfirmed,
    isAllCaptured,
    hasAllDescriptors,
    isValidatingCapture,
    captureProgress,
    captureErrors,
    setConsentConfirmed,
    captureCurrentAngle,
    retakeAngle,
    goToStep,
    resetSession,
  };
}
