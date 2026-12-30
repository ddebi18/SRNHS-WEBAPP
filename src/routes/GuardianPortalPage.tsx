import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '@/context/AuthContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { fetchGuardianLinkedStudents } from '@/features/students/api';
import { Student, Guardian, Announcement } from '@/types/domain.types';
import { LoadingSpinner } from '@/components/ui/StateViews';
import { NavigationLayout, NavigationLayoutCustomItem } from '@/components/ui/NavigationLayout';
import {
  Users,
  Calendar,
  GraduationCap,
  Bell,
  ChevronRight,
  FileText,
  Download,
  Check,
  Clock,
  X,
  DoorOpen,
} from 'lucide-react';
import { cn } from '@/lib/utils';

type ActiveTab = 'attendance' | 'grades' | 'announcements';
type DateFilter = 'all' | 'today' | 'week' | 'month';

interface GateEvent {
  id: string;
  event_type: 'entry' | 'exit';
  timestamp: string;
  source: string;
}

interface ClassAttendanceRecord {
  id: string;
  date: string;
  status: 'present' | 'late' | 'absent' | 'excused';
  subject_title: string;
  remarks?: string;
}

interface EventAttendanceRecord {
  id: string;
  event_title: string;
  event_date: string;
  venue?: string;
  checked_in_at: string;
  method: string;
}

interface GradeSubjectRow {
  subject_id: string;
  subject_title: string;
  subject_code?: string;
  q1?: number | null;
  q2?: number | null;
  q3?: number | null;
  q4?: number | null;
  final_rating?: number | null;
  remark?: 'Passed' | 'Failed' | 'Incomplete';
}

export const GuardianPortalPage: React.FC = () => {
  const { user, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<ActiveTab>('attendance');
  const [childrenList, setChildrenList] = useState<Array<{ student: Student; guardian: Guardian }>>([]);
  const [selectedChildIndex, setSelectedChildIndex] = useState(0);
  const [loading, setLoading] = useState(true);

  // Attendance state
  const [gateEvents, setGateEvents] = useState<GateEvent[]>([]);
  const [classRecords, setClassRecords] = useState<ClassAttendanceRecord[]>([]);
  const [eventRecords, setEventRecords] = useState<EventAttendanceRecord[]>([]);
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');

  // Grades state
  const [gradesRows, setGradesRows] = useState<GradeSubjectRow[]>([]);
  const [gradesLoading, setGradesLoading] = useState(false);

  // Announcements state
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [selectedAnnouncement, setSelectedAnnouncement] = useState<Announcement | null>(null);

  // 1. Fetch linked students
  useEffect(() => {
    async function init() {
      try {
        setLoading(true);
        const list = await fetchGuardianLinkedStudents();
        setChildrenList(list);
      } catch (e) {
        console.warn('Failed to load linked students:', e);
      } finally {
        setLoading(false);
      }
    }
    init();
  }, [user]);

  const activeChild = childrenList[selectedChildIndex]?.student;
  const activeGuardian = childrenList[selectedChildIndex]?.guardian;

  // 2. Fetch Attendance for active child
  useEffect(() => {
    const studentId = activeChild?.id;
    if (!studentId) return;

    async function loadAttendance() {
      if (!supabase || !isSupabaseConfigured) {
        // Fallback sample data for preview
        setGateEvents([
          { id: '1', event_type: 'entry', timestamp: new Date().toISOString(), source: 'Gate Camera 1' },
        ]);
        setClassRecords([
          { id: '1', date: new Date().toISOString().split('T')[0]!, status: 'present', subject_title: 'Mathematics' },
        ]);
        setEventRecords([]);
        return;
      }

      try {
        // Gate attendance
        const { data: gateData } = await supabase
          .from('recognition_events')
          .select('id, event_type, captured_at, source')
          .eq('student_id', studentId)
          .order('captured_at', { ascending: false })
          .limit(50);

        if (gateData) {
          setGateEvents(
            gateData.map((g: any) => ({
              id: g.id,
              event_type: g.event_type,
              timestamp: g.captured_at,
              source: g.source,
            }))
          );
        }

        // Classroom attendance
        const { data: classData } = await supabase
          .from('classroom_attendance')
          .select('id, date, status, subjects(title, name)')
          .eq('student_id', studentId)
          .order('date', { ascending: false })
          .limit(50);

        if (classData) {
          setClassRecords(
            classData.map((r: any) => ({
              id: r.id,
              date: r.date,
              status: r.status,
              subject_title: r.subjects?.title || r.subjects?.name || 'Subject',
            }))
          );
        }

        // Event attendance
        const { data: eventData } = await supabase
          .from('event_attendance')
          .select('id, checked_in_at, method, events(title, event_date, venue)')
          .eq('student_id', studentId)
          .order('checked_in_at', { ascending: false })
          .limit(50);

        if (eventData) {
          setEventRecords(
            eventData.map((e: any) => ({
              id: e.id,
              event_title: e.events?.title || 'School Event',
              event_date: e.events?.event_date || '',
              venue: e.events?.venue,
              checked_in_at: e.checked_in_at,
              method: e.method,
            }))
          );
        }
      } catch (err) {
        console.warn('Attendance load error:', err);
      }
    }

    loadAttendance();
  }, [activeChild]);

  // 3. Fetch Published Grades
  useEffect(() => {
    const studentId = activeChild?.id;
    if (!studentId) return;

    async function loadGrades() {
      if (!supabase || !isSupabaseConfigured) {
        setGradesRows([
          {
            subject_id: 'sub-1',
            subject_title: 'General Mathematics',
            subject_code: 'GEN-MATH',
            q1: 88,
            q2: 90,
            q3: 89,
            q4: 92,
            final_rating: 90,
            remark: 'Passed',
          },
          {
            subject_id: 'sub-2',
            subject_title: 'Science & Technology',
            subject_code: 'SCI-TECH',
            q1: 85,
            q2: 87,
            q3: 86,
            q4: 89,
            final_rating: 87,
            remark: 'Passed',
          },
        ]);
        return;
      }

      try {
        setGradesLoading(true);
        // Only published grades are accessible to guardians by RLS
        const { data, error } = await supabase
          .from('grades')
          .select('id, quarter, grade, is_published, subjects(id, title, name, code)')
          .eq('student_id', studentId)
          .eq('is_published', true);

        if (error || !data) {
          setGradesRows([]);
          return;
        }

        // Aggregate by subject
        const map = new Map<string, GradeSubjectRow>();
        for (const item of data) {
          const sub = (item as any).subjects;
          const subId = sub?.id || 'unknown';
          const title = sub?.title || sub?.name || 'Subject';
          const code = sub?.code || '';

          if (!map.has(subId)) {
            map.set(subId, {
              subject_id: subId,
              subject_title: title,
              subject_code: code,
              q1: null,
              q2: null,
              q3: null,
              q4: null,
              final_rating: null,
            });
          }

          const existing = map.get(subId)!;
          if (item.quarter === 1) existing.q1 = item.grade;
          if (item.quarter === 2) existing.q2 = item.grade;
          if (item.quarter === 3) existing.q3 = item.grade;
          if (item.quarter === 4) existing.q4 = item.grade;
        }

        // Calculate finals
        const rows: GradeSubjectRow[] = Array.from(map.values()).map(r => {
          const quarters = [r.q1, r.q2, r.q3, r.q4].filter((q): q is number => typeof q === 'number');
          if (quarters.length === 4) {
            const avg = Math.round(quarters.reduce((a, b) => a + b, 0) / 4);
            return {
              ...r,
              final_rating: avg,
              remark: avg >= 75 ? 'Passed' : 'Failed',
            };
          }
          return { ...r, final_rating: null, remark: 'Incomplete' };
        });

        setGradesRows(rows);
      } catch (e) {
        console.warn('Grades load error:', e);
      } finally {
        setGradesLoading(false);
      }
    }

    loadGrades();
  }, [activeChild]);

  // 4. Fetch Announcements targeted to Guardian
  useEffect(() => {
    async function loadAnnouncements() {
      if (!supabase || !isSupabaseConfigured) {
        setAnnouncements([
          {
            id: 'ann-1',
            title: 'Second Quarter Parents-Teachers Conference (PTC)',
            body: 'Dear Parents and Guardians, the Q2 PTC will be held this coming Friday at 1:00 PM in the School Gymnasium. Please be on time.',
            audience_type: 'school',
            send_sms: true,
            created_at: new Date().toISOString(),
            is_read: false,
          },
        ]);
        return;
      }

      try {
        const { data, error } = await supabase
          .from('announcements')
          .select(`
            id,
            title,
            body,
            audience_type,
            audience_id,
            send_sms,
            created_at,
            announcement_attachments(id, file_name, storage_path, mime, size),
            announcement_recipients(read_at, guardian_id)
          `)
          .order('created_at', { ascending: false });

        if (!error && data) {
          const mapped: Announcement[] = await Promise.all(
            data.map(async (row: any) => {
              const recipient = row.announcement_recipients?.find(
                (r: any) => r.guardian_id === activeGuardian?.id
              );
              const attachments = await Promise.all(
                (row.announcement_attachments || []).map(async (att: any) => {
                  let signedPath = att.storage_path;
                  if (signedPath && typeof signedPath === 'string' && !signedPath.startsWith('mock://') && !signedPath.startsWith('blob:')) {
                    const marker = '/storage/v1/object/public/announcement-attachments/';
                    const idx = signedPath.indexOf(marker);
                    const relPath = idx >= 0 ? signedPath.slice(idx + marker.length) : signedPath;
                    if (!relPath.startsWith('http') && supabase) {
                      const { data: signedData } = await supabase.storage
                        .from('announcement-attachments')
                        .createSignedUrl(relPath, 3600);
                      if (signedData?.signedUrl) signedPath = signedData.signedUrl;
                    }
                  }
                  return { ...att, storage_path: signedPath };
                })
              );
              return {
                id: row.id,
                title: row.title,
                body: row.body,
                audience_type: row.audience_type,
                audience_id: row.audience_id,
                send_sms: row.send_sms,
                created_at: row.created_at,
                attachments,
                is_read: Boolean(recipient?.read_at),
              };
            })
          );
          setAnnouncements(mapped);
        }
      } catch (err) {
        console.warn('Announcements fetch error:', err);
      }
    }

    loadAnnouncements();
  }, [activeGuardian]);

  // Mark announcement as read
  const handleOpenAnnouncement = async (ann: Announcement) => {
    setSelectedAnnouncement(ann);
    if (!ann.is_read && activeGuardian && supabase && isSupabaseConfigured) {
      try {
        await supabase
          .from('announcement_recipients')
          .update({ read_at: new Date().toISOString() })
          .eq('announcement_id', ann.id)
          .eq('guardian_id', activeGuardian.id);

        setAnnouncements(prev =>
          prev.map(a => (a.id === ann.id ? { ...a, is_read: true } : a))
        );
      } catch {}
    }
  };

  // Filter attendance by date
  const filteredClassRecords = useMemo(() => {
    if (dateFilter === 'all') return classRecords;
    const now = new Date();
    return classRecords.filter(r => {
      const d = new Date(r.date);
      if (dateFilter === 'today') {
        return d.toDateString() === now.toDateString();
      }
      if (dateFilter === 'week') {
        const diffDays = (now.getTime() - d.getTime()) / (1000 * 3600 * 24);
        return diffDays <= 7;
      }
      if (dateFilter === 'month') {
        return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
      }
      return true;
    });
  }, [classRecords, dateFilter]);

  // Calculate stats
  const stats = useMemo(() => {
    const present = classRecords.filter(r => r.status === 'present').length;
    const late = classRecords.filter(r => r.status === 'late').length;
    const absent = classRecords.filter(r => r.status === 'absent').length;
    const excused = classRecords.filter(r => r.status === 'excused').length;
    const gateCount = gateEvents.length;

    const completedFinals = gradesRows
      .map(r => r.final_rating)
      .filter((n): n is number => typeof n === 'number');

    const genAvg = completedFinals.length > 0
      ? Math.round(completedFinals.reduce((a, b) => a + b, 0) / completedFinals.length)
      : null;

    return { present, late, absent, excused, gateCount, genAvg };
  }, [classRecords, gateEvents, gradesRows]);

  const unreadAnnouncementsCount = announcements.filter(a => !a.is_read).length;

  const guardianNavItems: NavigationLayoutCustomItem[] = useMemo(
    () => [
      { id: 'attendance', label: 'Attendance History', icon: Calendar },
      { id: 'grades', label: 'Academic Grades', icon: GraduationCap },
      {
        id: 'announcements',
        label: 'Memos & Announcements',
        icon: Bell,
        badge: unreadAnnouncementsCount,
      },
    ],
    [unreadAnnouncementsCount]
  );

  const tabMeta: Record<ActiveTab, { title: string; description: string }> = {
    attendance: {
      title: 'Attendance History',
      description: 'Review classroom attendance, campus gate scans, and school event participation.',
    },
    grades: {
      title: 'Academic Grades',
      description: 'Review official DepEd quarterly grades published by faculty.',
    },
    announcements: {
      title: 'Memos & Announcements',
      description: 'Read official school memos, notices, and attachments for your child.',
    },
  };

  const sectionLabel =
    activeChild?.section_name && activeChild.section_name !== 'Unknown Section'
      ? activeChild.section_name
      : '';

  if (loading) {
    return (
      <NavigationLayout
        customNavItems={guardianNavItems}
        activeCustomId={activeTab}
        onSelectCustom={id => setActiveTab(id as ActiveTab)}
        pageTitleOverride={tabMeta[activeTab].title}
        portalSubtitle="Guardian Portal"
        hideStaffFooterLinks
      >
        <LoadingSpinner label="Loading your parent portal..." />
      </NavigationLayout>
    );
  }

  if (childrenList.length === 0) {
    return (
      <NavigationLayout
        customNavItems={guardianNavItems}
        activeCustomId={activeTab}
        onSelectCustom={id => setActiveTab(id as ActiveTab)}
        pageTitleOverride="Guardian Portal"
        portalSubtitle="Guardian Portal"
        hideStaffFooterLinks
      >
        <div className="max-w-md mx-auto my-8 bg-white dark:bg-[#0A2016] border border-slate-200 dark:border-emerald-800/40 rounded-xl p-8 text-center space-y-4 shadow-sm">
          <div className="w-14 h-14 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
            <Users className="w-7 h-7" />
          </div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-emerald-50">No Linked Students Found</h2>
          <p className="text-xs text-slate-500 dark:text-emerald-300/80">
            Your account is verified, but has not yet been linked to a student record. Please contact your section adviser to complete verification.
          </p>
          <button
            onClick={() => logout()}
            className="px-4 py-2 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer"
          >
            Sign Out
          </button>
        </div>
      </NavigationLayout>
    );
  }

  return (
    <NavigationLayout
      customNavItems={guardianNavItems}
      activeCustomId={activeTab}
      onSelectCustom={id => setActiveTab(id as ActiveTab)}
      pageTitleOverride={tabMeta[activeTab].title}
      portalSubtitle="Guardian Portal"
      hideStaffFooterLinks
    >
      <div className="space-y-5 max-w-7xl mx-auto">
        {/* Header Card (styled like Classroom Attendance) */}
        <div className="bg-white dark:bg-[#0A2016] rounded-lg p-4 sm:p-5 border border-slate-200 dark:border-emerald-800/40 shadow-sm">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap mb-1.5">
                <span className="w-1 h-5 bg-primary rounded-sm" />
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-emerald-300">
                  Guardian Portal
                </span>
                {activeChild && (
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-primary dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/50">
                    Grade {activeChild.grade_level}{sectionLabel ? ` — ${sectionLabel}` : ''}
                  </span>
                )}
              </div>

              <h2 className="text-xl sm:text-2xl font-semibold text-slate-900 dark:text-emerald-50 leading-tight">
                {tabMeta[activeTab].title}
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-emerald-300/80 mt-1 max-w-2xl">
                {tabMeta[activeTab].description}
              </p>

              {activeChild && (
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-emerald-200/90">
                  <span className="font-semibold text-slate-900 dark:text-emerald-50">
                    {activeChild.first_name} {activeChild.middle_name ? `${activeChild.middle_name[0]}. ` : ''}{activeChild.last_name}{activeChild.suffix ? ` ${activeChild.suffix}` : ''}
                  </span>
                  <span className="font-mono text-slate-500 dark:text-emerald-300/80">
                    LRN: {activeChild.lrn}
                  </span>
                  {activeGuardian && (
                    <span className="text-slate-500 dark:text-emerald-300/80">
                      Relationship: {activeGuardian.relationship}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {childrenList.length > 1 && (
                <div className="flex items-center gap-2 bg-slate-50 dark:bg-[#06180F] rounded-md border border-slate-200 dark:border-emerald-800/40 px-3 py-2">
                  <Users className="w-4 h-4 text-primary dark:text-emerald-400 shrink-0" />
                  <select
                    value={selectedChildIndex}
                    onChange={e => setSelectedChildIndex(Number(e.target.value))}
                    aria-label="Select Child"
                    className="bg-transparent text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none cursor-pointer"
                  >
                    {childrenList.map((c, idx) => (
                      <option key={c.student.id} value={idx} className="dark:bg-slate-900">
                        {c.student.first_name} {c.student.last_name}
                        {c.student.section_name ? ` (${c.student.section_name})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {stats.genAvg !== null && (
                <div className="bg-slate-50 dark:bg-[#06180F] border border-slate-200 dark:border-emerald-800/40 px-3.5 py-2 rounded-md text-center">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-emerald-300/80 block">
                    General Average
                  </span>
                  <span className={cn('text-lg font-black', stats.genAvg >= 75 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                    {stats.genAvg}%
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ── TAB 1: ATTENDANCE HISTORY ── */}
        {activeTab === 'attendance' && (
          <div className="space-y-5">
            {/* Stat Cards (styled like Classroom Attendance) */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 dark:bg-emerald-800/40 border border-slate-200 dark:border-emerald-800/40 rounded-lg overflow-hidden">
              {[
                {
                  label: 'Classes Present',
                  count: stats.present,
                  subtext: 'Recorded subject attendance',
                  accent: 'emerald',
                  icon: <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />,
                },
                {
                  label: 'Tardiness / Late',
                  count: stats.late,
                  subtext: 'Late class arrivals',
                  accent: 'amber',
                  icon: <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />,
                },
                {
                  label: 'Unexcused Absences',
                  count: stats.absent,
                  subtext: 'Missed class sessions',
                  accent: 'rose',
                  icon: <X className="w-4 h-4 text-rose-600 dark:text-rose-400" />,
                },
                {
                  label: 'Campus Gate Events',
                  count: stats.gateCount,
                  subtext: 'Gate entry & exit scans',
                  accent: 'blue',
                  icon: <DoorOpen className="w-4 h-4 text-blue-600 dark:text-blue-400" />,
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
                  <div
                    className={cn(
                      'w-8 h-8 rounded-md flex items-center justify-center shrink-0',
                      s.accent === 'emerald' && 'bg-emerald-50 dark:bg-emerald-950/40',
                      s.accent === 'amber' && 'bg-amber-50 dark:bg-amber-950/40',
                      s.accent === 'rose' && 'bg-rose-50 dark:bg-rose-950/40',
                      s.accent === 'blue' && 'bg-blue-50 dark:bg-blue-950/40'
                    )}
                  >
                    {s.icon}
                  </div>
                </div>
              ))}
            </div>

            {/* Classroom Subject Attendance Table Card */}
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Classroom Subject Attendance
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {filteredClassRecords.length} record{filteredClassRecords.length === 1 ? '' : 's'} shown
                  </p>
                </div>

                <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs self-start sm:self-auto">
                  {(['all', 'today', 'week', 'month'] as DateFilter[]).map(df => (
                    <button
                      key={df}
                      onClick={() => setDateFilter(df)}
                      className={cn(
                        'px-3 py-1 rounded-md font-semibold transition-colors capitalize cursor-pointer',
                        dateFilter === df
                          ? 'bg-primary text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      )}
                    >
                      {df === 'all' ? 'All Time' : df}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left min-w-[540px]">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400">Subject</th>
                      <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400">Date</th>
                      <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400">Remarks</th>
                      <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
                    {filteredClassRecords.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-10 text-center text-slate-400 dark:text-slate-500 text-xs">
                          No attendance records logged for the selected timeframe.
                        </td>
                      </tr>
                    ) : (
                      filteredClassRecords.map(r => (
                        <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                          <td className="px-4 py-3 text-xs font-medium text-slate-900 dark:text-slate-100">
                            {r.subject_title}
                          </td>
                          <td className="px-4 py-3 text-xs font-mono text-slate-500 dark:text-slate-400">
                            {r.date}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                            {r.remarks || '—'}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <span
                              className={cn(
                                'inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wide border',
                                r.status === 'present' && 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
                                r.status === 'late' && 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
                                r.status === 'absent' && 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
                                r.status === 'excused' && 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800'
                              )}
                            >
                              {r.status}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Campus Gate Logs Table Card */}
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Campus Gate Scanner Logs
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Recent campus entry and exit timestamps.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left min-w-[480px]">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400">Event</th>
                      <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400">Source</th>
                      <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400 text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
                    {gateEvents.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-10 text-center text-slate-400 dark:text-slate-500 text-xs">
                          No gate entry/exit events on record.
                        </td>
                      </tr>
                    ) : (
                      gateEvents.map(ge => (
                        <tr key={ge.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                          <td className="px-4 py-3">
                            <span
                              className={cn(
                                'inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase border',
                                ge.event_type === 'entry'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                                  : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                              )}
                            >
                              Gate {ge.event_type}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300 font-medium">
                            {ge.source || 'Automated Gate'}
                          </td>
                          <td className="px-4 py-3 text-xs font-mono text-slate-500 dark:text-slate-400 text-right">
                            {new Date(ge.timestamp).toLocaleString()}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* School Events Attendance */}
            {eventRecords.length > 0 && (
              <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    School Event Participation
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left min-w-[480px]">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400">Event</th>
                        <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400">Date &amp; Venue</th>
                        <th className="px-4 py-3 text-xs font-medium text-slate-500 dark:text-slate-400 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
                      {eventRecords.map(er => (
                        <tr key={er.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                          <td className="px-4 py-3 text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {er.event_title}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                            {er.event_date}{er.venue ? ` · ${er.venue}` : ''}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <span className="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800">
                              Attended
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── TAB 2: ACADEMIC GRADES ── */}
        {activeTab === 'grades' && (
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Quarterly Academic Progress
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Showing official DepEd grades approved and published by faculty.
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-primary dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 self-start sm:self-auto">
                Official DepEd Report Card
              </span>
            </div>

            {gradesLoading ? (
              <div className="p-8">
                <LoadingSpinner label="Loading official grades..." />
              </div>
            ) : gradesRows.length === 0 ? (
              <div className="p-12 text-center text-slate-500 dark:text-slate-400 space-y-2">
                <GraduationCap className="w-8 h-8 mx-auto text-slate-400 dark:text-slate-600" />
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">No Published Grades Available</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Grades for this school year have not yet been published by faculty members.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left min-w-[600px]">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-medium">
                    <tr>
                      <th className="px-4 py-3">Learning Area / Subject</th>
                      <th className="px-4 py-3 text-center">Q1</th>
                      <th className="px-4 py-3 text-center">Q2</th>
                      <th className="px-4 py-3 text-center">Q3</th>
                      <th className="px-4 py-3 text-center">Q4</th>
                      <th className="px-4 py-3 text-center">Final</th>
                      <th className="px-4 py-3 text-center">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
                    {gradesRows.map(row => (
                      <tr key={row.subject_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                        <td className="px-4 py-3">
                          <span className="font-semibold text-slate-900 dark:text-slate-100 block">{row.subject_title}</span>
                          {row.subject_code && (
                            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">{row.subject_code}</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-center font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {row.q1 !== null && row.q1 !== undefined ? row.q1 : '—'}
                        </td>
                        <td className="px-4 py-3 text-center font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {row.q2 !== null && row.q2 !== undefined ? row.q2 : '—'}
                        </td>
                        <td className="px-4 py-3 text-center font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {row.q3 !== null && row.q3 !== undefined ? row.q3 : '—'}
                        </td>
                        <td className="px-4 py-3 text-center font-mono font-semibold text-slate-700 dark:text-slate-200">
                          {row.q4 !== null && row.q4 !== undefined ? row.q4 : '—'}
                        </td>
                        <td className="px-4 py-3 text-center font-mono font-bold text-primary dark:text-emerald-400">
                          {row.final_rating !== null && row.final_rating !== undefined ? row.final_rating : '—'}
                        </td>
                        <td className="px-4 py-3 text-center">
                          {row.remark === 'Passed' && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800">
                              Passed
                            </span>
                          )}
                          {row.remark === 'Failed' && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800">
                              Failed
                            </span>
                          )}
                          {row.remark === 'Incomplete' && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                              Pending
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ── TAB 3: ANNOUNCEMENTS & MEMOS ── */}
        {activeTab === 'announcements' && (
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                School Memos &amp; Parent Notifications ({announcements.length})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Click any memo to read the full details and view attachments.
              </p>
            </div>

            {announcements.length === 0 ? (
              <div className="p-12 text-center text-slate-500 dark:text-slate-400 space-y-2">
                <Bell className="w-8 h-8 mx-auto text-slate-400 dark:text-slate-600" />
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">No Announcements</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  You are all caught up on all official school announcements.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {announcements.map(ann => (
                  <div
                    key={ann.id}
                    onClick={() => handleOpenAnnouncement(ann)}
                    className={cn(
                      'p-4 sm:p-5 transition-colors cursor-pointer',
                      ann.is_read
                        ? 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        : 'bg-emerald-50/50 dark:bg-emerald-950/20 border-l-4 border-l-primary hover:bg-emerald-50 dark:hover:bg-emerald-950/30'
                    )}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{ann.title}</h4>
                          {!ann.is_read && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-primary text-white">
                              New
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 line-clamp-2 leading-relaxed">
                          {ann.body}
                        </p>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 flex items-center gap-3">
                          <span>{new Date(ann.created_at).toLocaleDateString()}</span>
                          {ann.attachments && ann.attachments.length > 0 && (
                            <span className="text-primary dark:text-emerald-400 flex items-center gap-1 font-medium">
                              <FileText className="w-3 h-3" /> {ann.attachments.length} attachment(s)
                            </span>
                          )}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Announcement Detail Modal */}
      {selectedAnnouncement && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-lg w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 shadow-2xl">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-primary dark:text-emerald-400 block mb-1">
                Official School Memo
              </span>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">{selectedAnnouncement.title}</h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                Posted on {new Date(selectedAnnouncement.created_at).toLocaleString()}
              </p>
            </div>

            <div className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed max-h-60 overflow-y-auto whitespace-pre-wrap">
              {selectedAnnouncement.body}
            </div>

            {selectedAnnouncement.attachments && selectedAnnouncement.attachments.length > 0 && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                  Attachments
                </span>
                {selectedAnnouncement.attachments.map(att => (
                  <div
                    key={att.id}
                    className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs gap-2"
                  >
                    <div className="flex items-center gap-2 truncate">
                      <FileText className="w-4 h-4 text-primary dark:text-emerald-400 shrink-0" />
                      <span className="truncate text-slate-800 dark:text-slate-100 font-medium">{att.file_name}</span>
                    </div>
                    <a
                      href={att.storage_path}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded-md bg-primary hover:bg-primary/90 text-white font-semibold text-[11px] flex items-center gap-1 transition-colors shrink-0"
                    >
                      <Download className="w-3 h-3" /> View
                    </a>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                onClick={() => setSelectedAnnouncement(null)}
                className="px-4 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-xs cursor-pointer transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </NavigationLayout>
  );
};
