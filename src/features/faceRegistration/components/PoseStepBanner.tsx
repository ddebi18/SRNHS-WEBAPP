import React from 'react';
import { UserCheck, ArrowLeft, ArrowRight, Camera, CameraIcon } from 'lucide-react';
import { SessionStep } from '../hooks/useFaceCaptureSession';

interface PoseStepBannerProps {
  currentStep: SessionStep;
  studentName: string;
}

export const PoseStepBanner: React.FC<PoseStepBannerProps> = ({ currentStep, studentName }) => {
  let title = '';
  let instruction = '';
  let subtitle = '';
  let Icon = Camera;
  let stepNumber = '';

  if (currentStep === 'front') {
    stepNumber = '1 of 3';
    title = 'FRONT FACE — Look Straight at Camera';
    instruction = `Have ${studentName} face the camera directly with a neutral expression.`;
    subtitle = 'Keep both eyes centered. Do not turn your head.';
    Icon = UserCheck;
  } else if (currentStep === 'left') {
    stepNumber = '2 of 3';
    title = 'LEFT VIEW — Turn Your Head to THEIR Left';
    instruction = `Ask ${studentName} to turn their head slightly to their left (their left shoulder moves toward the camera).`;
    subtitle = 'From your view this may look like a right turn — that is correct.';
    Icon = ArrowLeft;
  } else if (currentStep === 'right') {
    stepNumber = '3 of 3';
    title = 'RIGHT VIEW — Turn Your Head to THEIR Right';
    instruction = `Ask ${studentName} to turn their head slightly to their right (their right shoulder moves toward the camera).`;
    subtitle = 'From your view this may look like a left turn — that is correct.';
    Icon = ArrowRight;
  } else if (currentStep === 'review') {
    stepNumber = '3 of 3';
    title = 'REVIEW & SUBMIT';
    instruction = 'Verify all 3 capture angles below. Retake any frame if needed before final submission.';
    subtitle = 'Front, Left, and Right views must all be captured.';
    Icon = CameraIcon;
  }

  return (
    <div
      aria-live="polite"
      aria-atomic="true"
      className="p-4 rounded-2xl bg-[#1B4332]/10 dark:bg-[#1B4332]/30 border border-[#2D6A4F]/40 flex items-start gap-4 transition-all shadow-sm"
    >
      <div className="w-10 h-10 rounded-xl bg-[#2D6A4F] text-white flex items-center justify-center shrink-0 shadow-md mt-1">
        <Icon className="w-5 h-5" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 mb-1">
          <span className="text-[10px] font-black uppercase tracking-wider text-[#1B4332] dark:text-[#52B788]">
            {stepNumber}
          </span>
          <div className="text-sm font-black text-[#1B4332] dark:text-[#52B788] leading-tight">
            {title}
          </div>
        </div>
        <p className="text-sm font-medium text-slate-800 dark:text-slate-200 mt-0.5 leading-relaxed">
          {instruction}
        </p>
        <p className="text-[10px] text-amber-600 dark:text-amber-300 mt-1.5 font-medium">
          {subtitle}
        </p>
      </div>
    </div>
  );
};
