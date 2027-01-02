import React, { useState, useEffect, useMemo } from 'react';
import { useRole } from '@/hooks/useRole';
import { ForbiddenState } from '@/components/ui/StateViews';
import { Modal } from '@/components/ui/Modal';
import {
  Section,
  SchoolYear,
  GradeLevel,
  Subject,
  SectionSubject,
  StaffProfile,
} from '@/types/domain.types';
import {
  Layers,
  Plus,
  Edit2,
  Trash2,
  Users,
  GraduationCap,
  AlertTriangle,
  Search,
  ScanFace,
  ChevronRight,
  BookOpen,
  Lock,
  Calendar,
  CheckCircle2,
  Upload,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { LordIcon, LORD_ICONS } from '@/components/motion/LordIcon';
import { cn } from '@/lib/utils';
import {
  fetchSections,
  createSection,
  updateSection,
  deleteSection,
  fetchSectionStudentCounts,
  fetchSchoolYears,
  createSchoolYear,
  updateSchoolYear,
  setActiveSchoolYear,
  fetchGradeLevels,
  createGradeLevel,
  updateGradeLevel,
  deleteGradeLevel,
  fetchSubjects,
  fetchAllSectionSubjects,
  assignSubjectToSection,
  removeSubjectFromSection,
  previewLocalAcademicsImport,
  executeLocalAcademicsImport,
  LocalAcademicsImportPreview,
} from '../api';
import { fetchTeachers } from '@/features/faculty/api';

const inputCls =
  'w-full px-3 py-2.5 text-xs md:text-sm rounded-lg border border-slate-200 dark:border-slate-700 ' +
  'bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 ' +
  'placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all';

export const SectionsManager: React.FC = () => {
  const { isAdmin } = useRole();
  const [sections, setSections] = useState<Section[]>([]);
  const [schoolYears, setSchoolYears] = useState<SchoolYear[]>([]);
  const [gradeLevels, setGradeLevels] = useState<GradeLevel[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [sectionSubjects, setSectionSubjects] = useState<SectionSubject[]>([]);
  const [teachers, setTeachers] = useState<StaffProfile[]>([]);
  const [studentCounts, setStudentCounts] = useState<Record<string, number>>({});

  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGrade, setSelectedGrade] = useState<number | 'all'>('all');

  // Section Modal states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSection, setEditingSection] = useState<Section | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Section | null>(null);
  const [secGrade, setSecGrade] = useState<number>(10);
  const [secName, setSecName] = useState('');
  const [secAdviserId, setSecAdviserId] = useState('');
  const [secSchoolYearId, setSecSchoolYearId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // School Years Modal
  const [syModalOpen, setSyModalOpen] = useState(false);
  const [syName, setSyName] = useState('');
  const [syStartDate, setSyStartDate] = useState('');
  const [syEndDate, setSyEndDate] = useState('');
  const [sySetActive, setSySetActive] = useState(false);
  const [editingSy, setEditingSy] = useState<SchoolYear | null>(null);
  const [syError, setSyError] = useState<string | null>(null);

  // Grade Levels Modal
  const [glModalOpen, setGlModalOpen] = useState(false);
  const [glLevel, setGlLevel] = useState('7');
  const [glName, setGlName] = useState('');
  const [editingGl, setEditingGl] = useState<GradeLevel | null>(null);
  const [glError, setGlError] = useState<string | null>(null);

  // Section Subjects Modal
  const [subjectsModalSection, setSubjectsModalSection] = useState<Section | null>(null);
  const [secSubjError, setSecSubjError] = useState<string | null>(null);

  // One-Time LocalStorage Import Preview Modal
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importPreview, setImportPreview] = useState<LocalAcademicsImportPreview | null>(null);
  const [importResult, setImportResult] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const loadAll = async () => {
    setLoading(true);
    setPageError(null);
    try {
      const [secs, sys, gls, subs, secSubs, tchs, counts] = await Promise.all([
        fetchSections(),
        fetchSchoolYears(),
        fetchGradeLevels(),
        fetchSubjects(),
        fetchAllSectionSubjects(),
        fetchTeachers(),
        fetchSectionStudentCounts(),
      ]);
      setSections(secs);
      setSchoolYears(sys);
      setGradeLevels(gls);
      setSubjects(subs);
      setSectionSubjects(secSubs);
      setTeachers(tchs);
      setStudentCounts(counts);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Failed to load academic master data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const activeSchoolYear = useMemo(
    () => schoolYears.find(sy => sy.is_active) || null,
    [schoolYears]
  );

  const studentCountBySec = (secId: string) => studentCounts[secId] || 0;

  const subjectCountBySec = (secId: string) =>
    sectionSubjects.filter(ss => ss.section_id === secId).length;

  const totalStudents = useMemo(
    () => sections.reduce((acc, sec) => acc + (studentCounts[sec.id] || 0), 0),
    [sections, studentCounts]
  );

  const advisedCount = useMemo(
    () => sections.filter(s => Boolean(s.adviser_id || s.adviser_name)).length,
    [sections]
  );

  const avgClassSize = useMemo(() => {
    if (sections.length === 0) return 0;
    return Math.round(totalStudents / sections.length);
  }, [sections, totalStudents]);

  const gradeOptions = useMemo(() => {
    if (gradeLevels.length > 0) return gradeLevels.map(g => g.level).sort((a, b) => a - b);
    return [7, 8, 9, 10, 11, 12];
  }, [gradeLevels]);

  const filteredSections = useMemo(() => {
    return sections
      .filter(sec => {
        const matchesGrade = selectedGrade === 'all' || sec.grade_level === selectedGrade;
        const q = searchQuery.toLowerCase().trim();
        const matchesQuery =
          !q ||
          sec.name.toLowerCase().includes(q) ||
          (sec.adviser_name && sec.adviser_name.toLowerCase().includes(q)) ||
          `grade ${sec.grade_level}`.includes(q);
        return matchesGrade && matchesQuery;
      })
      .sort((a, b) => a.grade_level - b.grade_level || a.name.localeCompare(b.name));
  }, [sections, selectedGrade, searchQuery]);

  if (!isAdmin) {
    return (
      <ForbiddenState message="Section curriculum configuration is strictly restricted to School Administrators." />
    );
  }

  // ── Section Handlers ──
  const openAdd = () => {
    setEditingSection(null);
    setSecGrade(gradeOptions[0] || 10);
    setSecName('');
    setSecAdviserId('');
    setSecSchoolYearId(activeSchoolYear?.id || '');
    setFormError(null);
    setIsModalOpen(true);
  };

  const openEdit = (sec: Section) => {
    setEditingSection(sec);
    setSecGrade(sec.grade_level);
    setSecName(sec.name);
    setSecAdviserId(sec.adviser_id || '');
    setSecSchoolYearId(sec.school_year_id || activeSchoolYear?.id || '');
    setFormError(null);
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = secName.trim();
    if (!trimmed) {
      setFormError('Section name cannot be empty.');
      return;
    }

    const duplicate = sections.find(
      s =>
        s.grade_level === secGrade &&
        s.name.toLowerCase() === trimmed.toLowerCase() &&
        s.id !== editingSection?.id
    );
    if (duplicate) {
      setFormError(`A section named "${trimmed}" already exists in Grade ${secGrade}.`);
      return;
    }

    if (editingSection) {
      const isLocked = studentCountBySec(editingSection.id) > 0;
      if (isLocked && secGrade !== editingSection.grade_level) {
        setFormError('Grade level cannot be changed once learners are enrolled (Rule B).');
        return;
      }
      if (isLocked && secSchoolYearId && editingSection.school_year_id && secSchoolYearId !== editingSection.school_year_id) {
        setFormError('School year cannot be changed once learners are enrolled (Rule B).');
        return;
      }
    }

    setSaving(true);
    setFormError(null);
    try {
      if (editingSection) {
        const isLocked = studentCountBySec(editingSection.id) > 0;
        const updated = await updateSection(editingSection.id, {
          name: trimmed,
          grade_level: isLocked ? editingSection.grade_level : secGrade,
          adviser_id: secAdviserId || null,
          school_year_id: isLocked ? editingSection.school_year_id : (secSchoolYearId || null),
        });
        setSections(prev => prev.map(s => (s.id === editingSection.id ? updated : s)));
      } else {
        const created = await createSection({
          name: trimmed,
          grade_level: secGrade,
          adviser_id: secAdviserId || null,
          school_year_id: secSchoolYearId || activeSchoolYear?.id || null,
        });
        setSections(prev => [...prev, created]);
      }
      setIsModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save section.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    setPageError(null);
    try {
      await deleteSection(deleteTarget.id);
      setSections(prev => prev.filter(s => s.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Failed to delete section.');
      setDeleteTarget(null);
    } finally {
      setSaving(false);
    }
  };

  // ── School Year Handlers ──
  const handleSaveSchoolYear = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSyError(null);
    try {
      if (editingSy) {
        await updateSchoolYear(editingSy.id, {
          name: syName,
          start_date: syStartDate || null,
          end_date: syEndDate || null,
        });
        if (sySetActive && !editingSy.is_active) {
          await setActiveSchoolYear(editingSy.id);
        }
      } else {
        await createSchoolYear({
          name: syName,
          start_date: syStartDate || null,
          end_date: syEndDate || null,
          is_active: sySetActive,
        });
      }
      setSchoolYears(await fetchSchoolYears());
      setEditingSy(null);
      setSyName('');
      setSyStartDate('');
      setSyEndDate('');
      setSySetActive(false);
    } catch (err) {
      setSyError(err instanceof Error ? err.message : 'Failed to save school year.');
    } finally {
      setSaving(false);
    }
  };

  const handleActivateSchoolYear = async (id: string) => {
    setSaving(true);
    setSyError(null);
    try {
      await setActiveSchoolYear(id);
      setSchoolYears(await fetchSchoolYears());
    } catch (err) {
      setSyError(err instanceof Error ? err.message : 'Failed to activate school year.');
    } finally {
      setSaving(false);
    }
  };

  // ── Grade Level Handlers ──
  const handleSaveGradeLevel = async (e: React.FormEvent) => {
    e.preventDefault();
    const lvl = parseInt(glLevel, 10);
    if (isNaN(lvl) || lvl < 1 || lvl > 12) {
      setGlError('Grade level must be between 1 and 12.');
      return;
    }
    setSaving(true);
    setGlError(null);
    try {
      if (editingGl) {
        await updateGradeLevel(editingGl.id, { level: lvl, name: glName || `Grade ${lvl}` });
      } else {
        await createGradeLevel({ level: lvl, name: glName || `Grade ${lvl}` });
      }
      setGradeLevels(await fetchGradeLevels());
      setEditingGl(null);
      setGlName('');
    } catch (err) {
      setGlError(err instanceof Error ? err.message : 'Failed to save grade level.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteGradeLevel = async (id: string) => {
    setSaving(true);
    setGlError(null);
    try {
      await deleteGradeLevel(id);
      setGradeLevels(prev => prev.filter(g => g.id !== id));
    } catch (err) {
      setGlError(err instanceof Error ? err.message : 'Failed to delete grade level.');
    } finally {
      setSaving(false);
    }
  };

  // ── Section Subjects Handlers ──
  const handleToggleSectionSubject = async (sectionId: string, subjectId: string, isAssigned: boolean) => {
    setSaving(true);
    setSecSubjError(null);
    try {
      if (isAssigned) {
        await removeSubjectFromSection(sectionId, subjectId);
      } else {
        await assignSubjectToSection(sectionId, subjectId);
      }
      setSectionSubjects(await fetchAllSectionSubjects());
    } catch (err) {
      setSecSubjError(err instanceof Error ? err.message : 'Failed to update section subjects.');
    } finally {
      setSaving(false);
    }
  };

  // ── LocalStorage Import Handlers ──
  const openImportPreview = async () => {
    setImportModalOpen(true);
    setImportPreview(null);
    setImportResult(null);
    setImportError(null);
    try {
      const preview = await previewLocalAcademicsImport();
      setImportPreview(preview);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to preview local records.');
    }
  };

  const handleExecuteImport = async () => {
    setSaving(true);
    setImportError(null);
    try {
      const res = await executeLocalAcademicsImport();
      setImportResult(
        `Imported ${res.createdRooms} room(s), ${res.createdSubjects} subject(s), ${res.createdSections} section(s), and ${res.createdLinks} section-subject link(s). Marked complete.`
      );
      await loadAll();
      setImportPreview(await previewLocalAcademicsImport());
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Import failed; local data was NOT marked imported.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* ── 1. Hero Header ── */}
      <div className="bg-white dark:bg-[#0A2016] rounded-xl p-5 sm:p-6 border border-slate-200 dark:border-emerald-800/40 shadow-sm relative overflow-hidden">
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-xs font-semibold text-emerald-800 dark:text-emerald-300 mb-2">
              <LordIcon src={LORD_ICONS.school} size={18} trigger="loop" colors="primary:#006937,secondary:#d4a373" />
              <span>Academic Curriculum Master</span>
              {activeSchoolYear && (
                <span className="ml-1 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">
                  {activeSchoolYear.name}
                </span>
              )}
            </div>
            <h1 className="font-heading text-xl sm:text-2xl font-bold text-slate-900 dark:text-emerald-50 tracking-tight">
              Class Sections &amp; Academic Years
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-emerald-400/80 mt-1 max-w-xl">
              Manage school years, grade levels, sections, homeroom advisers, and assigned section subjects.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto shrink-0">
            <button
              type="button"
              onClick={() => { setSyError(null); setSyModalOpen(true); }}
              className="px-3 py-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
            >
              <Calendar className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
              <span>School Years</span>
            </button>

            <button
              type="button"
              onClick={() => { setGlError(null); setGlModalOpen(true); }}
              className="px-3 py-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
            >
              <GraduationCap className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
              <span>Grade Levels</span>
            </button>

            <button
              type="button"
              onClick={openImportPreview}
              className="px-3 py-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
            >
              <Upload className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
              <span>Import Local Data</span>
            </button>

            <button
              type="button"
              onClick={openAdd}
              className="px-4 py-2.5 rounded-lg bg-[#006937] hover:bg-[#008C4A] text-white text-xs font-semibold flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Section</span>
            </button>
          </div>
        </div>
      </div>

      {/* ── Error Banner ── */}
      {pageError && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-medium text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{pageError}</span>
          <button onClick={loadAll} className="underline font-semibold cursor-pointer">Retry</button>
        </div>
      )}

      {/* ── 2. Stat Summary Cards ── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
        <div className="bg-white dark:bg-[#0A2016] rounded-lg p-4 border border-slate-200 dark:border-emerald-800/40 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 flex items-center justify-center shrink-0">
            <Layers className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500 dark:text-emerald-400/70">Total Sections</div>
            <div className="text-xl font-bold text-slate-900 dark:text-emerald-50 leading-tight">{sections.length}</div>
          </div>
        </div>

        <div className="bg-white dark:bg-[#0A2016] rounded-lg p-4 border border-slate-200 dark:border-emerald-800/40 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 flex items-center justify-center shrink-0">
            <Users className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500 dark:text-emerald-400/70">Enrolled Learners</div>
            <div className="text-xl font-bold text-slate-900 dark:text-emerald-50 leading-tight">{totalStudents}</div>
          </div>
        </div>

        <div className="bg-white dark:bg-[#0A2016] rounded-lg p-4 border border-slate-200 dark:border-emerald-800/40 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 flex items-center justify-center shrink-0">
            <GraduationCap className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500 dark:text-emerald-400/70">Assigned Advisers</div>
            <div className="text-xl font-bold text-slate-900 dark:text-emerald-50 leading-tight">{advisedCount}</div>
          </div>
        </div>

        <div className="bg-white dark:bg-[#0A2016] rounded-lg p-4 border border-slate-200 dark:border-emerald-800/40 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 flex items-center justify-center shrink-0">
            <BookOpen className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500 dark:text-emerald-400/70">Avg Class Size</div>
            <div className="text-xl font-bold text-slate-900 dark:text-emerald-50 leading-tight">{avgClassSize}</div>
          </div>
        </div>
      </div>

      {/* ── 3. Search & Grade Filter Controls ── */}
      <div className="bg-white dark:bg-[#0A2016] rounded-xl p-3.5 border border-slate-200 dark:border-emerald-800/40 shadow-sm flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Search by section or adviser..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          <button
            onClick={() => setSelectedGrade('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              selectedGrade === 'all'
                ? 'bg-[#006937] text-white shadow-sm'
                : 'text-slate-600 dark:text-emerald-300/80 hover:bg-slate-100 dark:hover:bg-emerald-950/40'
            }`}
          >
            All Grades
          </button>
          {gradeOptions.map(g => (
            <button
              key={g}
              onClick={() => setSelectedGrade(g)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                selectedGrade === g
                  ? 'bg-[#006937] text-white shadow-sm'
                  : 'text-slate-600 dark:text-emerald-300/80 hover:bg-slate-100 dark:hover:bg-emerald-950/40'
              }`}
            >
              Grade {g}
            </button>
          ))}
        </div>
      </div>

      {/* ── 4. Sections List Cards ── */}
      {loading ? (
        <div className="py-12 text-center text-xs text-slate-500">Loading sections from Supabase...</div>
      ) : filteredSections.length === 0 ? (
        <div className="py-16 text-center bg-white dark:bg-[#0A2016] rounded-xl border border-slate-200 dark:border-emerald-800/40 p-8 space-y-3">
          <div className="w-12 h-12 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/50 flex items-center justify-center mx-auto text-emerald-700 dark:text-emerald-400">
            <Layers className="w-6 h-6" />
          </div>
          <div className="text-sm font-bold text-slate-900 dark:text-emerald-50">
            {sections.length === 0 ? 'No sections created yet' : 'No sections match your filter'}
          </div>
          <p className="text-xs text-slate-500 dark:text-emerald-400/80 max-w-sm mx-auto">
            {sections.length === 0
              ? 'Click "Add Section" above to configure your first curriculum grade section.'
              : 'Try clearing your search query or switching to All Grades.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {filteredSections.map(sec => {
            const count = studentCountBySec(sec.id);
            const subjCount = subjectCountBySec(sec.id);
            const syNameLabel = schoolYears.find(sy => sy.id === sec.school_year_id)?.name;
            return (
              <div
                key={sec.id}
                className="bg-white dark:bg-[#0A2016] rounded-xl p-4 sm:p-5 border border-slate-200 dark:border-emerald-800/40 shadow-sm hover:border-primary/40 transition-all flex flex-col justify-between"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-lg bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-800/50 flex items-center justify-center shrink-0">
                      <LordIcon src={LORD_ICONS.book} size={28} trigger="hover" colors="primary:#006937,secondary:#d4a373" />
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-heading font-bold text-base text-slate-900 dark:text-emerald-50 truncate">
                          {sec.name}
                        </h3>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-[#06180F] text-[#006937] dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 shrink-0">
                          Grade {sec.grade_level}
                        </span>
                        {syNameLabel && (
                          <span className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {syNameLabel}
                          </span>
                        )}
                        {count > 0 && (
                          <span
                            title="Locked: Has enrolled learners. Cannot be deleted or change grade level (Rule B)."
                            className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 shrink-0"
                          >
                            <Lock className="w-2.5 h-2.5" />
                            <span>Locked</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-emerald-400/80 mt-1">
                        <GraduationCap className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span className="truncate">
                          {sec.adviser_name ? `Adviser: ${sec.adviser_name}` : <span className="italic text-slate-400">No adviser assigned</span>}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => openEdit(sec)}
                      title="Edit Section"
                      className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors cursor-pointer"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    <button
                      disabled={count > 0}
                      onClick={() => setDeleteTarget(sec)}
                      title={count > 0 ? 'Cannot delete section with enrolled learners (Rule B)' : 'Delete Section'}
                      className={cn(
                        'p-1.5 rounded-lg transition-colors',
                        count > 0
                          ? 'text-slate-300 dark:text-slate-700 cursor-not-allowed'
                          : 'hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-400 hover:text-rose-600 cursor-pointer'
                      )}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-emerald-950/40 flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-3 text-xs font-medium text-slate-500 dark:text-emerald-400/70">
                    <span className="flex items-center gap-1">
                      <Users className="w-3.5 h-3.5" />
                      {count} learners
                    </span>
                    <button
                      type="button"
                      onClick={() => { setSecSubjError(null); setSubjectsModalSection(sec); }}
                      className="flex items-center gap-1 text-primary dark:text-emerald-400 hover:underline font-semibold cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      {subjCount} subject{subjCount === 1 ? '' : 's'}
                    </button>
                  </div>

                  <Link
                    to={`/sections/${sec.id}/face-registration`}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-primary dark:text-emerald-400 hover:underline"
                  >
                    <ScanFace className="w-3.5 h-3.5" />
                    <span>Roster &amp; Biometrics</span>
                    <ChevronRight className="w-3 h-3" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Add / Edit Section Modal ── */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingSection ? 'Edit Grade Section' : 'Create New Grade Section'}
        subtitle="Manage DepEd curriculum grade level, section name, school year, and homeroom adviser"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {formError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-300 text-xs font-medium">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center justify-between">
                <span>Grade Level</span>
                {editingSection && studentCountBySec(editingSection.id) > 0 && (
                  <span className="text-[10px] text-amber-600 dark:text-amber-400 flex items-center gap-1 font-normal">
                    <Lock className="w-3 h-3" /> Locked
                  </span>
                )}
              </label>
              <select
                value={secGrade}
                disabled={Boolean(editingSection && studentCountBySec(editingSection.id) > 0)}
                onChange={e => setSecGrade(parseInt(e.target.value, 10))}
                className={cn(
                  inputCls,
                  editingSection && studentCountBySec(editingSection.id) > 0 && 'opacity-60 cursor-not-allowed bg-slate-100 dark:bg-slate-900'
                )}
              >
                {gradeOptions.map(g => (
                  <option key={g} value={g} className="dark:bg-slate-900">
                    Grade {g}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                School Year
              </label>
              <select
                value={secSchoolYearId}
                disabled={Boolean(editingSection && studentCountBySec(editingSection.id) > 0)}
                onChange={e => setSecSchoolYearId(e.target.value)}
                className={cn(
                  inputCls,
                  editingSection && studentCountBySec(editingSection.id) > 0 && 'opacity-60 cursor-not-allowed bg-slate-100 dark:bg-slate-900'
                )}
              >
                <option value="">Default Active Year</option>
                {schoolYears.map(sy => (
                  <option key={sy.id} value={sy.id} className="dark:bg-slate-900">
                    {sy.name}{sy.is_active ? ' (Active)' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              Section Name
            </label>
            <input
              type="text"
              required
              value={secName}
              onChange={e => setSecName(e.target.value)}
              placeholder="e.g. Rizal, Bonifacio, Aguinaldo"
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              Homeroom Adviser <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <select
              value={secAdviserId}
              onChange={e => setSecAdviserId(e.target.value)}
              className={inputCls}
            >
              <option value="">Unassigned</option>
              {teachers.map(t => (
                <option key={t.id} value={t.id} className="dark:bg-slate-900">
                  {t.full_name} ({t.email})
                </option>
              ))}
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="px-4 py-2 text-xs font-semibold rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#006937] hover:bg-[#008C4A] text-white shadow-sm transition-colors cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Saving...' : editingSection ? 'Save Changes' : 'Create Section'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ── School Years Modal ── */}
      <Modal
        isOpen={syModalOpen}
        onClose={() => setSyModalOpen(false)}
        title="Manage School Years"
        subtitle="Only one school year can be active at a time"
      >
        <div className="space-y-4">
          {syError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-300 text-xs font-medium">
              {syError}
            </div>
          )}

          <div className="space-y-2 max-h-52 overflow-y-auto">
            {schoolYears.map(sy => (
              <div
                key={sy.id}
                className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between gap-2"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-900 dark:text-slate-100">{sy.name}</span>
                    {sy.is_active && (
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                        Active
                      </span>
                    )}
                  </div>
                  {(sy.start_date || sy.end_date) && (
                    <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                      {sy.start_date || '?'} → {sy.end_date || '?'}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSy(sy);
                      setSyName(sy.name || '');
                      setSyStartDate(sy.start_date || '');
                      setSyEndDate(sy.end_date || '');
                      setSySetActive(sy.is_active);
                    }}
                    className="px-2 py-1 rounded text-[11px] font-semibold bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 cursor-pointer"
                  >
                    Edit
                  </button>
                  {!sy.is_active && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleActivateSchoolYear(sy.id)}
                      className="px-2.5 py-1 rounded text-[11px] font-semibold bg-[#006937] text-white hover:bg-[#008C4A] cursor-pointer disabled:opacity-50"
                    >
                      Set Active
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={handleSaveSchoolYear} className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
              {editingSy ? `Editing ${editingSy.name}` : 'Add New School Year'}
            </div>
            <input
              type="text"
              required
              value={syName}
              onChange={e => setSyName(e.target.value)}
              placeholder="e.g. S.Y. 2027-2028"
              className={inputCls}
            />
            <div className="grid grid-cols-2 gap-2">
              <input type="date" value={syStartDate} onChange={e => setSyStartDate(e.target.value)} className={inputCls} />
              <input type="date" value={syEndDate} onChange={e => setSyEndDate(e.target.value)} className={inputCls} />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input type="checkbox" checked={sySetActive} onChange={e => setSySetActive(e.target.checked)} />
              <span>Set as active school year</span>
            </label>
            <div className="flex justify-end gap-2">
              {editingSy && (
                <button
                  type="button"
                  onClick={() => { setEditingSy(null); setSyName(''); setSyStartDate(''); setSyEndDate(''); setSySetActive(false); }}
                  className="px-3 py-1.5 text-xs rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel Edit
                </button>
              )}
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#006937] hover:bg-[#008C4A] text-white cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Saving...' : editingSy ? 'Update Year' : 'Create Year'}
              </button>
            </div>
          </form>
        </div>
      </Modal>

      {/* ── Grade Levels Modal ── */}
      <Modal
        isOpen={glModalOpen}
        onClose={() => setGlModalOpen(false)}
        title="Manage Grade Levels"
        subtitle="Configure DepEd grade level catalog"
      >
        <div className="space-y-4">
          {glError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-300 text-xs font-medium">
              {glError}
            </div>
          )}

          <div className="space-y-2 max-h-48 overflow-y-auto">
            {gradeLevels.map(gl => (
              <div key={gl.id} className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  Level {gl.level} — {gl.name}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => { setEditingGl(gl); setGlLevel(String(gl.level)); setGlName(gl.name); }}
                    className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 font-semibold cursor-pointer"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleDeleteGradeLevel(gl.id)}
                    className="px-2 py-1 rounded bg-rose-50 dark:bg-rose-950/40 text-rose-600 font-semibold cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={handleSaveGradeLevel} className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
            <div className="grid grid-cols-3 gap-2">
              <input
                type="number"
                min="1"
                max="12"
                required
                value={glLevel}
                onChange={e => setGlLevel(e.target.value)}
                placeholder="Level"
                className={inputCls}
              />
              <input
                type="text"
                required
                value={glName}
                onChange={e => setGlName(e.target.value)}
                placeholder="e.g. Grade 7"
                className={cn(inputCls, 'col-span-2')}
              />
            </div>
            <div className="flex justify-end gap-2">
              {editingGl && (
                <button
                  type="button"
                  onClick={() => { setEditingGl(null); setGlName(''); }}
                  className="px-3 py-1.5 text-xs rounded-lg text-slate-500"
                >
                  Cancel Edit
                </button>
              )}
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#006937] hover:bg-[#008C4A] text-white cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Saving...' : editingGl ? 'Update Level' : 'Add Grade Level'}
              </button>
            </div>
          </form>
        </div>
      </Modal>

      {/* ── Section Subjects Modal ── */}
      <Modal
        isOpen={Boolean(subjectsModalSection)}
        onClose={() => setSubjectsModalSection(null)}
        title={`Section Subjects — ${subjectsModalSection?.name || ''}`}
        subtitle="Assign subjects taught in this section (Rule A/B enforced)"
      >
        <div className="space-y-3">
          {secSubjError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-300 text-xs font-medium">
              {secSubjError}
            </div>
          )}

          {subjects.length === 0 ? (
            <p className="text-xs text-slate-500">No subjects found in Supabase. Add subjects under Subjects first.</p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {subjectsModalSection && subjects.map(sub => {
                const isAssigned = sectionSubjects.some(
                  ss => ss.section_id === subjectsModalSection.id && ss.subject_id === sub.id
                );
                return (
                  <label
                    key={sub.id}
                    className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {sub.title}
                      </div>
                      {sub.code && (
                        <div className="text-[11px] font-mono text-slate-500">{sub.code}</div>
                      )}
                    </div>
                    <input
                      type="checkbox"
                      disabled={saving}
                      checked={isAssigned}
                      onChange={() => handleToggleSectionSubject(subjectsModalSection.id, sub.id, isAssigned)}
                    />
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </Modal>

      {/* ── One-Time LocalStorage Import Preview Modal ── */}
      <Modal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        title="Import Local Academic Data to Supabase"
        subtitle="Preview matches before importing; keeps existing advisers and section-subject links"
      >
        <div className="space-y-4 text-xs">
          {importError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-300 font-medium">
              {importError}
            </div>
          )}

          {importResult && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 font-medium flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{importResult}</span>
            </div>
          )}

          {!importPreview && !importError && (
            <p className="text-slate-500">Scanning local browser storage and comparing against Supabase...</p>
          )}

          {importPreview && (
            <div className="space-y-3">
              {importPreview.alreadyImported && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300">
                  Local data was already marked as imported earlier. You can still review or re-run safely (duplicates are skipped).
                </div>
              )}

              {!importPreview.hasLocalData ? (
                <p className="text-slate-500">No legacy academic records found in this browser&apos;s localStorage.</p>
              ) : (
                <div className="space-y-2 rounded-lg border border-slate-200 dark:border-slate-700 p-3 bg-slate-50 dark:bg-slate-800/50">
                  <div><strong>Rooms:</strong> {importPreview.rooms.toCreate.length} new, {importPreview.rooms.matched} already in DB</div>
                  <div><strong>Subjects:</strong> {importPreview.subjects.toCreate.length} new, {importPreview.subjects.matched} already in DB</div>
                  <div>
                    <strong>Sections:</strong> {importPreview.sections.toCreate.length} new, {importPreview.sections.matched.length} matched to existing DB sections (advisers preserved)
                  </div>
                  <div><strong>Section-Subject Links:</strong> {importPreview.links.toCreate.length} new, {importPreview.links.matched} already linked</div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  className="px-4 py-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Close
                </button>
                {importPreview.hasLocalData && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleExecuteImport}
                    className="px-4 py-2 rounded-lg bg-[#006937] hover:bg-[#008C4A] text-white font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {saving ? 'Importing...' : 'Confirm & Import'}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* ── Confirm Delete Modal ── */}
      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Confirm Section Deletion"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-4 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200/60 dark:border-rose-800/40">
            <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-rose-700 dark:text-rose-300">Permanent Action</p>
              <p className="text-xs text-rose-600 dark:text-rose-400 mt-1">
                Are you sure you want to delete <strong>Grade {deleteTarget?.grade_level} - {deleteTarget?.name}</strong>?
              </p>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setDeleteTarget(null)}
              className="px-4 py-2 text-xs font-semibold rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={confirmDelete}
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-700 text-white shadow-sm transition-colors cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Deleting...' : 'Delete Section'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
