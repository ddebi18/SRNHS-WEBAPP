import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Camera,
  Maximize2,
  Video,
  ShieldCheck,
  Radio,
  Eye,
  CheckCircle2,
  Info,
  AlertTriangle,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { connectToWhepStream, WebRtcStreamConnection } from '../services/WebRtcStream';
import { useFaceDetection } from '@/features/faceRegistration/hooks/useFaceDetection';
import { useFaceRecognition } from '../hooks/useFaceRecognition';
import { getRecognitionStatusText } from '../lib/recognitionStatus';
import { MIN_ATTENDANCE_LOG_CONFIDENCE } from '../lib/faceNetMatcher';
import { attendanceEventKey, reserveAttendanceEvent } from '../lib/attendanceDedup';
import {
  clampVideoFaceBox,
  faceBoxOverlap,
  getFreshFaceBoxPairs,
  getRecognitionOverlayLabel,
  inspectFaceBoxOverlays,
  mapVideoFaceBoxToViewport,
  type VideoFaceBox,
} from '@/lib/faceOverlayGeometry';
import { supabaseRecognitionAdapter } from '../services/SupabaseRecognitionAdapter';
import { useCamera } from '@/features/faceRegistration/hooks/useCamera';
import type { EventType } from '@/types/domain.types';
import { isSupabaseConfigured } from '@/lib/supabase';
import {
  FACE_DIAGNOSTICS_ENABLED,
  FACE_DECOUPLED_BOXES_ENABLED,
  FACE_STARTUP_OPTIMIZATIONS_ENABLED,
} from '../lib/faceOptimizationFlags';
import { getMedianAndP90 } from '../lib/faceRecognitionDiagnostics';
import {
  areDecoupledOverlayTracksEqual,
  FaceDecoupledOverlay,
  type DecoupledFaceOverlayTrack,
} from '../lib/faceDecoupledOverlay';

interface LiveCameraFeedCardProps {
  className?: string;
}

export const LiveCameraFeedCard: React.FC<LiveCameraFeedCardProps> = ({ className }) => {
  const [selectedCamera, setSelectedCamera] = useState('cam-01');
  const [scanMode, setScanMode] = useState<EventType>('entry');
  const [lastScanNotice, setLastScanNotice] = useState<{
    studentName: string;
    type: EventType;
    time: string;
    alreadyLogged?: boolean;
    error?: string;
  } | null>(null);
  const [dailyCompletedMap, setDailyCompletedMap] = useState<Map<string, string>>(new Map());
  const [dailyHistoryReady, setDailyHistoryReady] = useState(false);
  const [dailyHistoryError, setDailyHistoryError] = useState(false);
  const [currentTime, setCurrentTime] = useState(new Date().toLocaleTimeString());
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [streamState, setStreamState] = useState<'standby' | 'connecting' | 'live' | 'error'>('standby');
  const [isVideoReady, setIsVideoReady] = useState(false);
  const [overlayNow, setOverlayNow] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewfinderRef = useRef<HTMLDivElement>(null);
  const rawDetectionOverlayRef = useRef<HTMLCanvasElement>(null);
  const boxAgeSamplesRef = useRef<number[]>([]);
  const displayLatencySamplesRef = useRef<number[]>([]);
  const sampledDetectionKeysRef = useRef(new Set<string>());
  const boxAgeWindowStartedAtRef = useRef(performance.now());
  const decoupledOverlayRef = useRef(new FaceDecoupledOverlay());
  const [decoupledFaces, setDecoupledFaces] = useState<DecoupledFaceOverlayTrack[]>([]);
  const webRtcConnectionRef = useRef<WebRtcStreamConnection | null>(null);
  const loggedMatchesRef = useRef<Map<string, number>>(new Map());
  const attendanceLogWindowRef = useRef({
    cameraId: '',
    startedAt: performance.now(),
    attempted: 0,
    saved: 0,
    failed: 0,
  });

  useLayoutEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date().toLocaleTimeString());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    attendanceLogWindowRef.current = {
      cameraId: selectedCamera,
      startedAt: performance.now(),
      attempted: 0,
      saved: 0,
      failed: 0,
    };
    if (!FACE_DIAGNOSTICS_ENABLED) return;

    const timer = setInterval(() => {
      const now = performance.now();
      const windowStats = attendanceLogWindowRef.current;
      const elapsedMs = now - windowStats.startedAt;
      console.info('[Attendance] Event logging throughput (10-second window)', {
        cameraId: windowStats.cameraId,
        windowMs: Number(elapsedMs.toFixed(0)),
        attempted: windowStats.attempted,
        saved: windowStats.saved,
        failed: windowStats.failed,
        savedEventsPerSecond: Number((windowStats.saved * 1000 / elapsedMs).toFixed(2)),
      });
      attendanceLogWindowRef.current = {
        cameraId: selectedCamera,
        startedAt: now,
        attempted: 0,
        saved: 0,
        failed: 0,
      };
    }, 10_000);
    return () => clearInterval(timer);
  }, [selectedCamera]);

  const cameras = [
    { id: 'cam-01', name: 'Gate 01 — Main Entrance Turnstile', location: 'Main Gate', node: 'Node-Turnstile-01', eventType: (import.meta.env.VITE_TURNSTILE_CAM_01_EVENT_TYPE || 'entry') as EventType },
    { id: 'cam-02', name: 'Gate 02 — High School Quadrangle',  location: 'Junior High Wing', node: 'Node-Turnstile-02', eventType: (import.meta.env.VITE_TURNSTILE_CAM_02_EVENT_TYPE || 'entry') as EventType },
    { id: 'cam-03', name: 'Gate 03 — Senior High Annex Gate', location: 'SHS Building', node: 'Node-Turnstile-03', eventType: (import.meta.env.VITE_TURNSTILE_CAM_03_EVENT_TYPE || 'entry') as EventType },
  ];

  const currentCam = cameras.find(c => c.id === selectedCamera) || cameras[0]!;
  const streamUrls: Record<string, string | undefined> = {
    'cam-01': import.meta.env.VITE_TURNSTILE_CAM_01_STREAM_URL,
    'cam-02': import.meta.env.VITE_TURNSTILE_CAM_02_STREAM_URL,
    'cam-03': import.meta.env.VITE_TURNSTILE_CAM_03_STREAM_URL,
  };
  const whepUrls: Record<string, string | undefined> = {
    'cam-01': import.meta.env.VITE_TURNSTILE_CAM_01_WHEP_URL,
    'cam-02': import.meta.env.VITE_TURNSTILE_CAM_02_WHEP_URL,
    'cam-03': import.meta.env.VITE_TURNSTILE_CAM_03_WHEP_URL,
  };
  const streamUrl = streamUrls[selectedCamera];
  const whepUrl = whepUrls[selectedCamera];
  const envUseWebcam = import.meta.env.VITE_TURNSTILE_USE_WEBCAM === 'true';
  const hasRemoteSource = Boolean(streamUrl || whepUrl);
  const [useWebcam, setUseWebcam] = useState<boolean>(() => {
    const saved = localStorage.getItem('srnhs_turnstile_use_webcam');
    return saved !== null ? saved === 'true' : (envUseWebcam || !hasRemoteSource);
  });

  const toggleWebcam = () => {
    setUseWebcam(prev => {
      const next = !prev;
      localStorage.setItem('srnhs_turnstile_use_webcam', String(next));
      return next;
    });
  };

  const { stream: webcamStream, start: startWebcam, stop: stopWebcam, errorMessage: cameraErrorMessage } =
    useCamera({ optimizeForMobile: true });
  const hasVideoSource = useWebcam ? Boolean(webcamStream) : Boolean(streamUrl || whepUrl);
  const {
    isFaceDetected,
    allFaceBoxes,
    allFaceBoxesRef,
    detectionFrameRef,
    detectorError,
    startupTimings: detectorStartupTimings,
  } = useFaceDetection(
    videoRef,
    'front',
    hasVideoSource && isVideoReady,
    {
      maxMissedFrames: 0,
      useMediaPipeFallback: true,
      modelUrl: '/models/scrfd/scrfd_500m_bnkps.onnx',
      motionRecognitionFeed: true,
    }
  );
  const {
    isLoading: isRecognitionLoading,
    isReady: isRecognitionReady,
    recognizedFaces,
    error: recognitionError,
    isLive,
    isAnalyzing,
    diagnosticInfo,
    qualityGuidance,
    qualityPassed,
    startupStage,
    startupTimings,
    retryInitialization,
  } = useFaceRecognition(videoRef, hasVideoSource, allFaceBoxesRef, detectionFrameRef, selectedCamera);
  useLayoutEffect(() => {
    if (!FACE_DECOUPLED_BOXES_ENABLED) return;
    if (!hasVideoSource) {
      decoupledOverlayRef.current.reset();
      setDecoupledFaces([]);
      return;
    }
    decoupledOverlayRef.current.updateDetections(allFaceBoxes, performance.now());
    const visible = decoupledOverlayRef.current.getVisible(performance.now());
    setDecoupledFaces(current =>
      areDecoupledOverlayTracksEqual(current, visible) ? current : visible
    );
  }, [allFaceBoxes, hasVideoSource]);
  useLayoutEffect(() => {
    if (!FACE_DECOUPLED_BOXES_ENABLED) return;
    decoupledOverlayRef.current.attachRecognition(recognizedFaces);
    const visible = decoupledOverlayRef.current.getVisible(performance.now());
    setDecoupledFaces(current =>
      areDecoupledOverlayTracksEqual(current, visible) ? current : visible
    );
  }, [recognizedFaces]);
  useEffect(() => {
    if (!FACE_DECOUPLED_BOXES_ENABLED || !hasVideoSource) return;
    const timer = setInterval(() => {
      const visible = decoupledOverlayRef.current.getVisible(performance.now());
      setDecoupledFaces(current =>
        areDecoupledOverlayTracksEqual(current, visible) ? current : visible
      );
    }, 50);
    return () => clearInterval(timer);
  }, [hasVideoSource]);
  const liveFaceBoxPairs = useMemo(
    () => getFreshFaceBoxPairs(
      recognizedFaces.map(face => face.box),
      allFaceBoxes,
      overlayNow
    ),
    [allFaceBoxes, overlayNow, recognizedFaces]
  );
  const liveRecognizedFaces = useMemo(
    () => liveFaceBoxPairs.map(({ boxIndex, detectionIndex }) => ({
      ...recognizedFaces[boxIndex]!,
      box: allFaceBoxes[detectionIndex]!,
    })),
    [allFaceBoxes, liveFaceBoxPairs, recognizedFaces]
  );
  const overlayFaces = FACE_DECOUPLED_BOXES_ENABLED
    ? decoupledFaces.map(track => ({
        id: track.id,
        box: track.box,
        student: track.recognition?.student ?? null,
        status: track.status,
        diagnostic: track.recognition?.diagnostic ?? {},
      }))
    : liveRecognizedFaces;
  const pairedDetectionIndices = new Set(liveFaceBoxPairs.map(pair => pair.detectionIndex));
  const unmatchedFaceBoxes = allFaceBoxes.filter((_, index) => !pairedDetectionIndices.has(index));
  const liveMatchedStudents = useMemo(() => Array.from(
    new Map(
      liveRecognizedFaces
        .map(face => face.student)
        .filter((student): student is NonNullable<typeof student> => student !== null)
        .map(student => [student.id, student])
    ).values()
  ), [liveRecognizedFaces]);
  const liveMatchedStudent = liveRecognizedFaces.find(face => face.student)?.student ?? null;
  const isAnyFaceDetected = isFaceDetected || allFaceBoxes.length > 0;

  useEffect(() => {
    if (!FACE_DIAGNOSTICS_ENABLED || !hasVideoSource) return;

    const overlayChecks = inspectFaceBoxOverlays(
      recognizedFaces.map(face => face.box),
      allFaceBoxes,
      performance.now()
    );
    recognizedFaces.forEach((face, index) => {
      const closestDetection = allFaceBoxes
        .map((box, detectionIndex) => ({
          box,
          detectionIndex,
          ...faceBoxOverlap(face.box, box),
        }))
        .sort((a, b) => b.iou - a.iou || a.centerDistance - b.centerDistance)[0];
      console.debug('[FaceOverlay] Face render decision', {
        detectionIndex: closestDetection?.detectionIndex ?? null,
        trackId: face.id,
        selectedForExtraction: face.diagnostic.selectedForExtraction ?? false,
        trackExists: face.diagnostic.trackExists ?? true,
        trackStatus: face.status,
        overlayFilteredReasons: overlayChecks[index]?.reasons ?? ['no_track_result'],
        iouWithClosestDetection: Number((closestDetection?.iou ?? 0).toFixed(3)),
        centerDistancePx: Number((closestDetection?.centerDistance ?? 0).toFixed(1)),
      });
    });
    allFaceBoxes.forEach((box, detectionIndex) => {
      const bestMatch = recognizedFaces
        .map((face, index) => ({ face, index, ...faceBoxOverlap(box, face.box) }))
        .sort((a, b) => b.iou - a.iou || a.centerDistance - b.centerDistance)[0];
      console.debug('[FaceOverlay] Detection render decision', {
        detectionIndex,
        selectedForExtraction: bestMatch?.face.diagnostic.selectedForExtraction ?? false,
        trackExists: Boolean(bestMatch),
        trackId: bestMatch?.face.id ?? null,
        trackStatus: bestMatch?.face.status ?? 'no_track_result',
        overlayFilteredReasons: bestMatch
          ? overlayChecks[bestMatch.index]?.reasons ?? []
          : ['no_track_result'],
        detectorSource: box.detectorSource ?? 'scrfd',
      });
    });
  }, [allFaceBoxes, hasVideoSource, recognizedFaces]);

  const getOverlayStyle = (box: VideoFaceBox): React.CSSProperties => {
    const { box: visibleBox } = clampVideoFaceBox(box);
    if (visibleBox.width <= 0 || visibleBox.height <= 0) return { display: 'none' };
    const video = videoRef.current;
    const parent = viewfinderRef.current;
    const videoRect = video?.getBoundingClientRect();
    const parentRect = parent?.getBoundingClientRect();
    const computedVideoStyle = video ? getComputedStyle(video) : null;
    const mirrored = computedVideoStyle?.transform.startsWith('matrix(-') ?? false;
    const fit = computedVideoStyle?.objectFit === 'contain' ? 'contain' : 'cover';
    if (!videoRect || !parentRect) {
      return {
        display: 'none',
      };
    }
    const mapped = mapVideoFaceBoxToViewport(
      visibleBox,
      { width: videoRect.width, height: videoRect.height },
      fit,
      mirrored
    );
    if (!mapped) return { display: 'none' };

    return {
      left: `${videoRect.left - parentRect.left + mapped.left * videoRect.width / 100}px`,
      top: `${videoRect.top - parentRect.top + mapped.top * videoRect.height / 100}px`,
      width: `${mapped.width * videoRect.width / 100}px`,
      height: `${mapped.height * videoRect.height / 100}px`,
      minWidth: '4px',
      minHeight: '4px',
    };
  };

  useEffect(() => {
    if (!hasVideoSource) return;
    const timer = setInterval(() => setOverlayNow(performance.now()), 100);
    return () => clearInterval(timer);
  }, [hasVideoSource]);

  useEffect(() => {
    if (!FACE_DIAGNOSTICS_ENABLED) return;
    if (FACE_DECOUPLED_BOXES_ENABLED) return;
    const canvas = rawDetectionOverlayRef.current;
    const parent = viewfinderRef.current;
    if (!canvas || !parent) return;
    const rect = parent.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);
    context.strokeStyle = '#00e5ff';
    context.fillStyle = '#00e5ff';
    context.lineWidth = 2;
    const freshIndices = inspectFaceBoxOverlays(allFaceBoxes, allFaceBoxes, overlayNow)
      .filter(check => check.visible)
      .map(check => check.index);
    for (const index of freshIndices) {
      const box = allFaceBoxes[index]!;
      const style = getOverlayStyle(box);
      const left = Number.parseFloat(String(style.left));
      const top = Number.parseFloat(String(style.top));
      const width = Number.parseFloat(String(style.width));
      const height = Number.parseFloat(String(style.height));
      context.strokeRect(left, top, width, height);
      context.font = '12px monospace';
      context.fillText(
        `SCRFD ${Math.round(box.x)},${Math.round(box.y)}`,
        left,
        Math.max(12, top - 4)
      );
    }
  }, [allFaceBoxes, isFullscreen, overlayNow]);

  useEffect(() => {
    if (!FACE_DIAGNOSTICS_ENABLED) return;
    const samples = FACE_DECOUPLED_BOXES_ENABLED
      ? decoupledFaces.map(face => ({ id: face.id, box: face.box }))
      : [
          ...liveRecognizedFaces.map(face => ({ id: face.id, box: face.box })),
          ...unmatchedFaceBoxes.map((box, index) => ({ id: `detection-${index}`, box })),
        ];
    if (samples.length === 0) return;
    const frame = requestAnimationFrame(() => {
      const drawnAt = performance.now();
      samples.forEach(({ id, box }) => {
        const detectedAt = box.detectionResultAt ?? box.frameCapturedAt;
        if (detectedAt === undefined) return;
        const sampleKey = `${detectedAt}:${box.x.toFixed(1)}:${box.y.toFixed(1)}:${box.width.toFixed(1)}:${box.height.toFixed(1)}`;
        if (sampledDetectionKeysRef.current.has(sampleKey)) return;
        sampledDetectionKeysRef.current.add(sampleKey);
        const ageMs = drawnAt - detectedAt;
        boxAgeSamplesRef.current.push(ageMs);
        displayLatencySamplesRef.current.push(ageMs);
        console.debug('[FaceOverlay] Detection-to-display sample', {
          trackId: id,
          frameTimestamp: box.frameTimestamp ?? null,
          detectionResultAt: Number(detectedAt.toFixed(1)),
          displayedAt: Number(drawnAt.toFixed(1)),
          boxAgeMs: Number(ageMs.toFixed(1)),
        });
      });
      if (drawnAt - boxAgeWindowStartedAtRef.current < 10_000) return;
      const boxAgeStats = getMedianAndP90(boxAgeSamplesRef.current);
      const displayStats = getMedianAndP90(displayLatencySamplesRef.current);
      const summary = (values: number[], p90: number | null) => ({
        samples: values.length,
        averageMs: values.length
          ? Number((values.reduce((sum, age) => sum + age, 0) / values.length).toFixed(1))
          : null,
        p90Ms: p90,
      });
      console.info('[FaceOverlay] Box age summary (10-second window)', {
        timestampBasis: 'displayedAt - detectionResultAt (actual visible box)',
        ...summary(boxAgeSamplesRef.current, boxAgeStats.p90),
      });
      console.info('[FaceOverlay] Detection-to-display latency (10-second window)', {
        ...summary(displayLatencySamplesRef.current, displayStats.p90),
      });
      boxAgeSamplesRef.current = [];
      displayLatencySamplesRef.current = [];
      sampledDetectionKeysRef.current.clear();
      boxAgeWindowStartedAtRef.current = drawnAt;
    });
    return () => cancelAnimationFrame(frame);
  }, [allFaceBoxes, decoupledFaces, liveRecognizedFaces, recognizedFaces, unmatchedFaceBoxes]);

  useEffect(() => {
    if (!useWebcam) {
      stopWebcam();
      return;
    }

    setStreamState('connecting');
    startWebcam();
    return () => stopWebcam();
  }, [useWebcam, startWebcam, stopWebcam]);

  // Synchronize video stream and readiness across camera selections (Gate 01, Gate 02, Gate 03)
  useEffect(() => {
    if (useWebcam) {
      if (videoRef.current && webcamStream) {
        if (videoRef.current.srcObject !== webcamStream) {
          videoRef.current.srcObject = webcamStream;
        }
        if (videoRef.current.paused) {
          videoRef.current.play().catch(() => {});
        }
        if (videoRef.current.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          setIsVideoReady(true);
          setStreamState('live');
        }
      }
    } else {
      setIsVideoReady(false);
      setStreamState(streamUrl || whepUrl ? 'connecting' : 'standby');
    }
  }, [selectedCamera, streamUrl, whepUrl, useWebcam, webcamStream]);

  // Sync daily completed Time-In and Time-Out events (enforcing once per day per student)
  useEffect(() => {
    const syncDailyLogs = (events: any[]) => {
      const map = new Map<string, string>();
      events.forEach(e => {
        if (attendanceEventKey(e.student_id || e.student_lrn || '', e.event_type, e.captured_at) ===
            attendanceEventKey(e.student_id || e.student_lrn || '', e.event_type, new Date())) {
          const time = new Date(e.captured_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          if (e.student_id) map.set(attendanceEventKey(e.student_id, e.event_type, e.captured_at), time);
          if (e.student_lrn) map.set(attendanceEventKey(e.student_lrn, e.event_type, e.captured_at), time);
        }
      });
      setDailyCompletedMap(map);
      setDailyHistoryError(false);
      setDailyHistoryReady(true);
    };

    const fetchAttendanceHistory = () => supabaseRecognitionAdapter.getEvents({
      strictCloud: isSupabaseConfigured,
    });
    fetchAttendanceHistory().then(syncDailyLogs).catch(error => {
      setDailyHistoryError(true);
      console.error('Attendance history could not be loaded; automatic camera logging is paused:', error);
    });
    const unsub = supabaseRecognitionAdapter.subscribeToEvents(() => {
      fetchAttendanceHistory().then(syncDailyLogs).catch(error => {
        setDailyHistoryError(true);
        console.error('Attendance history refresh failed; automatic camera logging is paused:', error);
      });
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!isLive || !dailyHistoryReady || dailyHistoryError) return;

    for (const student of liveMatchedStudents) {
      if (student.confidence < MIN_ATTENDANCE_LOG_CONFIDENCE) continue;

      const logKey = attendanceEventKey(student.id, scanMode, new Date());
      const alreadyLoggedTime = dailyCompletedMap.get(logKey);

      if (alreadyLoggedTime) {
        // Student already completed this event today: enforce 1 Time-In and 1 Time-Out per day
        const lastNoticeCooldown = loggedMatchesRef.current.get(`${student.id}_already_${scanMode}`) || 0;
        if (Date.now() - lastNoticeCooldown > 15_000) {
          loggedMatchesRef.current.set(`${student.id}_already_${scanMode}`, Date.now());
          setLastScanNotice({
            studentName: student.name,
            type: scanMode,
            time: alreadyLoggedTime,
            alreadyLogged: true,
          });
          setTimeout(() => setLastScanNotice(null), 4000);
        }
        continue;
      }

      if (!reserveAttendanceEvent(loggedMatchesRef.current, logKey)) continue;
      const eventCameraId = currentCam.id;
      if (FACE_DIAGNOSTICS_ENABLED && attendanceLogWindowRef.current.cameraId === eventCameraId) {
        attendanceLogWindowRef.current.attempted++;
      }
      supabaseRecognitionAdapter.logRecognitionEvent({
        student_id: student.id,
        student_name: student.name,
        student_lrn: student.studentNumber,
        event_type: scanMode,
        camera_id: currentCam.id,
        gate_id: currentCam.id,
        room_name: currentCam.name,
        confidence_score: student.confidence,
      }).then(evt => {
        if (FACE_DIAGNOSTICS_ENABLED && attendanceLogWindowRef.current.cameraId === eventCameraId) {
          attendanceLogWindowRef.current.saved++;
        }
        const timeStr = new Date(evt?.captured_at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        setLastScanNotice({
          studentName: student.name,
          type: scanMode,
          time: timeStr,
          alreadyLogged: false,
        });
        setTimeout(() => setLastScanNotice(null), 4000);
      }).catch(error => {
        if (FACE_DIAGNOSTICS_ENABLED && attendanceLogWindowRef.current.cameraId === eventCameraId) {
          attendanceLogWindowRef.current.failed++;
        }
        loggedMatchesRef.current.delete(logKey);
        console.warn('Could not log recognized turnstile entry:', error);
        setLastScanNotice({
          studentName: student.name,
          type: scanMode,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          error: error instanceof Error ? error.message : 'Cloud gate log failed; the scan remains local only.',
        });
        setTimeout(() => setLastScanNotice(null), 6000);
      });
    }
  }, [
    liveMatchedStudents,
    isLive,
    scanMode,
    currentCam.id,
    currentCam.name,
    dailyCompletedMap,
    dailyHistoryReady,
    dailyHistoryError,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    webRtcConnectionRef.current?.close();
    webRtcConnectionRef.current = null;

    if (useWebcam || !whepUrl || !videoRef.current) {
      if (!useWebcam) {
        setStreamState(streamUrl ? 'connecting' : 'standby');
      }
      return () => controller.abort();
    }

    setStreamState('connecting');
    connectToWhepStream(videoRef.current, whepUrl, controller.signal)
      .then(connection => {
        if (controller.signal.aborted) {
          connection.close();
          return;
        }
        webRtcConnectionRef.current = connection;
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setStreamState('error');
          console.warn('WebRTC turnstile stream connection failed:', error);
        }
      });

    return () => {
      controller.abort();
      webRtcConnectionRef.current?.close();
      webRtcConnectionRef.current = null;
    };
  }, [streamUrl, whepUrl, useWebcam]);

  return (
    <>
      <div
        className={cn(
          'min-w-0 w-full bg-white dark:bg-[#0A2016] rounded-3xl border border-emerald-950/10 dark:border-emerald-800/40 shadow-xs overflow-hidden transition-colors flex flex-col',
          className
        )}
      >
        {/* ── Card Header ─────────────────────────────────────────────────── */}
        <div className="px-4 py-3 sm:px-5 sm:py-3.5 border-b border-emerald-950/5 dark:border-emerald-800/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-emerald-50/20 dark:bg-[#071A11]">
          <div className="min-w-0 flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-primary text-white shadow-xs shrink-0">
              <Video className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-slate-900 dark:text-emerald-50 tracking-tight">Live Turnstile Camera Feed</h3>
                <span className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border',
                  streamState === 'live'
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                    : streamState === 'error'
                      ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                      : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                )}>
                  <span className={cn(
                    'w-1.5 h-1.5 rounded-full',
                    streamState === 'live' ? 'bg-emerald-500 animate-pulse' : streamState === 'error' ? 'bg-rose-500' : 'bg-amber-500'
                  )} />
                  {streamState === 'live' ? 'Live Stream' : streamState === 'connecting' ? 'Connecting' : streamState === 'error' ? 'Stream Error' : 'Standby'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-emerald-400/80 mt-0.5">
                Facial recognition edge node with automated attendance logging
              </p>
            </div>
          </div>

          {/* Mode Switcher: Time-In vs Time-Out, Camera Selector & Webcam Toggle */}
          <div className="min-w-0 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={toggleWebcam}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer shadow-xs active:scale-95',
                useWebcam
                  ? 'bg-primary text-white border-primary shadow-emerald-900/20'
                  : 'bg-white dark:bg-[#0E2A1E] text-slate-700 dark:text-emerald-200 border-emerald-950/15 dark:border-emerald-800/50 hover:bg-emerald-50/50 dark:hover:bg-[#143828]'
              )}
              title={useWebcam ? 'Click to switch to IP/RTSP Stream mode' : 'Click to use your device webcam'}
            >
              <Camera className="w-3.5 h-3.5" />
              <span>{useWebcam ? 'Webcam Active' : 'Use Webcam'}</span>
            </button>

            <div className="inline-flex items-center bg-slate-100 dark:bg-[#06180F] rounded-xl p-1 border border-emerald-950/10 dark:border-emerald-800/40">
              <button
                type="button"
                onClick={() => setScanMode('entry')}
                className={cn(
                  'flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer active:scale-95',
                  scanMode === 'entry'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-emerald-400 hover:text-slate-900 dark:hover:text-emerald-200'
                )}
              >
                <span className={cn('w-1.5 h-1.5 rounded-full', scanMode === 'entry' ? 'bg-white' : 'bg-emerald-500')} />
                Time-In
              </button>
              <button
                type="button"
                onClick={() => setScanMode('exit')}
                className={cn(
                  'flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer active:scale-95',
                  scanMode === 'exit'
                    ? 'bg-amber-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-emerald-400 hover:text-slate-900 dark:hover:text-emerald-200'
                )}
              >
                <span className={cn('w-1.5 h-1.5 rounded-full', scanMode === 'exit' ? 'bg-white' : 'bg-amber-500')} />
                Time-Out
              </button>
            </div>

            <select
              value={selectedCamera}
              onChange={e => setSelectedCamera(e.target.value)}
              className="min-w-0 w-full max-w-full sm:w-auto px-3 py-1.5 text-xs font-semibold rounded-xl border border-emerald-950/15 dark:border-emerald-800/50 bg-white dark:bg-[#0E2A1E] text-slate-900 dark:text-emerald-100 shadow-xs focus:outline-none cursor-pointer"
            >
              {cameras.map(cam => (
                <option key={cam.id} value={cam.id} className="dark:bg-[#0A2016]">
                  {cam.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* ── Viewfinder Video Canvas Area ──────────────── */}
        <div className="min-w-0 p-3 sm:p-4 lg:p-5 flex-1 flex flex-col">
          <div
            ref={viewfinderRef}
            className={cn(
              'bg-[#040D08] overflow-hidden flex flex-col justify-between transition-all duration-200',
              isFullscreen
                ? 'fixed inset-0 z-50 p-4 sm:p-6 bg-black/95 rounded-none border-0'
                : 'relative w-full aspect-[4/3] sm:aspect-video min-h-[250px] sm:min-h-[300px] rounded-2xl border border-emerald-950/40 dark:border-emerald-800/60 p-2.5 sm:p-4 shadow-inner group'
            )}
          >
            {/* Subtle Grid / Scanline Background */}
            <div className="absolute inset-0 bg-[radial-gradient(#334155_1px,transparent_1px)] [background-size:20px_20px] opacity-20 pointer-events-none" />

            {/* Viewfinder Target Framing Reticles */}
            <div className="absolute top-2.5 left-2.5 sm:top-3 sm:left-3 w-4 h-4 sm:w-5 sm:h-5 border-t-2 border-l-2 border-emerald-500/80 rounded-tl-sm pointer-events-none" />
            <div className="absolute top-2.5 right-2.5 sm:top-3 sm:right-3 w-4 h-4 sm:w-5 sm:h-5 border-t-2 border-r-2 border-emerald-500/80 rounded-tr-sm pointer-events-none" />
            <div className="absolute bottom-2.5 left-2.5 sm:bottom-3 sm:left-3 w-4 h-4 sm:w-5 sm:h-5 border-b-2 border-l-2 border-emerald-500/80 rounded-bl-sm pointer-events-none" />
            <div className="absolute bottom-2.5 right-2.5 sm:bottom-3 sm:right-3 w-4 h-4 sm:w-5 sm:h-5 border-b-2 border-r-2 border-emerald-500/80 rounded-br-sm pointer-events-none" />

            {/* Top HUD Overlay */}
            <div className="relative z-10 min-w-0 flex items-center justify-between gap-2 text-[10px] sm:text-[11px] font-mono text-emerald-400/90 drop-shadow">
              <div className="flex items-center gap-1.5 sm:gap-2 bg-black/70 backdrop-blur-md px-2 sm:px-2.5 py-1 rounded-lg border border-emerald-500/30">
                <Radio className="w-3 h-3 text-emerald-400 animate-pulse" />
                <span>{currentCam.id.toUpperCase()} · {scanMode === 'entry' ? 'TIME-IN' : 'TIME-OUT'}</span>
              </div>
              <div className="min-w-0 flex items-center gap-2">
                <div className="bg-black/70 backdrop-blur-md px-2 sm:px-2.5 py-1 rounded-lg border border-slate-700/50 text-slate-300">
                  {currentTime}
                </div>
                {isFullscreen && (
                  <button
                    onClick={() => setIsFullscreen(false)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/30 hover:bg-rose-500/30 font-bold transition-colors cursor-pointer"
                    title="Exit Fullscreen"
                  >
                    <Maximize2 className="w-3 h-3" />
                    <span>Close</span>
                  </button>
                )}
              </div>
            </div>

            {/* Real-time Scan Confirmation Banner */}
            <AnimatePresence>
              {lastScanNotice && (
                <motion.div
                  initial={{ opacity: 0, y: -8, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -8, scale: 0.96 }}
                  className={cn(
                    'relative z-20 mx-auto max-w-md w-full px-4 py-2 rounded-xl text-center shadow-lg border backdrop-blur-md flex items-center justify-center gap-2 text-xs font-black',
                    lastScanNotice.error
                      ? 'bg-rose-950/95 text-rose-100 border-rose-500/70'
                      : lastScanNotice.alreadyLogged
                      ? 'bg-amber-500/90 text-slate-950 border-amber-400/60 shadow-amber-500/20'
                      : lastScanNotice.type === 'entry'
                      ? 'bg-emerald-500/90 text-white border-emerald-400/50'
                      : 'bg-amber-500/90 text-slate-950 border-amber-400/50'
                  )}
                >
                  {lastScanNotice.error ? (
                    <>
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{lastScanNotice.studentName}: {lastScanNotice.error}</span>
                    </>
                  ) : lastScanNotice.alreadyLogged ? (
                    <>
                      <Info className="w-4 h-4 shrink-0" />
                      <span>
                        Already {lastScanNotice.type === 'entry' ? 'Timed-In' : 'Timed-Out'} Today: {lastScanNotice.studentName} ({lastScanNotice.time})
                      </span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        {lastScanNotice.type === 'entry' ? 'Time-In Logged' : 'Time-Out Logged'}: {lastScanNotice.studentName} at {lastScanNotice.time}
                      </span>
                    </>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {((useWebcam && webcamStream) || (!useWebcam && (streamUrl || whepUrl))) && (
              <video
                ref={(el) => {
                  (videoRef as React.MutableRefObject<HTMLVideoElement | null>).current = el;
                  if (el && useWebcam && webcamStream && el.srcObject !== webcamStream) {
                    el.srcObject = webcamStream;
                    el.play().catch(() => {});
                  }
                }}
                {...(!useWebcam && streamUrl ? { src: streamUrl } : {})}
                autoPlay
                muted
                playsInline
                onLoadStart={() => setStreamState('connecting')}
                onLoadedData={() => {
                  setIsVideoReady(true);
                  setStreamState('live');
                }}
                onPlaying={() => {
                  setIsVideoReady(true);
                  setStreamState('live');
                }}
                onError={() => {
                  if (!useWebcam) setStreamState('error');
                }}
                className={cn(
                  'absolute inset-0 z-0 w-full h-full',
                  isFullscreen ? 'object-contain' : 'object-cover'
                )}
                style={{ transform: 'scaleX(-1)' }}
              />
            )}

            {FACE_DIAGNOSTICS_ENABLED && !FACE_DECOUPLED_BOXES_ENABLED && (
              <canvas
                ref={rawDetectionOverlayRef}
                aria-hidden="true"
                className="absolute inset-0 z-[5] pointer-events-none"
              />
            )}

            {overlayFaces.map(face => (
              (() => {
                const { clipped } = clampVideoFaceBox(face.box);
                const isScanning = face.status === 'scanning';
                const label = FACE_DECOUPLED_BOXES_ENABLED && isScanning
                  ? 'Scanning...'
                  : getRecognitionOverlayLabel(face.status, {
                    studentName: face.student
                      ? `${face.student.name} · ${scanMode === 'entry' ? 'Time-In' : 'Time-Out'}`
                      : undefined,
                    edgeClipped: clipped,
                    reason: face.diagnostic.reason,
                  }
                );
                return (
              <div
                key={face.id}
                title={face.diagnostic.reason ?? face.status}
                className={cn(
                  'absolute z-10 border-2 rounded-lg pointer-events-none',
                  !FACE_DECOUPLED_BOXES_ENABLED && 'transition-all duration-150',
                  face.student
                    ? 'border-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.35)]'
                    : isScanning
                      ? 'border-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.35)]'
                      : 'border-rose-400 shadow-[0_0_12px_rgba(244,63,94,0.35)]'
                )}
                style={getOverlayStyle(face.box)}
              >
                <span
                  className={cn(
                    'absolute -top-6 left-0 px-2 py-1 rounded-md text-[9px] sm:text-[10px] font-black whitespace-nowrap shadow-lg',
                    face.student
                      ? 'bg-emerald-400 text-slate-950'
                      : isScanning
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-rose-500 text-white'
                  )}
                >
                  {label}
                  {import.meta.env.DEV && (
                    <span className="block font-mono font-medium normal-case">
                      T+{face.diagnostic.timeToConfirmMs ?? 0}ms · {face.diagnostic.scansUsed ?? 0} scans
                      {face.diagnostic.reason && ` · ${face.diagnostic.reason}`}
                    </span>
                  )}
                </span>
              </div>
                );
              })()
            ))}

            {!FACE_DECOUPLED_BOXES_ENABLED && unmatchedFaceBoxes.map((box, index) => (
              <div
                key={`detected-face-${index}`}
                title="Face detected; recognition is in progress"
                className="absolute z-10 border-2 border-amber-400 rounded-lg pointer-events-none shadow-[0_0_12px_rgba(251,191,36,0.35)]"
                style={getOverlayStyle(box)}
              >
                <span className="absolute -top-6 left-0 px-1.5 py-0.5 rounded-md bg-amber-400 text-slate-950 text-[9px] sm:text-[10px] font-black uppercase tracking-wider whitespace-nowrap shadow-lg">
                  Face detected
                </span>
              </div>
            ))}

            {/* Center Standby Viewfinder Placeholder */}
            {!hasVideoSource && (
              <div className="relative z-10 my-auto text-center space-y-2 sm:space-y-3 py-4 sm:py-6 px-4">
                <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center mx-auto text-emerald-400">
                  <Camera className="w-5 h-5" />
                </div>

                <div className="space-y-1 max-w-sm mx-auto px-2">
                  <div className="text-xs sm:text-sm font-semibold text-slate-100">
                    No camera stream connected
                  </div>
                  <p className="text-[11px] sm:text-xs text-slate-400 leading-relaxed">
                    Connect a turnstile camera endpoint or switch on your device webcam for testing.
                  </p>
                </div>

                <div className="pt-1 flex flex-col sm:flex-row items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setUseWebcam(true);
                      localStorage.setItem('srnhs_turnstile_use_webcam', 'true');
                    }}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-light text-white font-medium text-xs shadow-sm transition-colors cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>Turn On Device Webcam</span>
                  </button>
                </div>

                {cameraErrorMessage && useWebcam && (
                  <div className="text-xs text-rose-400 bg-rose-950/60 border border-rose-800/60 rounded-lg p-2 max-w-sm mx-auto">
                    {cameraErrorMessage}
                  </div>
                )}

                <div className="inline-flex items-center gap-2 px-2 py-1 rounded-md bg-slate-900 border border-slate-800 text-[10px] font-mono text-slate-400 max-w-full truncate">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0" />
                  <span className="truncate">Source: {streamUrl || whepUrl || 'rtsp://camera01.srnhs.local:554/live/ch0'}</span>
                </div>
              </div>
            )}

            {/* Facial landmark matching guidance */}
            {hasVideoSource && isVideoReady && isAnyFaceDetected && qualityGuidance && (
              <div className={cn(
                "absolute top-14 inset-x-2.5 sm:inset-x-4 z-10 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center justify-between gap-2 shadow-md backdrop-blur-sm transition-all",
                qualityPassed && isLive
                  ? "bg-emerald-950/85 border-emerald-500/50 text-emerald-200"
                  : "bg-amber-950/85 border-amber-500/50 text-amber-200"
              )}>
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className={cn("w-2 h-2 rounded-full shrink-0", qualityPassed && isLive ? "bg-emerald-400 animate-pulse" : "bg-amber-400 animate-ping")} />
                  <span className="truncate">{qualityGuidance}</span>
                </div>
              </div>
            )}

            {/* Bottom HUD Overlay */}
            <div className="relative z-10 flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400 bg-black/80 px-2.5 py-1.5 rounded-md border border-slate-800">
              <div className="min-w-0 flex items-center gap-2 text-slate-300 max-w-full truncate">
                <ShieldCheck className={cn('w-3.5 h-3.5 shrink-0', recognitionError ? 'text-amber-400' : isLive ? 'text-green-400' : 'text-amber-400')} />
                <span className="truncate">
                  {dailyHistoryError
                    ? 'Attendance history unavailable; automatic logging paused'
                    : startupStage === 'error'
                    ? recognitionError || 'Face recognition could not be initialized.'
                    : recognitionError
                    ? 'Enrollment required for recognition'
                    : FACE_STARTUP_OPTIMIZATIONS_ENABLED && startupStage !== 'ready' && startupStage !== 'idle'
                    ? startupStage === 'loading_models' ? 'Loading models...' : 'Loading students...'
                    : detectorError
                    ? `Error: ${detectorError}`
                    : FACE_STARTUP_OPTIMIZATIONS_ENABLED && startupStage === 'ready' && !isAnyFaceDetected
                    ? 'Ready'
                    : getRecognitionStatusText({
                    matchedStudent: liveMatchedStudent,
                    isLoading: isRecognitionLoading,
                    isReady: isRecognitionReady,
                    isFaceDetected: isAnyFaceDetected,
                    isAnalyzing,
                  })}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {recognitionError && (
                  <span className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[8px] uppercase tracking-wide text-amber-200">
                    Notice
                  </span>
                )}
                {isAnyFaceDetected && (
                  <span className={cn(
                    'px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase shrink-0',
                    isLive
                      ? 'bg-green-500/20 text-green-300 border border-green-500/30'
                      : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                  )}>
                    {isLive ? 'LIVE' : 'WAIT'}
                  </span>
                )}
              </div>
            </div>

          </div>

          {/* ── Stream Status & Action Bar ───────────────────────────────── */}
          <div className="mt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-500 dark:text-emerald-400/80 text-xs">
              <Eye className="w-3.5 h-3.5 text-primary dark:text-emerald-400 shrink-0" />
              <span className="truncate">{diagnosticInfo || 'Recognition runs continuously.'}</span>
            </div>

            <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
              {FACE_STARTUP_OPTIMIZATIONS_ENABLED && startupStage === 'error' && (
                <button
                  type="button"
                  onClick={retryInitialization}
                  className="px-3 py-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-200 hover:bg-amber-500/20 text-xs font-semibold"
                >
                  Retry recognition
                </button>
              )}
              <button
                onClick={() => setIsFullscreen(!isFullscreen)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-emerald-950/15 dark:border-emerald-800/50 text-slate-700 dark:text-emerald-200 hover:bg-emerald-50 dark:hover:bg-[#143828] transition-all shadow-xs text-xs font-semibold active:scale-95 cursor-pointer"
                title="Toggle Expanded View"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Expand</span>
              </button>
            </div>
          </div>
          {FACE_DIAGNOSTICS_ENABLED && (
            <details className="mt-2 text-[10px] text-slate-500 dark:text-emerald-400/70">
              <summary className="cursor-pointer">Face performance diagnostics</summary>
              <div className="mt-1 grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1">
                <span>Face-api models: {startupTimings.faceApiModelMs?.toFixed(0) ?? '—'}ms</span>
                <span>SCRFD load/init: {detectorStartupTimings.scrfdLoadMs?.toFixed(0) ?? '—'}ms</span>
                <span>MediaPipe fallback: {detectorStartupTimings.mediaPipeLoadMs === null ? 'not loaded' : `${detectorStartupTimings.mediaPipeLoadMs.toFixed(0)}ms`}</span>
                <span>Student roster: {startupTimings.rosterFetchMs?.toFixed(0) ?? '—'}ms</span>
                <span>Legacy descriptors: {startupTimings.legacyDescriptorMs?.toFixed(0) ?? 'pending'}ms</span>
                <span>Page open → first recognition: {startupTimings.firstRecognitionMs?.toFixed(0) ?? 'pending'}ms</span>
              </div>
            </details>
          )}
        </div>
      </div>
    </>
  );
};
