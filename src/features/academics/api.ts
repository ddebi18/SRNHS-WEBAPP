import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  Room,
  Subject,
  Section,
  SchoolYear,
  GradeLevel,
  TrackStrand,
  SectionSubject,
} from '@/types/domain.types';
import {
  getStoredRooms,
  saveRooms,
  getStoredSubjects,
  saveSubjects,
  getStoredSections,
  saveStoredSections,
  toFRSection,
  generateUUID,
} from './academicsStorage';
import { isValidUUID, getStoredStudents } from '@/features/faceRegistration/api';

const LS_SCHOOL_YEARS = 'srnhs_academics_school_years_v1';
const LS_SECTION_SUBJECTS = 'srnhs_section_subjects_v1';
export const LS_ACADEMICS_IMPORTED = 'srnhs_academics_imported_v1';

// ─── Local Cache Helpers (Offline/Test Mode Only) ────────────────────────────

export function getLocalSchoolYears(): SchoolYear[] {
  try {
    const raw = localStorage.getItem(LS_SCHOOL_YEARS);
    if (raw) return JSON.parse(raw);
  } catch {}
  return [
    { id: 'sy-2026-2027', name: 'S.Y. 2026-2027', is_active: true, start_date: '2026-06-01', end_date: '2027-03-31' },
  ];
}

export function saveLocalSchoolYears(years: SchoolYear[]): void {
  try {
    localStorage.setItem(LS_SCHOOL_YEARS, JSON.stringify(years));
  } catch {}
}

export function getLocalSectionSubjects(): SectionSubject[] {
  try {
    const raw = localStorage.getItem(LS_SECTION_SUBJECTS);
    if (raw) return JSON.parse(raw);
  } catch {}
  return [];
}

export function saveLocalSectionSubjects(list: SectionSubject[]): void {
  try {
    localStorage.setItem(LS_SECTION_SUBJECTS, JSON.stringify(list));
  } catch {}
}

// ─── School Years API ────────────────────────────────────────────────────────

export async function fetchSchoolYears(): Promise<SchoolYear[]> {
  if (!supabase || !isSupabaseConfigured) return getLocalSchoolYears();

  const { data, error } = await supabase
    .from('school_years')
    .select('*')
    .order('is_active', { ascending: false })
    .order('name', { ascending: false });

  if (error) {
    throw new Error(`Could not load school years: ${error.message}`);
  }
  return (data || []) as SchoolYear[];
}

export async function fetchActiveSchoolYear(): Promise<SchoolYear | null> {
  if (!supabase || !isSupabaseConfigured) {
    const local = getLocalSchoolYears();
    return local.find(y => y.is_active) || local[0] || null;
  }

  const { data, error } = await supabase
    .from('school_years')
    .select('*')
    .eq('is_active', true)
    .maybeSingle();

  if (error) {
    throw new Error(`Could not load active school year: ${error.message}`);
  }
  return (data as SchoolYear) || null;
}

export async function createSchoolYear(input: {
  name: string;
  start_date?: string | null;
  end_date?: string | null;
  is_active?: boolean;
}): Promise<SchoolYear> {
  const name = input.name.trim();
  if (!name) throw new Error('School year name is required.');

  if (!supabase || !isSupabaseConfigured) {
    const list = getLocalSchoolYears();
    const created: SchoolYear = {
      id: generateUUID(),
      name,
      is_active: Boolean(input.is_active),
      start_date: input.start_date || null,
      end_date: input.end_date || null,
    };
    const next = input.is_active
      ? [...list.map(y => ({ ...y, is_active: false })), created]
      : [...list, created];
    saveLocalSchoolYears(next);
    return created;
  }

  const { data, error } = await supabase
    .from('school_years')
    .insert({
      name,
      start_date: input.start_date || null,
      end_date: input.end_date || null,
      is_active: false,
    })
    .select()
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Could not create school year.');
  }

  if (input.is_active) {
    return setActiveSchoolYear(data.id);
  }
  return data as SchoolYear;
}

export async function updateSchoolYear(
  id: string,
  input: { name?: string; start_date?: string | null; end_date?: string | null }
): Promise<SchoolYear> {
  if (!supabase || !isSupabaseConfigured) {
    const list = getLocalSchoolYears();
    const updated = list.map(y =>
      y.id === id
        ? {
            ...y,
            name: input.name !== undefined ? input.name.trim() : y.name,
            start_date: input.start_date !== undefined ? input.start_date : y.start_date,
            end_date: input.end_date !== undefined ? input.end_date : y.end_date,
          }
        : y
    );
    saveLocalSchoolYears(updated);
    return updated.find(y => y.id === id)!;
  }

  const payload: Record<string, unknown> = {};
  if (input.name !== undefined) payload.name = input.name.trim();
  if (input.start_date !== undefined) payload.start_date = input.start_date || null;
  if (input.end_date !== undefined) payload.end_date = input.end_date || null;

  const { data, error } = await supabase
    .from('school_years')
    .update(payload)
    .eq('id', id)
    .select()
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Could not update school year.');
  }
  return data as SchoolYear;
}

export async function setActiveSchoolYear(id: string): Promise<SchoolYear> {
  if (!supabase || !isSupabaseConfigured) {
    const list = getLocalSchoolYears().map(y => ({ ...y, is_active: y.id === id }));
    saveLocalSchoolYears(list);
    return list.find(y => y.id === id)!;
  }

  const { data, error } = await supabase.rpc('set_active_school_year', { p_sy_id: id });
  if (error || !data) {
    throw new Error(error?.message || 'Could not activate school year.');
  }
  return data as SchoolYear;
}

// ─── Grade Levels API ────────────────────────────────────────────────────────

export async function fetchGradeLevels(): Promise<GradeLevel[]> {
  if (!supabase || !isSupabaseConfigured) {
    return [
      { id: 'gl-7', level: 7, name: 'Grade 7' },
      { id: 'gl-8', level: 8, name: 'Grade 8' },
      { id: 'gl-9', level: 9, name: 'Grade 9' },
      { id: 'gl-10', level: 10, name: 'Grade 10' },
      { id: 'gl-11', level: 11, name: 'Grade 11' },
      { id: 'gl-12', level: 12, name: 'Grade 12' },
    ];
  }

  const { data, error } = await supabase
    .from('grade_levels')
    .select('*')
    .order('level');

  if (error) {
    throw new Error(`Could not load grade levels: ${error.message}`);
  }
  return (data || []) as GradeLevel[];
}

export async function createGradeLevel(input: { level: number; name: string }): Promise<GradeLevel> {
  if (!supabase || !isSupabaseConfigured) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase
    .from('grade_levels')
    .insert({ level: input.level, name: input.name.trim() })
    .select()
    .single();
  if (error || !data) throw new Error(error?.message || 'Could not create grade level.');
  return data as GradeLevel;
}

export async function updateGradeLevel(id: string, input: { level: number; name: string }): Promise<GradeLevel> {
  if (!supabase || !isSupabaseConfigured) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase
    .from('grade_levels')
    .update({ level: input.level, name: input.name.trim() })
    .eq('id', id)
    .select()
    .single();
  if (error || !data) throw new Error(error?.message || 'Could not update grade level.');
  return data as GradeLevel;
}

export async function deleteGradeLevel(id: string): Promise<void> {
  if (!supabase || !isSupabaseConfigured) {
    throw new Error('Supabase is not configured.');
  }
  const { error } = await supabase.from('grade_levels').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

// ─── Tracks & Strands API ───────────────────────────────────────────────────

export async function fetchTracksStrands(): Promise<TrackStrand[]> {
  if (!supabase || !isSupabaseConfigured) {
    return [
      { id: 'ts-jhs', code: 'JHS', name: 'Junior High School General Curriculum', track_type: 'JHS' },
      { id: 'ts-stem', code: 'STEM', name: 'Science, Technology, Engineering, and Mathematics', track_type: 'Academic' },
      { id: 'ts-abm', code: 'ABM', name: 'Accountancy, Business, and Management', track_type: 'Academic' },
      { id: 'ts-humss', code: 'HUMSS', name: 'Humanities and Social Sciences', track_type: 'Academic' },
      { id: 'ts-gas', code: 'GAS', name: 'General Academic Strand', track_type: 'Academic' },
      { id: 'ts-ict', code: 'TVL-ICT', name: 'Technical-Vocational-Livelihood (ICT)', track_type: 'TVL' },
      { id: 'ts-he', code: 'TVL-HE', name: 'Technical-Vocational-Livelihood (Home Economics)', track_type: 'TVL' },
    ];
  }

  const { data, error } = await supabase
    .from('tracks_strands')
    .select('*')
    .order('code');

  if (error) {
    throw new Error(`Could not load tracks/strands: ${error.message}`);
  }
  return (data || []) as TrackStrand[];
}

// ─── Subjects API ───────────────────────────────────────────────────────────

export async function fetchSubjects(): Promise<Subject[]> {
  if (!supabase || !isSupabaseConfigured) return getStoredSubjects();

  const { data, error } = await supabase
    .from('subjects')
    .select('*')
    .order('title');

  if (error) {
    throw new Error(`Could not load subjects: ${error.message}`);
  }

  const mapped: Subject[] = (data || []).map((r: any) => ({
    id: r.id,
    code: r.code || null,
    title: r.title || r.name || 'Subject',
    name: r.title || r.name || 'Subject',
    description: r.description || undefined,
    created_at: r.created_at || new Date().toISOString(),
  }));
  return mapped;
}

export async function createSubject(input: {
  code?: string | null;
  title: string;
  description?: string;
}): Promise<Subject> {
  const title = input.title.trim();
  const code = input.code?.trim().toUpperCase() || null;
  if (!title) throw new Error('Subject title is required.');

  if (!supabase || !isSupabaseConfigured) {
    const newSub: Subject = {
      id: generateUUID(),
      code,
      title,
      name: title,
      description: input.description?.trim() || undefined,
      created_at: new Date().toISOString(),
    };
    saveSubjects([...getStoredSubjects(), newSub]);
    return newSub;
  }

  const { data, error } = await supabase
    .from('subjects')
    .insert({
      code,
      title,
      name: title,
      description: input.description?.trim() || null,
    })
    .select()
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Could not create subject.');
  }
  return {
    id: data.id,
    code: data.code || null,
    title: data.title || data.name,
    name: data.title || data.name,
    description: data.description || undefined,
    created_at: data.created_at,
  };
}

export async function updateSubject(
  id: string,
  input: { code?: string | null; title: string; description?: string }
): Promise<Subject> {
  const title = input.title.trim();
  const code = input.code?.trim().toUpperCase() || null;
  if (!title) throw new Error('Subject title is required.');

  if (!supabase || !isSupabaseConfigured) {
    const next = getStoredSubjects().map(s =>
      s.id === id ? { ...s, code, title, name: title, description: input.description?.trim() || undefined } : s
    );
    saveSubjects(next);
    return next.find(s => s.id === id)!;
  }

  const { data, error } = await supabase
    .from('subjects')
    .update({
      code,
      title,
      name: title,
      description: input.description?.trim() || null,
    })
    .eq('id', id)
    .select()
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Could not update subject.');
  }
  return {
    id: data.id,
    code: data.code || null,
    title: data.title || data.name,
    name: data.title || data.name,
    description: data.description || undefined,
    created_at: data.created_at,
  };
}

export async function deleteSubject(id: string): Promise<void> {
  if (!supabase || !isSupabaseConfigured) {
    saveSubjects(getStoredSubjects().filter(s => s.id !== id));
    return;
  }

  const { error } = await supabase.from('subjects').delete().eq('id', id);
  if (error) {
    throw new Error(error.message);
  }
}

// ─── Rooms API ──────────────────────────────────────────────────────────────

export async function fetchRooms(): Promise<Room[]> {
  if (!supabase || !isSupabaseConfigured) return getStoredRooms();

  const { data, error } = await supabase
    .from('rooms')
    .select('*')
    .order('name');

  if (error) {
    throw new Error(`Could not load rooms: ${error.message}`);
  }
  return (data || []) as Room[];
}

export async function createRoom(input: {
  name: string;
  building: string;
  capacity: number;
}): Promise<Room> {
  const name = input.name.trim();
  const building = input.building.trim() || 'Main Campus';
  if (!name) throw new Error('Room name is required.');

  if (!supabase || !isSupabaseConfigured) {
    const newRoom: Room = {
      id: generateUUID(),
      name,
      building,
      capacity: input.capacity,
      created_at: new Date().toISOString(),
    };
    saveRooms([...getStoredRooms(), newRoom]);
    return newRoom;
  }

  const { data, error } = await supabase
    .from('rooms')
    .insert({ name, building, capacity: input.capacity })
    .select()
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Could not create room.');
  }
  return data as Room;
}

export async function updateRoom(
  id: string,
  input: { name: string; building: string; capacity: number }
): Promise<Room> {
  const name = input.name.trim();
  const building = input.building.trim() || 'Main Campus';
  if (!name) throw new Error('Room name is required.');

  if (!supabase || !isSupabaseConfigured) {
    const next = getStoredRooms().map(r =>
      r.id === id ? { ...r, name, building, capacity: input.capacity } : r
    );
    saveRooms(next);
    return next.find(r => r.id === id)!;
  }

  const { data, error } = await supabase
    .from('rooms')
    .update({ name, building, capacity: input.capacity })
    .eq('id', id)
    .select()
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Could not update room.');
  }
  return data as Room;
}

export async function deleteRoom(id: string): Promise<void> {
  if (!supabase || !isSupabaseConfigured) {
    saveRooms(getStoredRooms().filter(r => r.id !== id));
    return;
  }

  const { error } = await supabase.from('rooms').delete().eq('id', id);
  if (error) {
    throw new Error(error.message);
  }
}

// ─── Sections API ───────────────────────────────────────────────────────────

export async function fetchSections(): Promise<Section[]> {
  if (!supabase || !isSupabaseConfigured) {
    const frSecs = getStoredSections();
    return frSecs.map(fr => ({
      id: fr.id,
      grade_level: parseInt(fr.gradeLevel.replace('Grade ', ''), 10) || 10,
      name: fr.name,
      adviser_id: fr.teacherId || null,
      adviser_name: fr.teacherName !== 'Unassigned' ? fr.teacherName : '',
      created_at: new Date().toISOString(),
    }));
  }

  const { data, error } = await supabase
    .from('sections')
    .select('id, name, grade_level, adviser_id, school_year_id, track_strand_id, staff_profiles(full_name)')
    .order('grade_level')
    .order('name');

  if (error) {
    throw new Error(`Could not load sections: ${error.message}`);
  }

  return (data || []).map((r: any) => ({
    id: r.id,
    name: r.name,
    grade_level: r.grade_level,
    adviser_id: r.adviser_id,
    adviser_name: r.staff_profiles?.full_name || '',
    school_year_id: r.school_year_id || null,
    track_strand_id: r.track_strand_id || null,
    created_at: new Date().toISOString(),
  }));
}

export async function fetchSectionStudentCounts(): Promise<Record<string, number>> {
  if (!supabase || !isSupabaseConfigured) {
    const counts: Record<string, number> = {};
    for (const s of getStoredStudents()) {
      if (s.sectionId) counts[s.sectionId] = (counts[s.sectionId] || 0) + 1;
    }
    return counts;
  }

  const { data, error } = await supabase.from('students').select('section_id');
  if (error) {
    throw new Error(`Could not load section enrollment counts: ${error.message}`);
  }
  const counts: Record<string, number> = {};
  for (const row of data || []) {
    if (row.section_id) counts[row.section_id] = (counts[row.section_id] || 0) + 1;
  }
  return counts;
}

export async function createSection(input: {
  name: string;
  grade_level: number;
  adviser_id?: string | null;
  school_year_id?: string | null;
  track_strand_id?: string | null;
}): Promise<Section> {
  const name = input.name.trim();
  if (!name) throw new Error('Section name is required.');

  if (!supabase || !isSupabaseConfigured) {
    const newSec: Section = {
      id: generateUUID(),
      grade_level: input.grade_level,
      name,
      adviser_id: input.adviser_id || null,
      school_year_id: input.school_year_id || null,
      track_strand_id: input.track_strand_id || null,
      created_at: new Date().toISOString(),
    };
    const next = [...getStoredSections(), toFRSection(newSec)];
    saveStoredSections(next);
    return newSec;
  }

  let syId = input.school_year_id || null;
  if (!syId) {
    const activeSy = await fetchActiveSchoolYear();
    syId = activeSy?.id || null;
  }

  const { data, error } = await supabase
    .from('sections')
    .insert({
      name,
      grade_level: input.grade_level,
      adviser_id: input.adviser_id && isValidUUID(input.adviser_id) ? input.adviser_id : null,
      school_year_id: syId,
      track_strand_id: input.track_strand_id && isValidUUID(input.track_strand_id) ? input.track_strand_id : null,
    })
    .select('id, name, grade_level, adviser_id, school_year_id, track_strand_id, staff_profiles(full_name)')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Could not create section.');
  }
  const r = data as any;
  return {
    id: r.id,
    name: r.name,
    grade_level: r.grade_level,
    adviser_id: r.adviser_id,
    adviser_name: r.staff_profiles?.full_name || '',
    school_year_id: r.school_year_id || null,
    track_strand_id: r.track_strand_id || null,
    created_at: new Date().toISOString(),
  };
}

export async function updateSection(
  id: string,
  input: {
    name: string;
    grade_level: number;
    adviser_id?: string | null;
    school_year_id?: string | null;
    track_strand_id?: string | null;
  }
): Promise<Section> {
  const name = input.name.trim();
  if (!name) throw new Error('Section name is required.');

  if (!supabase || !isSupabaseConfigured) {
    const next = getStoredSections().map(s =>
      s.id === id ? { ...s, name, gradeLevel: `Grade ${input.grade_level}`, teacherId: input.adviser_id || '' } : s
    );
    saveStoredSections(next);
    return { id, name, grade_level: input.grade_level, adviser_id: input.adviser_id || null, created_at: '' };
  }

  const payload: Record<string, unknown> = {
    name,
    grade_level: input.grade_level,
  };
  if (input.adviser_id !== undefined) {
    payload.adviser_id = input.adviser_id && isValidUUID(input.adviser_id) ? input.adviser_id : null;
  }
  if (input.school_year_id !== undefined) {
    payload.school_year_id = input.school_year_id || null;
  }
  if (input.track_strand_id !== undefined) {
    payload.track_strand_id = input.track_strand_id || null;
  }

  const { data, error } = await supabase
    .from('sections')
    .update(payload)
    .eq('id', id)
    .select('id, name, grade_level, adviser_id, school_year_id, track_strand_id, staff_profiles(full_name)')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'Could not update section.');
  }
  const r = data as any;
  return {
    id: r.id,
    name: r.name,
    grade_level: r.grade_level,
    adviser_id: r.adviser_id,
    adviser_name: r.staff_profiles?.full_name || '',
    school_year_id: r.school_year_id || null,
    track_strand_id: r.track_strand_id || null,
    created_at: new Date().toISOString(),
  };
}

export async function deleteSection(id: string): Promise<void> {
  if (!supabase || !isSupabaseConfigured) {
    saveStoredSections(getStoredSections().filter(s => s.id !== id));
    return;
  }

  const { error } = await supabase.from('sections').delete().eq('id', id);
  if (error) {
    throw new Error(error.message);
  }
}

// ─── Section Subjects (Rule A: Many-to-Many) ────────────────────────────────

export async function fetchAllSectionSubjects(): Promise<SectionSubject[]> {
  if (!supabase || !isSupabaseConfigured) return getLocalSectionSubjects();

  const { data, error } = await supabase
    .from('section_subjects')
    .select('*, subjects(*)');

  if (error) {
    throw new Error(`Could not load section subjects: ${error.message}`);
  }
  return (data || []).map((r: any) => ({
    id: r.id,
    section_id: r.section_id,
    subject_id: r.subject_id,
    created_at: r.created_at,
    subject: r.subjects,
  }));
}

export async function fetchSectionSubjects(sectionId: string): Promise<SectionSubject[]> {
  if (!supabase || !isSupabaseConfigured || !isValidUUID(sectionId)) {
    return getLocalSectionSubjects().filter(ss => ss.section_id === sectionId);
  }

  const { data, error } = await supabase
    .from('section_subjects')
    .select('*, subjects(*)')
    .eq('section_id', sectionId);

  if (error) {
    throw new Error(`Could not load subjects for section: ${error.message}`);
  }
  return (data || []).map((r: any) => ({
    id: r.id,
    section_id: r.section_id,
    subject_id: r.subject_id,
    created_at: r.created_at,
    subject: r.subjects,
  }));
}

export async function assignSubjectToSection(sectionId: string, subjectId: string): Promise<void> {
  if (!supabase || !isSupabaseConfigured) {
    const local = getLocalSectionSubjects();
    if (!local.some(ss => ss.section_id === sectionId && ss.subject_id === subjectId)) {
      saveLocalSectionSubjects([
        ...local,
        { id: generateUUID(), section_id: sectionId, subject_id: subjectId, created_at: new Date().toISOString() },
      ]);
    }
    return;
  }

  if (!isValidUUID(sectionId) || !isValidUUID(subjectId)) {
    throw new Error('Valid section and subject IDs are required.');
  }

  const { error } = await supabase
    .from('section_subjects')
    .upsert({ section_id: sectionId, subject_id: subjectId }, { onConflict: 'section_id,subject_id' });

  if (error) {
    throw new Error(`Could not assign subject to section: ${error.message}`);
  }
}

export async function removeSubjectFromSection(sectionId: string, subjectId: string): Promise<void> {
  if (!supabase || !isSupabaseConfigured) {
    const current = await fetchSectionSubjects(sectionId);
    if (current.length <= 1) {
      const enrolledInSec = getStoredStudents().filter((s: { sectionId?: string }) => s.sectionId === sectionId).length;
      if (enrolledInSec > 0) {
        throw new Error(`Cannot remove the last subject from this section because ${enrolledInSec} student(s) are currently enrolled (Rule B).`);
      }
    }
    saveLocalSectionSubjects(
      getLocalSectionSubjects().filter(ss => !(ss.section_id === sectionId && ss.subject_id === subjectId))
    );
    return;
  }

  const { error } = await supabase
    .from('section_subjects')
    .delete()
    .eq('section_id', sectionId)
    .eq('subject_id', subjectId);

  if (error) {
    throw new Error(error.message);
  }
}

// ─── One-Time LocalStorage → Supabase Import (Preview First) ──────────────────

export interface LocalAcademicsImportPreview {
  alreadyImported: boolean;
  hasLocalData: boolean;
  rooms: { total: number; toCreate: Room[]; matched: number };
  subjects: { total: number; toCreate: Subject[]; matched: number };
  sections: {
    total: number;
    toCreate: Array<{ local: Section; preserveAdviserId: string | null }>;
    matched: Array<{ local: Section; dbSection: Section; preserveAdviser: boolean }>;
  };
  links: {
    total: number;
    toCreate: Array<{ sectionName: string; subjectTitle: string; localSectionId: string; localSubjectId: string }>;
    matched: number;
  };
}

export function isLocalAcademicsImported(): boolean {
  try {
    return Boolean(localStorage.getItem(LS_ACADEMICS_IMPORTED));
  } catch {
    return false;
  }
}

export async function previewLocalAcademicsImport(): Promise<LocalAcademicsImportPreview> {
  if (!supabase || !isSupabaseConfigured) {
    throw new Error('Supabase must be configured to preview or import local academic data.');
  }

  const localRooms = getStoredRooms();
  const localSubjects = getStoredSubjects();
  const localSections: Section[] = getStoredSections().map(fr => ({
    id: fr.id,
    name: fr.name,
    grade_level: parseInt(fr.gradeLevel.replace('Grade ', ''), 10) || 10,
    adviser_id: fr.teacherId || null,
    adviser_name: fr.teacherName !== 'Unassigned' ? fr.teacherName : undefined,
    created_at: new Date().toISOString(),
  }));
  const localLinks = getLocalSectionSubjects();

  const [dbRooms, dbSubjects, dbSections, dbLinks] = await Promise.all([
    fetchRooms(),
    fetchSubjects(),
    fetchSections(),
    fetchAllSectionSubjects(),
  ]);

  const roomsToCreate = localRooms.filter(lr =>
    !dbRooms.some(
      dr =>
        dr.id === lr.id ||
        (dr.name.trim().toLowerCase() === lr.name.trim().toLowerCase() &&
          (dr.building || '').trim().toLowerCase() === (lr.building || '').trim().toLowerCase())
    )
  );

  const subjectsToCreate = localSubjects.filter(ls =>
    !dbSubjects.some(
      ds =>
        ds.id === ls.id ||
        ds.title.trim().toLowerCase() === ls.title.trim().toLowerCase() ||
        (ls.code && ds.code && ds.code.trim().toLowerCase() === ls.code.trim().toLowerCase())
    )
  );

  const sectionsToCreate: LocalAcademicsImportPreview['sections']['toCreate'] = [];
  const sectionsMatched: LocalAcademicsImportPreview['sections']['matched'] = [];

  for (const lsec of localSections) {
    const match = dbSections.find(
      ds =>
        ds.id === lsec.id ||
        (ds.grade_level === lsec.grade_level &&
          ds.name.trim().toLowerCase() === lsec.name.trim().toLowerCase())
    );
    if (match) {
      sectionsMatched.push({
        local: lsec,
        dbSection: match,
        preserveAdviser: Boolean(match.adviser_id || (lsec.adviser_id && isValidUUID(lsec.adviser_id))),
      });
    } else {
      sectionsToCreate.push({
        local: lsec,
        preserveAdviserId: lsec.adviser_id && isValidUUID(lsec.adviser_id) ? lsec.adviser_id : null,
      });
    }
  }

  const linksToCreate: LocalAcademicsImportPreview['links']['toCreate'] = [];
  let linksMatched = 0;

  for (const link of localLinks) {
    const lsec = localSections.find(s => s.id === link.section_id);
    const lsub = localSubjects.find(s => s.id === link.subject_id);
    const resolvedSec = lsec
      ? dbSections.find(
          ds =>
            ds.id === lsec.id ||
            (ds.grade_level === lsec.grade_level &&
              ds.name.trim().toLowerCase() === lsec.name.trim().toLowerCase())
        )
      : dbSections.find(ds => ds.id === link.section_id);
    const resolvedSub = lsub
      ? dbSubjects.find(
          ds =>
            ds.id === lsub.id ||
            ds.title.trim().toLowerCase() === lsub.title.trim().toLowerCase() ||
            (lsub.code && ds.code && ds.code.trim().toLowerCase() === lsub.code.trim().toLowerCase())
        )
      : dbSubjects.find(ds => ds.id === link.subject_id);

    if (
      resolvedSec &&
      resolvedSub &&
      dbLinks.some(dl => dl.section_id === resolvedSec.id && dl.subject_id === resolvedSub.id)
    ) {
      linksMatched++;
    } else {
      linksToCreate.push({
        sectionName: lsec?.name || link.section_id,
        subjectTitle: lsub?.title || link.subject_id,
        localSectionId: link.section_id,
        localSubjectId: link.subject_id,
      });
    }
  }

  const hasLocalData =
    localRooms.length > 0 || localSubjects.length > 0 || localSections.length > 0 || localLinks.length > 0;

  return {
    alreadyImported: isLocalAcademicsImported(),
    hasLocalData,
    rooms: { total: localRooms.length, toCreate: roomsToCreate, matched: localRooms.length - roomsToCreate.length },
    subjects: {
      total: localSubjects.length,
      toCreate: subjectsToCreate,
      matched: localSubjects.length - subjectsToCreate.length,
    },
    sections: {
      total: localSections.length,
      toCreate: sectionsToCreate,
      matched: sectionsMatched,
    },
    links: {
      total: localLinks.length,
      toCreate: linksToCreate,
      matched: linksMatched,
    },
  };
}

export async function executeLocalAcademicsImport(): Promise<{
  createdRooms: number;
  createdSubjects: number;
  createdSections: number;
  createdLinks: number;
}> {
  if (!supabase || !isSupabaseConfigured) {
    throw new Error('Supabase must be configured to import local academic data.');
  }

  const preview = await previewLocalAcademicsImport();
  const activeSy = await fetchActiveSchoolYear();

  // 1. Rooms
  let createdRooms = 0;
  for (const r of preview.rooms.toCreate) {
    await createRoom({ name: r.name, building: r.building || 'Main Campus', capacity: r.capacity || 40 });
    createdRooms++;
  }

  // 2. Subjects
  let createdSubjects = 0;
  for (const s of preview.subjects.toCreate) {
    await createSubject({ code: s.code, title: s.title, description: s.description });
    createdSubjects++;
  }

  // 3. Sections (match existing DB sections & keep advisers)
  let createdSections = 0;
  for (const item of preview.sections.toCreate) {
    await createSection({
      name: item.local.name,
      grade_level: item.local.grade_level,
      adviser_id: item.preserveAdviserId,
      school_year_id: activeSy?.id || null,
    });
    createdSections++;
  }

  for (const matched of preview.sections.matched) {
    if (!matched.dbSection.adviser_id && matched.local.adviser_id && isValidUUID(matched.local.adviser_id)) {
      await updateSection(matched.dbSection.id, {
        name: matched.dbSection.name,
        grade_level: matched.dbSection.grade_level,
        adviser_id: matched.local.adviser_id,
      });
    }
  }

  // 4. Re-fetch DB subjects & sections to resolve exact UUIDs for section_subjects links
  const [dbSubjects, dbSections] = await Promise.all([fetchSubjects(), fetchSections()]);
  const localSections: Section[] = getStoredSections().map(fr => ({
    id: fr.id,
    name: fr.name,
    grade_level: parseInt(fr.gradeLevel.replace('Grade ', ''), 10) || 10,
    adviser_id: fr.teacherId || null,
    created_at: new Date().toISOString(),
  }));
  const localSubjects = getStoredSubjects();

  let createdLinks = 0;
  for (const link of preview.links.toCreate) {
    const lsec = localSections.find(s => s.id === link.localSectionId);
    const lsub = localSubjects.find(s => s.id === link.localSubjectId);

    const dbSec = lsec
      ? dbSections.find(
          ds =>
            ds.id === lsec.id ||
            (ds.grade_level === lsec.grade_level &&
              ds.name.trim().toLowerCase() === lsec.name.trim().toLowerCase())
        )
      : dbSections.find(ds => ds.id === link.localSectionId);

    const dbSub = lsub
      ? dbSubjects.find(
          ds =>
            ds.id === lsub.id ||
            ds.title.trim().toLowerCase() === lsub.title.trim().toLowerCase() ||
            (lsub.code && ds.code && ds.code.trim().toLowerCase() === lsub.code.trim().toLowerCase())
        )
      : dbSubjects.find(ds => ds.id === link.localSubjectId);

    if (dbSec && dbSub) {
      await assignSubjectToSection(dbSec.id, dbSub.id);
      createdLinks++;
    }
  }

  // Mark done ONLY after every step above succeeded without throwing
  try {
    localStorage.setItem(LS_ACADEMICS_IMPORTED, new Date().toISOString());
  } catch {}

  return { createdRooms, createdSubjects, createdSections, createdLinks };
}

// ─── Rule B Section Lock Checker ────────────────────────────────────────────

async function checkSectionLockedAsync(sectionId: string): Promise<{ locked: boolean; studentCount: number; reason?: string }> {
  if (!supabase || !isSupabaseConfigured || !isValidUUID(sectionId)) {
    const count = getStoredStudents().filter((s: { sectionId?: string }) => s.sectionId === sectionId).length;
    return count > 0
      ? {
          locked: true,
          studentCount: count,
          reason: `Locked with ${count} enrolled student(s). Grade level, track/strand, and school year cannot be modified, and deletion is blocked (Rule B).`,
        }
      : { locked: false, studentCount: 0 };
  }

  const { count: cloudCount, error } = await supabase
    .from('students')
    .select('id', { count: 'exact', head: true })
    .eq('section_id', sectionId);

  if (error) {
    throw new Error(`Could not check section lock status: ${error.message}`);
  }

  if ((cloudCount || 0) > 0) {
    return {
      locked: true,
      studentCount: cloudCount || 0,
      reason: `Locked with ${cloudCount} enrolled student(s) in cloud database (Rule B).`,
    };
  }
  return { locked: false, studentCount: 0 };
}

export function isSectionLocked(count: number): boolean;
export function isSectionLocked(sectionId: string): Promise<{ locked: boolean; studentCount: number; reason?: string }>;
export function isSectionLocked(
  input: string | number
): boolean | Promise<{ locked: boolean; studentCount: number; reason?: string }> {
  if (typeof input === 'number') {
    return input > 0;
  }
  return checkSectionLockedAsync(input);
}
