import React, { useEffect, useState, useRef, useMemo } from 'react';
import { RecognitionEvent } from '@/types/domain.types';
import { Student as FaceRegistrationStudent } from '@/features/faceRegistration/types';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { supabaseRecognitionAdapter } from '../services/SupabaseRecognitionAdapter';
import { DataTable, Column } from '@/components/ui/DataTable';
import { SourceBadge } from '@/components/ui/StatusBadge';
import { ManualEntryModal } from './ManualEntryModal';
import { LiveCameraFeedCard } from './LiveCameraFeedCard';
import { Modal } from '@/components/ui/Modal';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { Plus, RefreshCw, User, ShieldAlert, AlertCircle, Eye, ShieldCheck, Clock, UserPlus, Trash2, X } from 'lucide-react';
import { useRole } from '@/hooks/useRole';
import { ForbiddenState } from '@/components/ui/StateViews';
import { cn } from '@/lib/utils';
import { RecognitionResultBanner } from './RecognitionResultBanner';
import { unknownFaceCapture } from '../lib/unknownFaceCapture';
import { getStoredStudents, saveStoredStudents } from '@/features/faceRegistration/api';
import { ensureFaceNetModels } from '../lib/faceNetEngine';

export const LiveGateLog: React.FC = () => {
  const { isAdmin, isTeacher } = useRole();
  const [events, setEvents] = useState<RecognitionEvent[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [selectedSecurityEvent, setSelectedSecurityEvent] = useState<RecognitionEvent | null>(null);
  const [unknownTabActive, setUnknownTabActive] = useState(false);
  const [deletingEventId, setDeletingEventId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadEvents = async () => {
    setIsLoading(true);
    const data = await supabaseRecognitionAdapter.getEvents();
    setEvents(data);
    setIsLoading(false);
  };

  /** Delete a single security event record (unidentified/ambiguous) from the Gate Log. */
  const handleDeleteSecurityEvent = async (eventId: string) => {
    setDeleteError(null);
    setDeletingEventId(eventId);
    try {
      await supabaseRecognitionAdapter.deleteRecognitionEvent(eventId);
      // Remove optimistically from local state so the UI updates immediately.
      setEvents(prev => prev.filter(e => e.id !== eventId));
      if (selectedSecurityEvent?.id === eventId) {
        setSelectedSecurityEvent(null);
      }
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete record.');
      console.error('[GateLog] deleteRecognitionEvent failed:', err);
    } finally {
      setDeletingEventId(null);
    }
  };

  useEffect(() => {
    loadEvents();
    void unknownFaceCapture.init();
    const unsubscribe = supabaseRecognitionAdapter.subscribeToEvents(_newEvent => {
      supabaseRecognitionAdapter.getEvents().then(setEvents);
    });
    return () => unsubscribe();
  }, []);

  if (!isAdmin && !isTeacher) {
    return <ForbiddenState message="Gate attendance logs are restricted to School Administrators and Teachers." />;
  }

  // Summary counts
  const entries = events.filter(e => e.event_type === 'entry' && e.status !== 'unidentified' && e.status !== 'ambiguous').length;
  const exits = events.filter(e => e.event_type === 'exit' && e.status !== 'unidentified' && e.status !== 'ambiguous').length;
  const securityAlerts = events.filter(e => e.status === 'unidentified' || e.status === 'ambiguous').length;

  const columns: Column<RecognitionEvent>[] = [
    {
      header: 'Student / Subject',
      cell: evt => {
        const isUnidentified = evt.status === 'unidentified';
        const isAmbiguous = evt.status === 'ambiguous';
        const isSecurity = isUnidentified || isAmbiguous;

        return (
          <div className="flex items-center gap-3">
            {isSecurity ? (
              evt.captured_image_url ? (
                <button
                  onClick={() => setSelectedSecurityEvent(evt)}
                  className="relative group shrink-0"
                  title="Click to view security capture"
                >
                  <img
                    src={evt.captured_image_url}
                    alt="Security Capture"
                    className={cn(
                      'w-9 h-9 rounded-full object-cover shrink-0 border-2 transition-transform group-hover:scale-105',
                      isUnidentified ? 'border-rose-500' : 'border-amber-500'
                    )}
                  />
                  <span className={cn(
                    'absolute -bottom-1 -right-1 p-0.5 rounded-full text-white text-[9px]',
                    isUnidentified ? 'bg-rose-600' : 'bg-amber-600'
                  )}>
                    {isUnidentified ? <ShieldAlert className="w-2.5 h-2.5" /> : <AlertCircle className="w-2.5 h-2.5" />}
                  </span>
                </button>
              ) : (
                <div className={cn(
                  'w-9 h-9 rounded-full flex items-center justify-center shrink-0 border',
                  isUnidentified
                    ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-900/50 text-rose-600 dark:text-rose-400'
                    : 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-900/50 text-amber-600 dark:text-amber-400'
                )}>
                  {isUnidentified ? <ShieldAlert className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
                </div>
              )
            ) : evt.student_photo ? (
              <img
                src={evt.student_photo}
                alt={evt.student_name}
                className="w-9 h-9 rounded-full object-cover shrink-0 border border-slate-200 dark:border-slate-700"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 border border-slate-200 dark:border-slate-700">
                <User className="w-4 h-4 text-slate-400 dark:text-slate-500" />
              </div>
            )}

            <div>
              <div className={cn(
                'font-semibold text-xs flex items-center gap-1.5',
                isUnidentified ? 'text-rose-900 dark:text-rose-200' :
                isAmbiguous ? 'text-amber-900 dark:text-amber-200' :
                'text-slate-900 dark:text-slate-100'
              )}>
                <span>{evt.student_name}</span>
                {isSecurity && (
                  <button
                    onClick={() => setSelectedSecurityEvent(evt)}
                    className="text-[10px] text-slate-400 hover:text-primary dark:hover:text-emerald-400 inline-flex items-center gap-0.5"
                    title="Review capture"
                  >
                    <Eye className="w-3 h-3" />
                  </button>
                )}
              </div>
              <div className={cn(
                'text-[11px] font-mono',
                isUnidentified ? 'text-rose-600/80 dark:text-rose-400/80' :
                isAmbiguous ? 'text-amber-700 dark:text-amber-400' :
                'text-slate-500 dark:text-slate-400'
              )}>
                {evt.student_lrn}
              </div>
            </div>
          </div>
        );
      },
    },
    {
      header: 'Section',
      cell: evt => (
        <span className="text-xs text-slate-700 dark:text-slate-300">
          {evt.status === 'unidentified' || evt.status === 'ambiguous' ? '—' : (evt.section_name || '—')}
        </span>
      ),
    },
    {
      header: 'Event Status',
      cell: evt => {
        if (evt.status === 'unidentified') {
          return (
            <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-900/60 inline-flex items-center gap-1">
              <ShieldAlert className="w-3 h-3 text-rose-600" />
              Unidentified Face
            </span>
          );
        }
        if (evt.status === 'ambiguous') {
          return (
            <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60 inline-flex items-center gap-1">
              <AlertCircle className="w-3 h-3 text-amber-600" />
              Ambiguous Match
            </span>
          );
        }
        return (
          <span className={cn(
            'px-2 py-0.5 rounded text-[11px] font-medium capitalize',
            evt.event_type === 'entry' ? 'bg-green-100 dark:bg-green-950/60 text-green-700 dark:text-green-300' :
            evt.event_type === 'exit'  ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300' :
            'bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
          )}>
            {evt.event_type}
          </span>
        );
      },
    },
    {
      header: 'Gate / Location',
      cell: evt => <span className="text-xs text-slate-600 dark:text-slate-400">{evt.room_name || evt.gate_id || '—'}</span>,
    },
    {
      header: 'Score / Margin',
      cell: evt => {
        const score = evt.top_similarity_score ?? evt.confidence_score;
        const isUnidentified = evt.status === 'unidentified';
        const isAmbiguous = evt.status === 'ambiguous';

        return (
          <div className="flex items-center gap-2">
            <div className="w-14 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
              <div
                className={cn(
                  'h-full rounded-full',
                  isUnidentified ? 'bg-rose-500' :
                  isAmbiguous ? 'bg-amber-500' :
                  score >= 0.90 ? 'bg-green-600' :
                  score >= 0.70 ? 'bg-amber-500' : 'bg-red-500'
                )}
                style={{ width: `${Math.min(100, Math.round(score * 100))}%` }}
              />
            </div>
            <span className={cn(
              'text-xs font-mono',
              isUnidentified ? 'text-rose-600 dark:text-rose-400' :
              isAmbiguous ? 'text-amber-600 dark:text-amber-400' :
              'text-slate-600 dark:text-slate-400'
            )}>
              {(score * 100).toFixed(1)}%
            </span>
          </div>
        );
      },
    },
    {
      header: 'Source',
      cell: evt => <SourceBadge source={evt.source} />,
    },
    {
      header: 'Date & Time',
      cell: evt => (
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
            {new Date(evt.captured_at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}
          </span>
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            {new Date(evt.captured_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="w-1 h-5 bg-primary rounded-sm" />
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-emerald-300">Student Attendance System</span>
          </div>
          <h2 className="text-xl sm:text-2xl font-semibold text-slate-900 dark:text-slate-100">Gate Attendance Log</h2>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            Real-time feed from turnstile cameras at SRNHS main entrance gates.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-green-50 dark:bg-green-950/40 text-green-700 dark:text-green-300 border border-green-200 dark:border-green-800/50 text-xs font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
            Live
          </div>
          {isAdmin && (
            <>
              <button
                onClick={loadEvents}
                className="p-2 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-sm"
                title="Refresh logs"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
              <button
                onClick={() => setManualModalOpen(true)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-primary text-white text-xs font-semibold hover:bg-primary-light transition-colors shadow-sm"
              >
                <Plus className="w-4 h-4" />
                Manual Entry
              </button>
            </>
          )}
        </div>
      </div>

      {/* Immediate Recognition Realtime Result Card */}
      {isAdmin && <RecognitionResultBanner />}

      {/* Summary chips */}
      {isAdmin && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-slate-200 dark:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          {[
            { label: 'Total Scans', value: events.length, dot: 'bg-green-500' },
            { label: 'Gate Entries', value: entries, dot: 'bg-emerald-500' },
            { label: 'Gate Exits', value: exits, dot: 'bg-amber-500' },
            { label: 'Security Alerts', value: securityAlerts, dot: 'bg-rose-500' },
          ].map(chip => (
            <div
              key={chip.label}
              className="px-3.5 py-3 flex items-center gap-2.5 bg-white dark:bg-slate-900"
            >
              <span className="text-base font-bold text-slate-900 dark:text-slate-100">{chip.value}</span>
              <span className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                <span className={cn('w-2 h-2 rounded-full', chip.dot)} />
                {chip.label}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Live Turnstile Camera Feed Viewfinder Card (Admin only) */}
      {isAdmin && <LiveCameraFeedCard />}

      {/* Table */}
      {isAdmin && (
        <DataTable
          data={events}
          columns={columns}
          keyExtractor={evt => evt.id}
          isLoading={isLoading}
          emptyTitle="No gate scans logged today"
          emptyDescription="Turnstile camera scans will stream in automatically as students pass through the gate."
          searchPlaceholder="Search by student name, LRN, or status…"
          searchFilter={(evt, q) =>
            (evt.student_name || '').toLowerCase().includes(q.toLowerCase()) ||
            (evt.student_lrn || '').includes(q) ||
            (evt.status || '').toLowerCase().includes(q.toLowerCase())
          }
        />
      )}

      {/* Unknown Faces Section */}
      <div className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-rose-500" />
            <h3 className="font-semibold text-slate-900 dark:text-slate-100">Unknown Faces</h3>
          </div>
          <button
            onClick={() => setUnknownTabActive(!unknownTabActive)}
            className="text-xs font-medium text-primary hover:text-primary-dark dark:hover:text-emerald-400"
          >
            {unknownTabActive ? 'Hide' : 'Show'} Unknown Faces
          </button>
        </div>
        {unknownTabActive && (
          <div className="p-4">
            <UnknownFacesList events={events} />
          </div>
        )}
      </div>

      <ManualEntryModal
        isOpen={manualModalOpen}
        onClose={() => setManualModalOpen(false)}
        onSuccess={loadEvents}
      />

      {/* Security Review Modal (Admin Only) */}
      <Modal
        isOpen={!!selectedSecurityEvent}
        onClose={() => setSelectedSecurityEvent(null)}
        title={selectedSecurityEvent?.status === 'ambiguous' ? 'Ambiguous Biometric Match Review' : 'Unidentified Face Security Review'}
        subtitle="Confidential audit review for campus security administrators"
        maxWidth="lg"
      >
        {selectedSecurityEvent && (
          <div className="space-y-5">
            {deleteError && (
              <div className="flex items-start gap-1.5 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200/60 dark:border-rose-800/40 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{deleteError}</span>
              </div>
            )}
            {/* Top overview card */}
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/60">
              {selectedSecurityEvent.captured_image_url ? (
                <img
                  src={selectedSecurityEvent.captured_image_url}
                  alt="Captured Face"
                  className="w-28 h-28 rounded-xl object-cover border-2 border-rose-500/70 shadow-sm shrink-0"
                />
              ) : (
                <div className="w-28 h-28 rounded-xl bg-slate-200 dark:bg-slate-700 flex flex-col items-center justify-center text-slate-500 dark:text-slate-400 shrink-0">
                  <ShieldAlert className="w-8 h-8 mb-1" />
                  <span className="text-[10px] font-mono">No Image</span>
                </div>
              )}

              <div className="space-y-2 text-center sm:text-left flex-1 min-w-0">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  <span className={cn(
                    'px-2.5 py-0.5 rounded-full text-xs font-bold inline-flex items-center gap-1',
                    selectedSecurityEvent.status === 'ambiguous'
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                      : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                  )}>
                    {selectedSecurityEvent.status === 'ambiguous' ? (
                      <>
                        <AlertCircle className="w-3.5 h-3.5" /> Ambiguous Detection
                      </>
                    ) : (
                      <>
                        <ShieldAlert className="w-3.5 h-3.5" /> Unregistered Face
                      </>
                    )}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                    ID: {selectedSecurityEvent.id.slice(0, 8)}...
                  </span>
                </div>

                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {selectedSecurityEvent.status === 'ambiguous'
                    ? 'Multiple potential student identities detected within tolerance'
                    : 'Individual does not match any enrolled student roster records'}
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs pt-1 text-slate-600 dark:text-slate-400">
                  <div>
                    <span className="font-medium text-slate-500">Location:</span> {selectedSecurityEvent.room_name || selectedSecurityEvent.gate_id || 'Main Turnstile'}
                  </div>
                  <div>
                    <span className="font-medium text-slate-500">Top Similarity:</span>{' '}
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                      {(((selectedSecurityEvent.top_similarity_score ?? selectedSecurityEvent.confidence_score)) * 100).toFixed(1)}%
                    </span>
                  </div>
                  <div className="col-span-2 flex items-center gap-1 text-[11px] text-slate-500">
                    <Clock className="w-3 h-3 shrink-0" />
                    <span>
                      {new Date(selectedSecurityEvent.captured_at).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Ambiguous candidates list */}
            {selectedSecurityEvent.status === 'ambiguous' && (
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Candidate Matches (Margin &lt; 8.0%)
                </h4>
                <div className="space-y-1.5">
                  {(selectedSecurityEvent.candidate_student_ids || []).map((cand, idx) => (
                    <div
                      key={cand.student_id || idx}
                      className="flex items-center justify-between p-2.5 rounded-lg bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200/60 dark:border-amber-900/40 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{cand.student_name}</div>
                        <div className="text-[11px] font-mono text-slate-500">LRN: {cand.lrn}</div>
                      </div>
                      <div className="text-right">
                        <div className="font-mono font-bold text-amber-700 dark:text-amber-400">
                          {(cand.similarity * 100).toFixed(1)}%
                        </div>
                        <span className="text-[10px] text-slate-400">Similarity</span>
                      </div>
                    </div>
                  ))}
                  {(!selectedSecurityEvent.candidate_student_ids || selectedSecurityEvent.candidate_student_ids.length === 0) && (
                    <p className="text-xs text-slate-500 italic">No candidate details attached to this record.</p>
                  )}
                </div>
              </div>
            )}

            {/* RA 10173 Compliance notice */}
            <div className="p-3 rounded-lg bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/40 text-xs text-emerald-800 dark:text-emerald-300 flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5 leading-relaxed">
                <span className="font-semibold">RA 10173 Data Privacy Act Compliance:</span>
                <p className="text-[11px] opacity-90">
                  Biometric captures of unidentified visitors are stored in an encrypted vault accessible exclusively by authorized administrators. Records are kept until deleted by an administrator.
                </p>
              </div>
            </div>

            {/* Footer action */}
            <div className="flex justify-end pt-2 gap-2">
              {selectedSecurityEvent && (
                <button
                  type="button"
                  onClick={() => handleDeleteSecurityEvent(selectedSecurityEvent.id)}
                  disabled={deletingEventId === selectedSecurityEvent.id}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-rose-100 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 hover:bg-rose-200 dark:hover:bg-rose-800/50 transition-colors"
                  title="Delete this record"
                >
                  {deletingEventId === selectedSecurityEvent.id ? 'Deleting…' : <Trash2 className="w-3.5 h-3.5" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedSecurityEvent(null)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
              >
                Close Review
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

interface UnknownFacesListProps {
  events: RecognitionEvent[];
}

function UnknownFacesList({ events }: UnknownFacesListProps): JSX.Element {
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  const [deletedIds, setDeletedIds] = useState<Set<string>>(new Set());
  const [addToStudentModalOpen, setAddToStudentModalOpen] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<RecognitionEvent | null>(null);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [students, setStudents] = useState<FaceRegistrationStudent[]>([]);
  const [selectedPhotoUrl, setSelectedPhotoUrl] = useState<string | null>(null);
  const [selectedStudentName, setSelectedStudentName] = useState('');
  const [selectedStudentLRN, setSelectedStudentLRN] = useState('');
  const [unknownCropUrl, setUnknownCropUrl] = useState<string | null>(null);
  const previousBlobUrlRef = useRef<string | null>(null);
  const [cropUrlByEventId, setCropUrlByEventId] = useState<Record<string, string>>({});

  const visibleEvents = useMemo(() => events.filter(e => {
    if ((e.status !== 'unidentified' && e.status !== 'ambiguous') || deletedIds.has(e.id)) {
      return false;
    }
    const entry = unknownFaceCapture.getEntryByEventId(e.id);
    return !dismissedIds.has(e.id) && entry?.status !== 'dismissed';
  }), [events, dismissedIds, deletedIds]);

  useEffect(() => {
    setStudents(getStoredStudents());
  }, []);

  useEffect(() => {
    // Sync dismissedIds from persisted entries (survives reload).
    const dismissed = new Set<string>();
    for (const entry of unknownFaceCapture.getEntries()) {
      if (entry.status === 'dismissed' && entry.eventId) {
        dismissed.add(entry.eventId);
      }
    }
    setDismissedIds(dismissed);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!selectedEvent) {
        setUnknownCropUrl(null);
        return;
      }
      const entry = unknownFaceCapture.getEntryByEventId(selectedEvent.id);
      if (!entry) {
        setUnknownCropUrl(null);
        return;
      }
      const url = await unknownFaceCapture.getCropUrl(entry);
      if (!cancelled) {
        // Revoke previous blob URL if we had one.
        if (previousBlobUrlRef.current) URL.revokeObjectURL(previousBlobUrlRef.current);
        previousBlobUrlRef.current = url && url.startsWith('blob:') ? url : null;
        setUnknownCropUrl(url);
      }
    })();
    return () => {
      cancelled = true;
      if (previousBlobUrlRef.current) URL.revokeObjectURL(previousBlobUrlRef.current);
      previousBlobUrlRef.current = null;
    };
  }, [selectedEvent]);

  // Load signed URLs for all visible unknown-face entries so the Gate Log row
  // thumbnails use signed URLs instead of bare public URLs (private bucket).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const nextUrls: Record<string, string> = {};
      for (const evt of visibleEvents) {
        if (cancelled) return;
        const entry = unknownFaceCapture.getEntryByEventId(evt.id);
        if (!entry) continue;
        const url = await unknownFaceCapture.getCropUrl(entry);
        if (url && !cancelled) nextUrls[evt.id] = url;
      }
      if (!cancelled) setCropUrlByEventId(nextUrls);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedEvent]);

  const handleAddToStudent = (evt: RecognitionEvent) => {
    setSelectedEvent(evt);
    setSelectedStudentId(null);
    setSelectedPhotoUrl(null);
    setSelectedStudentName('');
    setSelectedStudentLRN('');
    setError(null);
    setAddToStudentModalOpen(true);
  };

  const handleDismiss = (evtId: string) => {
    const entry = unknownFaceCapture.getEntryByEventId(evtId);
    const entryId = entry?.id ?? evtId;
    setDismissedIds(prev => {
      const next = new Set(prev);
      next.add(evtId);
      return next;
    });
    unknownFaceCapture.dismissEntry(entryId);
  };

  const handleDelete = (evtId: string) => {
    const entry = unknownFaceCapture.getEntryByEventId(evtId);
    const entryId = entry?.id ?? evtId;
    setDeletedIds(prev => {
      const next = new Set(prev);
      next.add(evtId);
      return next;
    });
    unknownFaceCapture.deleteEntry(entryId);
  };

  const handleConfirmAddToStudent = async () => {
    if (!selectedEvent || !selectedStudentId) return;
    setIsAdding(true);
    setError(null);
    try {
      const entry = unknownFaceCapture.getEntryByEventId(selectedEvent.id);
      if (!entry?.descriptor) {
        throw new Error('No descriptor available for this face capture.');
      }
      await ensureFaceNetModels();

      const studentIdx = students.findIndex(s => s.id === selectedStudentId);
      if (studentIdx === -1) {
        throw new Error('Student not found.');
      }
      const student = students[studentIdx];
      if (!student) {
        throw new Error('Student not found.');
      }
      const existingDescriptors = student.faceDescriptors || [];
      const newDescriptors = [...existingDescriptors, entry.descriptor];

      // Save locally
      const updatedStudents = [...students];
      updatedStudents[studentIdx] = {
        ...student,
        faceDescriptors: newDescriptors,
        faceDescriptorVersion: 1,
      };
      saveStoredStudents(updatedStudents);
      setStudents(updatedStudents);

      // Save to Supabase
      if (isSupabaseConfigured && supabase) {
        await supabase
          .from('students')
          .update({ face_descriptors: newDescriptors, face_descriptor_version: 1 })
          .eq('id', selectedStudentId);
      }

      setAddToStudentModalOpen(false);
      setSelectedEvent(null);
      setSelectedStudentId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add descriptor to student.');
    } finally {
      setIsAdding(false);
    }
  };

  // Load signed URLs for all visible unknown-face entries so the Gate Log row
  // thumbnails use signed URLs instead of bare public URLs (private bucket).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const nextUrls: Record<string, string> = {};
      for (const evt of visibleEvents) {
        if (cancelled) return;
        const existingUrl = cropUrlByEventId[evt.id];
        if (existingUrl) {
          nextUrls[evt.id] = existingUrl;
          continue;
        }
        const entry = unknownFaceCapture.getEntryByEventId(evt.id);
        if (!entry) continue;
        const url = await unknownFaceCapture.getCropUrl(entry);
        if (url && !cancelled) nextUrls[evt.id] = url;
      }
      const previousKeys = Object.keys(cropUrlByEventId);
      const nextKeys = Object.keys(nextUrls);
      const urlsUnchanged = previousKeys.length === nextKeys.length &&
        nextKeys.every(key => cropUrlByEventId[key] === nextUrls[key]);
      if (!cancelled && !urlsUnchanged) setCropUrlByEventId(nextUrls);
    })();
    return () => {
      cancelled = true;
    };
  }, [visibleEvents, cropUrlByEventId]);

  if (visibleEvents.length === 0) {
    return (
      <div className="p-4 text-center text-slate-500 dark:text-slate-400 text-sm">
        No unknown faces captured yet.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {visibleEvents.map(evt => {
        const entry = unknownFaceCapture.getEntryByEventId(evt.id);
        const dist = entry?.bestDistance;
        const isPossibleMatch = dist != null && dist > 0.43 && dist <= 0.55;
        const label = isPossibleMatch
          ? `Possible match: ${entry?.nearestStudentName ?? 'Unknown'}`
          : entry?.nearestStudentName
            ? `Nearest: ${entry?.nearestStudentName}`
            : 'Unidentified';
        return (
          <div key={evt.id} className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-lg">
            <div className="relative shrink-0">
              {cropUrlByEventId[evt.id] ? (
                <img
                  src={cropUrlByEventId[evt.id]}
                  alt="Unknown face"
                  className="w-10 h-10 rounded-lg object-cover border border-slate-300 dark:border-slate-600"
                />
              ) : (
                <div className="w-10 h-10 rounded-lg bg-slate-200 dark:bg-slate-700 flex items-center justify-center">
                  <ShieldAlert className="w-5 h-5 text-slate-400" />
                </div>
              )}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {evt.student_name}
                  </div>
                  <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                    {evt.student_lrn}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    {entry?.seenCount ?? 1}x
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {new Date(evt.captured_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {label} {dist != null ? `· ${(dist * 100).toFixed(1)}%` : ''}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => handleAddToStudent(evt)}
                disabled={isAdding}
                className="px-2 py-1 rounded text-xs font-medium text-primary bg-primary/10 hover:bg-primary/20 dark:hover:bg-emerald-500/20 transition-colors disabled:opacity-50"
                title="Add to existing student"
              >
                <UserPlus className="w-3 h-3" />
              </button>
              <button
                onClick={() => handleDismiss(evt.id)}
                className="px-2 py-1 rounded text-xs font-medium text-amber-600 bg-amber-50 dark:bg-amber-500/10 hover:bg-amber-100 dark:hover:bg-amber-500/30 transition-colors"
                title="Dismiss"
              >
                <X className="w-3 h-3" />
              </button>
              <button
                onClick={() => handleDelete(evt.id)}
                className="px-2 py-1 rounded text-xs font-medium text-rose-600 bg-rose-50 dark:bg-rose-500/10 hover:bg-rose-100 dark:hover:bg-rose-500/30 transition-colors"
                title="Delete"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </div>
        );
      })}

      {/* Add to existing student modal */}
      <Modal
        isOpen={addToStudentModalOpen}
        onClose={() => {
          setAddToStudentModalOpen(false);
          setSelectedEvent(null);
          setUnknownCropUrl(null);
          if (previousBlobUrlRef.current) {
            URL.revokeObjectURL(previousBlobUrlRef.current);
            previousBlobUrlRef.current = null;
          }
        }}
        title="Add Face to Existing Student"
        subtitle="Append this unknown face's descriptor to a registered student's biometric record."
        maxWidth="lg"
      >
        <div className="space-y-5">
          {/* Face comparison: unknown capture vs registered student photo */}
          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col items-center gap-2 p-3 bg-rose-50 dark:bg-rose-950/20 rounded-xl border border-rose-200 dark:border-rose-800/50">
              <div className="w-24 h-24 rounded-xl overflow-hidden border border-slate-300 dark:border-slate-600">
                {unknownCropUrl ? (
                  <img src={unknownCropUrl} alt="Unknown capture" className="w-full h-full object-cover" />
                ) : (
                  <div className="flex items-center justify-center">
                    <ShieldAlert className="w-8 h-8 text-slate-400" />
                  </div>
                )}
              </div>
              <div className="text-xs font-medium text-rose-700 dark:text-rose-400">Unknown face captured at gate</div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                {new Date(selectedEvent?.captured_at ?? '').toLocaleString([], {
                  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
                })}
              </div>
            </div>
            <div className="flex flex-col items-center gap-2 p-3 bg-emerald-50 dark:bg-emerald-950/20 rounded-xl border border-emerald-200 dark:border-emerald-800/50">
              {selectedStudentId ? (
                <>
                  <div className="w-24 h-24 rounded-xl overflow-hidden border border-slate-300 dark:border-slate-600">
                    {selectedPhotoUrl ? (
                      <img src={selectedPhotoUrl} alt="Registered student" className="w-full h-full object-cover" />
                    ) : (
                      <div className="flex items-center justify-center">
                        <User className="w-8 h-8 text-slate-400" />
                      </div>
                    )}
                  </div>
                  <div className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    {selectedStudentName}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    {selectedStudentLRN}
                  </div>
                </>
              ) : (
                <div className="flex flex-col items-center justify-center h-32">
                  <UserPlus className="w-8 h-8 text-slate-400" />
                  <div className="text-xs text-slate-400 mt-2">Select a student below</div>
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
              Select Student
            </label>
            <SearchableSelect
              options={students.map(s => ({
                value: s.id,
                label: s.name,
                description: `${s.studentNumber} · ${s.sectionName ?? 'No section'}`,
              }))}
              value={selectedStudentId}
              onChange={val => {
                setSelectedStudentId(val);
                const s = students.find(st => st.id === val);
                setSelectedPhotoUrl(s?.photoUrl ?? s?.registeredPhotos?.front ?? null);
                setSelectedStudentName(s?.name ?? '');
                setSelectedStudentLRN(s?.studentNumber ?? '');
              }}
              placeholder="Select a student…"
              searchPlaceholder="Search by name or LRN…"
              className="w-full"
            />
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setAddToStudentModalOpen(false)}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmAddToStudent}
              disabled={!selectedStudentId || isAdding}
              className="px-3 py-1.5 text-xs font-medium text-white bg-primary hover:bg-primary-dark dark:hover:bg-emerald-600 rounded-lg disabled:opacity-50"
            >
              {isAdding ? 'Adding…' : 'Add Descriptor'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
