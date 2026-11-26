import * as ort from 'onnxruntime-web/wasm';
import ortWasmBinaryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import ortWasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import visionWasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import visionWasmBinaryUrl from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import {
  FACE_DIAGNOSTICS_ENABLED,
  getScrfdInputSize,
  isMobileFaceOptimizationActive,
} from '@/features/attendance/lib/faceOptimizationFlags';

export interface ScrfdDetection {
  box: [number, number, number, number]; // [x, y, w, h] in video coordinates
  score: number;
  landmarks: [number, number][]; // 5 keypoints [[x, y], ...]
}

export interface ScrfdFaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  videoWidth: number;
  videoHeight: number;
  score: number;
  landmarks?: [number, number][];
}

export interface ScrfdStageTimings {
  preprocessMs: number;
  inferenceMs: number;
  decodeMs: number;
  nmsMs: number;
  inputSize: number;
}

const STRIDES = [8, 16, 32] as const;
const ANCHORS_PER_LOCATION = 2;
const DEFAULT_TARGET_SIZE = 640;
export const SCRFD_KEYPOINT_COUNT = 5;

export const visionWasmFileset = {
  wasmLoaderPath: visionWasmLoaderUrl,
  wasmBinaryPath: visionWasmBinaryUrl,
};

function desiredOrtWasmThreads(): number {
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  if (isMobileFaceOptimizationActive()) {
    if (!isolated || import.meta.env.VITE_FACE_ONNX_WASM_THREADS !== 'true') return 1;
    return Math.min(4, (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 1) || 1);
  }
  if (!isolated) return 1;
  return Math.min(4, (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 1) || 1);
}

function configureOrtWasm(numThreads = desiredOrtWasmThreads()): void {
  ort.env.wasm.wasmPaths = {
    wasm: ortWasmBinaryUrl,
    mjs: ortWasmModuleUrl,
  };
  ort.env.wasm.numThreads = numThreads;
  ort.env.wasm.simd = true;
}

// Use Vite-resolved asset URLs so the runtimes also work in production builds.
try {
  configureOrtWasm();
} catch (e) {
  console.warn('Failed to configure ONNX WASM path:', e);
  try {
    configureOrtWasm(1);
  } catch (fallbackError) {
    console.warn('Failed to configure ONNX WASM single-thread fallback:', fallbackError);
  }
}

const sessionCache = new Map<string, ort.InferenceSession>();
const sessionLoadingPromises = new Map<string, Promise<ort.InferenceSession>>();
const sessionModelUrls = new WeakMap<ort.InferenceSession, string>();

export function getScrfdSessionModelUrl(session: ort.InferenceSession): string {
  return sessionModelUrls.get(session) ?? 'unknown SCRFD model';
}

export async function getScrfdSession(
  modelUrl: string = '/models/scrfd/scrfd_2.5g_bnkps.onnx'
): Promise<ort.InferenceSession> {
  const cachedSession = sessionCache.get(modelUrl);
  if (cachedSession) return cachedSession;
  const loadingSession = sessionLoadingPromises.get(modelUrl);
  if (loadingSession) return loadingSession;

  const loadingPromise = (async () => {
    // Pre-fetch model as ArrayBuffer to avoid browser MIME type or internal fetch limitations
    let modelData: Uint8Array | string = modelUrl;
    const fetchStartedAt = performance.now();
    try {
      const resp = await fetch(modelUrl);
      if (resp.ok) {
        const ab = await resp.arrayBuffer();
        modelData = new Uint8Array(ab);
        if (FACE_DIAGNOSTICS_ENABLED) {
          console.info(`[SCRFD] Model download complete in ${(performance.now() - fetchStartedAt).toFixed(0)}ms (${(modelData.length / (1024 * 1024)).toFixed(2)} MB).`);
        }
      }
    } catch (fetchErr) {
      console.warn(`[SCRFD] Fetch buffer failed; falling back to URL string:`, fetchErr);
    }

    const epCandidates = ['wasm'];
    let session: ort.InferenceSession | null = null;
    const threadAttempts = [desiredOrtWasmThreads(), 1].filter((threads, index, all) => all.indexOf(threads) === index);

    for (const ep of epCandidates) {
      for (const threads of threadAttempts) {
        try {
          configureOrtWasm(threads);
          console.log(`[SCRFD] Attempting session creation with provider [${ep}], threads=${threads}...`);
          const initializationStartedAt = performance.now();
          const sessionOptions: ort.InferenceSession.SessionOptions = {
            executionProviders: [ep],
            graphOptimizationLevel: 'all',
          };
          const s = typeof modelData === 'string'
            ? await ort.InferenceSession.create(modelData, sessionOptions)
            : await ort.InferenceSession.create(modelData, sessionOptions);

          // Dummy verification pass
          const inputName = s.inputNames[0] ?? 'input.1';
          const dummyData = new Float32Array(3 * DEFAULT_TARGET_SIZE * DEFAULT_TARGET_SIZE);
          const dummyTensor = new ort.Tensor('float32', dummyData, [1, 3, DEFAULT_TARGET_SIZE, DEFAULT_TARGET_SIZE]);
          const feeds: Record<string, ort.Tensor> = {};
          feeds[inputName] = dummyTensor;
          await s.run(feeds);

          if (FACE_DIAGNOSTICS_ENABLED) {
            console.info(`[SCRFD] Model initialized, warmed, and verified in ${(performance.now() - initializationStartedAt).toFixed(0)}ms on provider [${ep}], threads=${threads}.`);
          }
          session = s;
          break;
        } catch (err) {
          console.warn(`[SCRFD] Provider [${ep}] threads=${threads} failed initialization:`, err);
          if (threads > 1) {
            console.warn('[SCRFD] Falling back to single-thread ONNX WASM.');
          }
        }
      }
      if (session) break;
    }

    if (!session) {
      // Fallback: Try 500m model if 2.5g failed
      if (modelUrl !== '/models/scrfd/scrfd_500m_bnkps.onnx') {
        console.log('[SCRFD] Retrying with lighter SCRFD-500M model...');
        return getScrfdSession('/models/scrfd/scrfd_500m_bnkps.onnx');
      }
      throw new Error('SCRFD engine failed to load on all available execution providers.');
    }

    sessionCache.set(modelUrl, session);
    sessionModelUrls.set(session, modelUrl);
    return session;
  })();

  sessionLoadingPromises.set(modelUrl, loadingPromise);
  try {
    return await loadingPromise;
  } finally {
    if (sessionLoadingPromises.get(modelUrl) === loadingPromise) {
      sessionLoadingPromises.delete(modelUrl);
    }
  }
}

const canvasOffscreen = typeof document !== 'undefined' ? document.createElement('canvas') : null;
let cachedCanvasContext: CanvasRenderingContext2D | null = null;

export function preprocessVideoFrame(video: HTMLVideoElement | HTMLCanvasElement, targetSize = DEFAULT_TARGET_SIZE) {
  const isVideo = video instanceof HTMLVideoElement;
  const srcW = isVideo ? video.videoWidth || 640 : video.width || 640;
  const srcH = isVideo ? video.videoHeight || 480 : video.height || 480;

  if (!canvasOffscreen) throw new Error('DOM Canvas unavailable');

  const optimizeCanvas = isMobileFaceOptimizationActive();
  let context: CanvasRenderingContext2D | null;
  if (optimizeCanvas) {
    if (!cachedCanvasContext) {
      cachedCanvasContext = canvasOffscreen.getContext('2d', { willReadFrequently: true });
    }
    if (canvasOffscreen.width !== targetSize) canvasOffscreen.width = targetSize;
    if (canvasOffscreen.height !== targetSize) canvasOffscreen.height = targetSize;
    context = cachedCanvasContext;
  } else {
    canvasOffscreen.width = targetSize;
    canvasOffscreen.height = targetSize;
    context = canvasOffscreen.getContext('2d', { willReadFrequently: true });
  }
  if (!context) throw new Error('Failed to get canvas 2d context');

  const scale = Math.min(targetSize / srcW, targetSize / srcH);
  const scaledW = Math.round(srcW * scale);
  const scaledH = Math.round(srcH * scale);

  context.fillStyle = '#000000';
  context.fillRect(0, 0, targetSize, targetSize);
  context.drawImage(video, 0, 0, scaledW, scaledH);

  const imgData = context.getImageData(0, 0, targetSize, targetSize).data;
  const floatData = new Float32Array(3 * targetSize * targetSize);
  const area = targetSize * targetSize;

  for (let i = 0; i < area; i++) {
    const r = imgData[i * 4 + 0] ?? 0;
    const g = imgData[i * 4 + 1] ?? 0;
    const b = imgData[i * 4 + 2] ?? 0;
    floatData[i] = (r - 127.5) / 128.0;            // R
    floatData[area + i] = (g - 127.5) / 128.0;     // G
    floatData[2 * area + i] = (b - 127.5) / 128.0; // B
  }

  return {
    tensor: new ort.Tensor('float32', floatData, [1, 3, targetSize, targetSize]),
    scale,
    srcW,
    srcH,
  };
}

export function calculateIoU(b1: [number, number, number, number], b2: [number, number, number, number]): number {
  const x1 = Math.max(b1[0], b2[0]);
  const y1 = Math.max(b1[1], b2[1]);
  const x2 = Math.min(b1[0] + b1[2], b2[0] + b2[2]);
  const y2 = Math.min(b1[1] + b1[3], b2[1] + b2[3]);
  const inter = Math.max(0, x2 - x1 + 1) * Math.max(0, y2 - y1 + 1);
  const area1 = (b1[2] + 1) * (b1[3] + 1);
  const area2 = (b2[2] + 1) * (b2[3] + 1);
  const union = area1 + area2 - inter;
  return union <= 0 ? 0 : inter / union;
}

export function applyNms(candidates: ScrfdDetection[], iouThreshold = 0.4): ScrfdDetection[] {
  if (candidates.length === 0) return [];
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const picked: ScrfdDetection[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (!a) continue;
    let keep = true;
    for (let j = 0; j < picked.length; j++) {
      const b = picked[j];
      if (b && calculateIoU(a.box, b.box) > iouThreshold) {
        keep = false;
        break;
      }
    }
    if (keep) picked.push(a);
  }
  return picked;
}

export function decodeScrfdOutputs(
  outputs: Record<string, ort.Tensor>,
  outputNames: readonly string[],
  scale: number,
  confThreshold = 0.25,
  nmsThreshold = 0.4,
  targetSize = DEFAULT_TARGET_SIZE,
  onTiming?: (timing: Pick<ScrfdStageTimings, 'decodeMs' | 'nmsMs'>) => void
): ScrfdDetection[] {
  const decodeStartedAt = performance.now();
  const candidates: ScrfdDetection[] = [];

  for (let level = 0; level < STRIDES.length; level++) {
    const stride: number = STRIDES[level] ?? 8;
    const scoreName = outputNames[level];
    const bboxName = outputNames[level + STRIDES.length];
    const kpsName = outputNames[level + STRIDES.length * 2];

    if (!scoreName || !bboxName || !kpsName) {
      throw new Error('SCRFD model is missing five-point keypoint outputs; load a *_bnkps.onnx model.');
    }

    const scoreTensor = outputs[scoreName];
    const bboxTensor = outputs[bboxName];
    const kpsTensor = outputs[kpsName];
    const featureWidth = targetSize / stride;
    const anchorCount = featureWidth * featureWidth * ANCHORS_PER_LOCATION;

    if (
      !scoreTensor ||
      !bboxTensor ||
      !kpsTensor ||
      scoreTensor.data.length !== anchorCount ||
      bboxTensor.data.length !== anchorCount * 4 ||
      kpsTensor.data.length !== anchorCount * 10
    ) {
      if (!kpsTensor || kpsTensor.data.length !== anchorCount * 10) {
        throw new Error(`SCRFD model has no valid five-point keypoints at stride ${stride}; load a *_bnkps.onnx model.`);
      }
      continue;
    }

    const scoreData = scoreTensor.data as Float32Array;
    const bboxData = bboxTensor.data as Float32Array;
    const kpsData = kpsTensor.data as Float32Array;

    for (let i = 0; i < anchorCount; i++) {
      const score = scoreData[i];
      if (score === undefined || score < confThreshold) continue;

      const gridIndex = Math.floor(i / ANCHORS_PER_LOCATION);
      const centerX = (gridIndex % featureWidth) * stride;
      const centerY = Math.floor(gridIndex / featureWidth) * stride;
      const boxOffset = i * 4;

      const dx1 = bboxData[boxOffset] ?? 0;
      const dy1 = bboxData[boxOffset + 1] ?? 0;
      const dx2 = bboxData[boxOffset + 2] ?? 0;
      const dy2 = bboxData[boxOffset + 3] ?? 0;

      const x1 = (centerX - dx1 * stride) / scale;
      const y1 = (centerY - dy1 * stride) / scale;
      const x2 = (centerX + dx2 * stride) / scale;
      const y2 = (centerY + dy2 * stride) / scale;

      const landmarks: [number, number][] = [];
      for (let point = 0; point < 5; point++) {
        const kpsOffset = i * 10 + point * 2;
        const kx = kpsData[kpsOffset] ?? 0;
        const ky = kpsData[kpsOffset + 1] ?? 0;
        landmarks.push([
          (centerX + kx * stride) / scale,
          (centerY + ky * stride) / scale,
        ]);
      }

      candidates.push({
        box: [x1, y1, Math.max(1, x2 - x1), Math.max(1, y2 - y1)],
        score,
        landmarks,
      });
    }
  }

  const decodeMs = performance.now() - decodeStartedAt;
  const nmsStartedAt = performance.now();
  const detections = applyNms(candidates, nmsThreshold);
  onTiming?.({ decodeMs, nmsMs: performance.now() - nmsStartedAt });
  return detections;
}

export async function detectFacesWithScrfd(
  session: ort.InferenceSession,
  video: HTMLVideoElement | HTMLCanvasElement,
  confThreshold = 0.30,
  nmsThreshold = 0.4,
  onTiming?: (timing: ScrfdStageTimings) => void
): Promise<ScrfdFaceBox[]> {
  const targetSize = getScrfdInputSize(
    isMobileFaceOptimizationActive(),
    import.meta.env.VITE_FACE_SCRFD_INPUT_SIZE
  );
  const preprocessStartedAt = performance.now();
  const { tensor, scale, srcW, srcH } = preprocessVideoFrame(video, targetSize);
  const preprocessMs = performance.now() - preprocessStartedAt;
  const inputName = session.inputNames[0] ?? 'input.1';
  const feeds: Record<string, ort.Tensor> = {};
  feeds[inputName] = tensor;

  const inferenceStartedAt = performance.now();
  const outputs = await session.run(feeds);
  const inferenceMs = performance.now() - inferenceStartedAt;
  const rawDetections = decodeScrfdOutputs(
    outputs,
    session.outputNames,
    scale,
    confThreshold,
    nmsThreshold,
    targetSize,
    timings => onTiming?.({ preprocessMs, inferenceMs, ...timings, inputSize: targetSize })
  );

  return rawDetections.map((det) => ({
    x: det.box[0],
    y: det.box[1],
    width: det.box[2],
    height: det.box[3],
    videoWidth: srcW,
    videoHeight: srcH,
    score: det.score,
    landmarks: det.landmarks,
  }));
}
