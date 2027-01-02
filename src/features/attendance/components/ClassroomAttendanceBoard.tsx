import React, { useState, useEffect, useCallback } from 'react';
import { AttendanceStatus, RecognitionEvent } from '@/types/domain.types';
import { AttendanceBadge } from '@/components/ui/StatusBadge';
import { useRole } from '@/hooks/useRole';
import { Check, Clock, X, AlertCircle, BookOpen, Users, RefreshCw, QrCode } from 'lucide-react';
import { mockNotificationAdapter } from '@/features/notifications/services/MockNotificationAdapter';
import { supabaseRecognitionAdapter } from '../services/SupabaseRecognitionAdapter';
import { fetchSections, fetchSectionRoster } from '@/features/faceRegistration/api';
import { fetchActiveSchoolYear, fetchAllSectionSubjects } from '@/features/academics/api';
import { fetchTeachingAssignments, fetchSubjects as fetchCloudSubjects } from '@/features/faculty/api';
import { Section, Student } from '@/features/faceRegistration/types';
import { Subject, TeacherAssignment, SectionSubject } from '@/types/domain.types';
import { cn } from '@/lib/utils';
import { isSupabaseConfigured } from '@/lib/supabase';
import {
  ClassQrCheckin,
  fetchClassQrCheckins,
  fetchClassroomAttendanceRecords,
  saveClassroomAttendanceRecord,
} from '../api/classQrApi';
import { ClassQrModal } from './ClassQrModal';

interface StudentAttendanceRow {
  student_id: string;
  name: string;
  lrn: string;
  photo?: string;
  status: AttendanceStatus;
  lastScanTime?: string;
  lastScanEvent?: RecognitionEvent;
  markedBy?: string;
  guardianPhone: string;
}

const OVERRIDES_STORAGE_KEY = 'srnhs_attendance_teacher_overrides_v1';

function loadStoredOverrides(): Record<string, { status: AttendanceStatus; markedBy?: string }> {
  try {
    const raw = localStorage.getItem(OVERRIDES_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return {};
}

function saveStoredOverrides(overrides: Record<string, { status: AttendanceStatus; markedBy?: string }>) {
  try {
    localStorage.setItem(OVERRIDES_STORAGE_KEY, JSON.stringify(overrides));
  } catch (e) {}
}

const STATUS_ACTIONS: { status: AttendanceStatus; label: string; icon: React.ReactNode; active: string; inactive: string }[] = [
  { status: 'present', label: 'Present', icon: <Check className="w-3.5 h-3.5" />, active: 'bg-green-600 text-white shadow-sm', inactive: 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700' },
  { status: 'late',    label: 'Late',    icon: <Clock className="w-3.5 h-3.5" />, active: 'bg-amber-600 text-white shadow-sm',   inactive: 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700' },
  { status: 'absent',  label: 'Absent',  icon: <X className="w-3.5 h-3.5" />,     active: 'bg-red-600 text-white shadow-sm',    inactive: 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700' },
  { status: 'excused', label: 'Excused', icon: <AlertCircle className="w-3.5 h-3.5" />, active: 'bg-blue-600 text-white shadow-sm', inactive: 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700' },
];

export const ClassroomAttendanceBoard: React.FC = () => {
  const { user, isTeacher, isAdmin, canMarkAttendance } = useRole();
  const [sections, setSections] = useState<Section[]>([]);
  const [selectedSection, setSelectedSection] = useState('');
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [assignments, setAssignments] = useState<TeacherAssignment[]>([]);
  const [sectionSubjects, setSectionSubjects] = useState<SectionSubject[]>([]);
  const [activeSchoolYearId, setActiveSchoolYearId] = useState<string | null>(null);
  const [selectedSubject, setSelectedSubject] = useState('');
  const [roster, setRoster] = useState<Student[]>([]);
  const [scanEvents, setScanEvents] = useState<RecognitionEvent[]>([]);
  const [qrCheckins, setQrCheckins] = useState<ClassQrCheckin[]>([]);
  const [manualOverrides, setManualOverrides] = useState<Record<string, { status: AttendanceStatus; markedBy?: string }>>(
    isSupabaseConfigured ? {} : loadStoredOverrides()
  );
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isClassQrOpen, setIsClassQrOpen] = useState(false);

  // Filter sections by teacher ownership (adviser OR active teaching assignment)
  const authorizedSections = React.useMemo(() => {
    if (isAdmin) return sections;
    const assignedSectionIds = new Set(assignments.map(a => a.section_id));
    return sections.filter(sec => {
      const sTeacherId = sec.teacherId || (sec as any).adviser_id;
      if (sTeacherId && user?.id && sTeacherId === user.id) return true;
      if (assignedSectionIds.has(sec.id)) return true;
      return false;
    });
  }, [sections, assignments, isAdmin, user]);

  // Filter subjects for the selected section
  const availableSubjects = React.useMemo(() => {
    if (!selectedSection || selectedSection === 'all') return subjects;

    if (isTeacher && user?.id) {
      const assignedSubIds = new Set(
        assignments
          .filter(a => a.section_id === selectedSection && a.teacher_id === user.id)
          .map(a => a.subject_id)
      );
      if (assignedSubIds.size > 0) {
        return subjects.filter(sub => assignedSubIds.has(sub.id));
      }
      // If teacher is adviser of this section, show section_subjects
      const secObj = sections.find(s => s.id === selectedSection);
      const isAdviser = secObj && (secObj.teacherId === user.id || (secObj as any).adviser_id === user.id);
      if (isAdviser) {
        const secSubIds = new Set(
          sectionSubjects.filter(ss => ss.section_id === selectedSection).map(ss => ss.subject_id)
        );
        return subjects.filter(sub => secSubIds.has(sub.id));
      }
      return [];
    }

    const secSubIds = new Set(
      sectionSubjects.filter(ss => ss.section_id === selectedSection).map(ss => ss.subject_id)
    );
    return secSubIds.size > 0 ? subjects.filter(sub => secSubIds.has(sub.id)) : subjects;
  }, [subjects, assignments, sectionSubjects, sections, selectedSection, isTeacher, user]);

  const selectedSubjectId = availableSubjects.find(subject => subject.title === selectedSubject)?.id;

  // Load sections, subjects, teaching assignments, and active school year from Supabase
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    Promise.all([
      fetchSections(),
      fetchCloudSubjects(),
      fetchAllSectionSubjects().catch(() => [] as SectionSubject[]),
      fetchActiveSchoolYear().catch(() => null),
      user?.id && isTeacher ? fetchTeachingAssignments(user.id) : Promise.resolve([] as TeacherAssignment[]),
    ])
      .then(([secsData, subsData, secSubsData, activeSy, assignData]) => {
        if (cancelled) return;
        setSections(secsData);
        setSubjects(subsData);
        setSectionSubjects(secSubsData);
        setActiveSchoolYearId(activeSy?.id || null);
        setAssignments(assignData);

        if (!selectedSection) {
          if (isTeacher) {
            const assignedIds = new Set(assignData.map(a => a.section_id));
            const firstAuth = secsData.find(s => s.teacherId === user?.id || assignedIds.has(s.id));
            setSelectedSection(firstAuth ? firstAuth.id : '');
          } else {
            setSelectedSection('all');
          }
        }
      })
      .catch(err => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Could not load classroom attendance setup.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isTeacher, user?.id]);

  // Keep selectedSubject in sync with availableSubjects for the selected section
  useEffect(() => {
    if (availableSubjects.length > 0) {
      if (!selectedSubject || !availableSubjects.some(s => s.title === selectedSubject)) {
        setSelectedSubject(availableSubjects[0]!.title);
      }
    } else {
      setSelectedSubject('');
    }
  }, [availableSubjects, selectedSubject]);

  // Load roster when selected section changes
  useEffect(() => {
    if (!selectedSection) {
      setRoster([]);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    fetchSectionRoster(selectedSection)
      .then(students => {
        setRoster(students);
        setIsLoading(false);
      })
      .catch(err => {
        setLoadError(err instanceof Error ? err.message : 'Could not load section roster.');
        setIsLoading(false);
      });
  }, [selectedSection]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedSubjectId) {
      setQrCheckins([]);
      if (isSupabaseConfigured) setManualOverrides({});
      return;
    }

    Promise.all([
      fetchClassQrCheckins({
        sectionId: selectedSection,
        subjectId: selectedSubjectId,
      }),
      isSupabaseConfigured
        ? fetchClassroomAttendanceRecords({
            sectionId: selectedSection,
            subjectId: selectedSubjectId,
          })
        : Promise.resolve([]),
    ])
      .then(([records, attendanceRows]) => {
        if (cancelled) return;
        setQrCheckins(records);
        if (isSupabaseConfigured) {
          const mapped: Record<string, { status: AttendanceStatus; markedBy?: string }> = {};
          for (const row of attendanceRows) {
            mapped[row.student_id] = {
              status: row.status,
              markedBy: row.marked_by ? 'Teacher (Saved)' : undefined,
            };
          }
          setManualOverrides(mapped);
        }
      })
      .catch(err => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load classroom attendance data.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedSection, selectedSubjectId]);

  // Load recent scan events (gate turnstiles) for today
  const loadScans = useCallback(async () => {
    try {
      const events = await supabaseRecognitionAdapter.getEvents({ limit: 100 });
      setScanEvents(events);
    } catch (err) {
      console.warn('Failed to load scan events:', err);
    }
  }, []);

  useEffect(() => {
    loadScans();
    const unsub = supabaseRecognitionAdapter.subscribeToEvents(evt => {
      setScanEvents(prev => [evt, ...prev]);
    });
    return () => unsub();
  }, [loadScans]);

  const handleRefresh = async () => {
    setIsLoading(true);
    setLoadError(null);
    await loadScans();
    if (selectedSubjectId) {
      try {
        const [records, attendanceRows] = await Promise.all([
          fetchClassQrCheckins({
            sectionId: selectedSection,
            subjectId: selectedSubjectId,
          }),
          isSupabaseConfigured
            ? fetchClassroomAttendanceRecords({
                sectionId: selectedSection,
                subjectId: selectedSubjectId,
              })
            : Promise.resolve([]),
        ]);
        setQrCheckins(records);
        if (isSupabaseConfigured) {
          const mapped: Record<string, { status: AttendanceStatus; markedBy?: string }> = {};
          for (const row of attendanceRows) {
            mapped[row.student_id] = {
              status: row.status,
              markedBy: row.marked_by ? 'Teacher (Saved)' : undefined,
            };
          }
          setManualOverrides(mapped);
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to refresh classroom attendance.');
      }
    }
    if (selectedSection) {
      try {
        const students = await fetchSectionRoster(selectedSection);
        setRoster(students);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Could not load section roster.');
      }
    }
    setIsLoading(false);
  };

  // Build the attendance row for each student
  const rows: StudentAttendanceRow[] = React.useMemo(() => {
    const todayStr = new Date().toDateString();

    return roster.map(student => {
      const override = manualOverrides[student.id];

      const studentScans = scanEvents.filter(e => {
        const isMatch = e.student_id === student.id || e.student_name?.toLowerCase() === student.name.toLowerCase();
        const isToday = new Date(e.captured_at).toDateString() === todayStr;
        return isMatch && isToday;
      });

      const entryScan = studentScans.find(e => e.event_type === 'entry') || studentScans[0];
      const qrCheckin = qrCheckins.find(checkin => checkin.student_id === student.id);
      const attendanceTime = [
        entryScan?.captured_at,
        qrCheckin?.checked_in_at,
      ].filter((value): value is string => Boolean(value))
        .sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0];

      let computedStatus: AttendanceStatus = 'absent';
      let lastScanTime: string | undefined;

      if (attendanceTime) {
        const scanDate = new Date(attendanceTime);
        lastScanTime = scanDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const cutoff = new Date(scanDate);
        cutoff.setHours(8, 0, 0, 0);
        computedStatus = scanDate > cutoff ? 'late' : 'present';
      }

      const finalStatus = override ? override.status : computedStatus;

      return {
        student_id: student.id,
        name: student.name,
        lrn: student.studentNumber || (student as any).lrn || '',
        photo: student.photoUrl || (student as any).photo,
        status: finalStatus,
        lastScanTime,
        lastScanEvent: entryScan,
        markedBy: override?.markedBy,
        guardianPhone: student.guardianPhone || '',
      };
    });
  }, [roster, scanEvents, qrCheckins, selectedSubjectId, manualOverrides]);

  const summary = React.useMemo(() => {
    const counts = { present: 0, late: 0, absent: 0, excused: 0 };
    rows.forEach(r => { counts[r.status] = (counts[r.status] || 0) + 1; });
    return counts;
  }, [rows]);

  const handleStatusChange = async (studentId: string, newStatus: AttendanceStatus) => {
    if (!canMarkAttendance) return; // Only teachers may mark attendance
    setSaveError(null);

    if (isSupabaseConfigured) {
      try {
        await saveClassroomAttendanceRecord({
          studentId,
          sectionId: selectedSection,
          subjectId: selectedSubjectId || null,
          status: newStatus,
          markedBy: user?.id || null,
        });
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : 'Could not save attendance status.');
        return;
      }
    }

    const updated = {
      ...manualOverrides,
      [studentId]: {
        status: newStatus,
        markedBy: user?.full_name ? `${user.full_name} (Teacher)` : 'Teacher',
      },
    };
    setManualOverrides(updated);
    if (!isSupabaseConfigured) {
      saveStoredOverrides(updated);
    }

    if (newStatus === 'absent') {
      const student = rows.find(s => s.student_id === studentId);
      if (student) {
        await mockNotificationAdapter.sendAlert({
          student_id: student.student_id,
          student_name: student.name,
          guardian_phone: student.guardianPhone,
          message: `[SRNHS Alert] ${student.name} was marked Unexcused Absent for ${selectedSubject} on ${new Date().toLocaleDateString()}.`,
          event_type: 'unexcused_absence',
        });
      }
    }
  };

  const selectedSectionObj = sections.find(s => s.id === selectedSection);

  return (
    <div className="space-y-5 max-w-7xl mx-auto">
      <div className="bg-white dark:bg-[#0A2016] rounded-lg p-4 sm:p-5 border border-slate-200 dark:border-emerald-800/40 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap mb-1.5">
              <span className="w-1 h-5 bg-primary rounded-sm" />
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-emerald-300">
                Student Attendance System
              </span>
            </div>

            <h2 className="text-xl sm:text-2xl font-semibold text-slate-900 dark:text-emerald-50 leading-tight">
              Classroom Attendance
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-emerald-300/80 mt-1 max-w-2xl">
              Review today&apos;s attendance and update student status for the selected class.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div className="flex items-center gap-2 bg-slate-50 dark:bg-[#06180F] rounded-md border border-slate-200 dark:border-emerald-800/40 px-3 py-2">
              <Users className="w-4 h-4 text-primary dark:text-emerald-400 shrink-0" />
              {authorizedSections.length > 0 ? (
                <select
                  value={selectedSection}
                  onChange={e => setSelectedSection(e.target.value)}
                  className="bg-transparent text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none cursor-pointer"
                >
                  {isAdmin && (
                    <option value="all" className="dark:bg-slate-900">
                      All Sections (All Students)
                    </option>
                  )}
                  {authorizedSections.map(sec => (
                    <option key={sec.id} value={sec.id} className="dark:bg-slate-900">
                      {sec.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <Users className="w-3.5 h-3.5" />
                  {isTeacher ? 'No assigned sections' : 'All Enrolled Students'}
                </span>
              )}
            </div>

            {/* Teacher empty-state: no sections assigned yet */}
            {isTeacher && authorizedSections.length === 0 && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
                No sections assigned yet. Please contact the administrator.
              </div>
            )}

            <div className="flex items-center gap-2 bg-slate-50 dark:bg-[#06180F] rounded-md border border-slate-200 dark:border-emerald-800/40 px-3 py-2">
              <BookOpen className="w-4 h-4 text-primary dark:text-emerald-400 shrink-0" />
              {availableSubjects.length > 0 ? (
                <select
                  value={selectedSubject}
                  onChange={e => setSelectedSubject(e.target.value)}
                  className="bg-transparent text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none cursor-pointer"
                >
                  {availableSubjects.map(sub => (
                    <option key={sub.id} value={sub.title} className="dark:bg-slate-900">
                      {sub.title}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs text-slate-400 dark:text-slate-500">
                  No subjects assigned
                </span>
              )}
            </div>

            <button
              onClick={handleRefresh}
              className="p-2.5 rounded-md bg-white dark:bg-[#0A2016] border border-slate-200 dark:border-emerald-800/40 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-sm cursor-pointer shrink-0"
              title="Refresh attendance from camera scans"
            >
              <RefreshCw className={cn('w-4 h-4', isLoading && 'animate-spin')} />
            </button>

            {isTeacher && selectedSection && selectedSubject && (
              <button
                type="button"
                onClick={() => setIsClassQrOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer shrink-0"
                title="Start Rotating QR Attendance"
              >
                <QrCode className="w-4 h-4" />
                <span>Class QR</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {(loadError || saveError) && (
        <div className="p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-medium text-rose-700 dark:text-rose-300">
          {saveError || loadError}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 dark:bg-emerald-800/40 border border-slate-200 dark:border-emerald-800/40 rounded-lg overflow-hidden">
        {[
          {
            label: 'Present',
            count: summary.present,
            subtext: 'Turnstile verified on time',
            accent: 'emerald',
            icon: <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />,
          },
          {
            label: 'Late',
            count: summary.late,
            subtext: 'Time-in after 8:00 AM',
            accent: 'amber',
            icon: <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />,
          },
          {
            label: 'Absent',
            count: summary.absent,
            subtext: 'No entry scan detected',
            accent: 'rose',
            icon: <X className="w-4 h-4 text-rose-600 dark:text-rose-400" />,
          },
          {
            label: 'Excused',
            count: summary.excused,
            subtext: 'Authorized school leave',
            accent: 'blue',
            icon: <AlertCircle className="w-4 h-4 text-blue-600 dark:text-blue-400" />,
          },
        ].map(s => (
          <div
            key={s.label}
            className={cn(
              'p-3.5 bg-white dark:bg-[#0A2016] flex items-center justify-between gap-3',
              s.accent === 'emerald' && 'border-l-4 border-l-emerald-500',
              s.accent === 'amber' && 'border-l-4 border-l-amber-500',
              s.accent === 'rose' && 'border-l-4 border-l-rose-500',
              s.accent === 'blue' && 'border-l-4 border-l-blue-500'
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-emerald-300/80">
                {s.label}
              </div>
              <div className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-emerald-50 tracking-tight mt-0.5">
                {s.count}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-emerald-300/70 mt-1 truncate">
                {s.subtext}
              </div>
            </div>

            <div className={cn(
              'w-8 h-8 rounded-md flex items-center justify-center shrink-0',
              s.accent === 'emerald' && 'bg-emerald-50 dark:bg-emerald-950/40',
              s.accent === 'amber' && 'bg-amber-50 dark:bg-amber-950/40',
              s.accent === 'rose' && 'bg-rose-50 dark:bg-rose-950/40',
              s.accent === 'blue' && 'bg-blue-50 dark:bg-blue-950/40'
            )}>
              {s.icon}
            </div>
          </div>
        ))}
      </div>

      {/* Attendance Roster Table */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {selectedSection === 'all'
                ? 'All Sections'
                : selectedSectionObj
                ? selectedSectionObj.name
                : 'Classroom Roster'}
              {selectedSubject ? `, ${selectedSubject}` : ''}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {new Date().toLocaleDateString('en-PH', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })} · {rows.length} Enrolled Students
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <RefreshCw className="w-3.5 h-3.5 text-green-600" />
            <span>Turnstile auto-sync active</span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left min-w-[680px]">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
              <tr>
                {['Student Name', 'LRN', 'Face Recognition Assist', 'Current Status', canMarkAttendance ? 'Mark Attendance' : 'Status'].map(h => (
                  <th key={h} className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-400 dark:text-slate-500 text-xs">
                    No students enrolled in this section yet.
                  </td>
                </tr>
              ) : (
                rows.map(student => {
                  const isAbsent = student.status === 'absent';
                  return (
                    <tr
                      key={student.student_id}
                      className={cn(
                        'hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors',
                        isAbsent && 'bg-red-50/30 dark:bg-red-950/10 border-l-4 border-l-red-500'
                      )}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          {student.photo ? (
                            <img src={student.photo} alt={student.name} className="w-8 h-8 rounded-full object-cover shrink-0 border border-slate-200 dark:border-slate-700" />
                          ) : (
                            <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-700 flex items-center justify-center font-bold text-xs text-slate-700 dark:text-slate-300 shrink-0">
                              {student.name.slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <span className="font-medium text-xs text-slate-900 dark:text-slate-100">{student.name}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">{student.lrn}</td>
                      <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                        {student.lastScanTime ? (
                          <span className="flex items-center gap-1.5 text-green-700 dark:text-green-400 font-medium">
                            <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
                            {student.lastScanTime} â€” {student.lastScanEvent?.room_name || 'Camera Turnstile'}
                          </span>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">No scan detected</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-0.5">
                          <AttendanceBadge status={student.status} />
                          {student.markedBy && (
                            <span className="text-[10px] text-slate-400 dark:text-slate-500">
                              Manual: {student.markedBy}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {canMarkAttendance ? (
                          <div className="inline-flex items-center bg-slate-100 dark:bg-slate-800 rounded-lg p-0.5 gap-0.5 border border-slate-200 dark:border-slate-700">
                            {STATUS_ACTIONS.map(action => (
                              <button
                                key={action.status}
                                onClick={() => handleStatusChange(student.student_id, action.status)}
                                title={action.label}
                                className={cn(
                                  'flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer',
                                  student.status === action.status ? action.active : action.inactive
                                )}
                              >
                                {action.icon}
                                <span className="hidden sm:inline">{action.label}</span>
                              </button>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 italic">View only</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {isClassQrOpen && selectedSection && selectedSubject && (
        <ClassQrModal
          isOpen={isClassQrOpen}
          onClose={() => setIsClassQrOpen(false)}
          teacherId={user?.id || 'teacher-current'}
          sectionId={selectedSection}
          sectionName={sections.find(s => s.id === selectedSection)?.name || 'Class Section'}
          subjectId={selectedSubjectId || selectedSubject}
          subjectTitle={selectedSubject}
          schoolYearId={activeSchoolYearId}
          onStudentCheckedIn={() => {
            handleRefresh();
          }}
        />
      )}
    </div>
  );
};
