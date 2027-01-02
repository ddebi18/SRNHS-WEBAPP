import { Student, Section, FaceRegistrationPayload, FaceRegistrationResult } from './types';
import { UserRole } from '@/types/domain.types';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { FACE_DESCRIPTOR_VERSION } from '@/features/attendance/lib/faceNetMatcher';

const LOCAL_STORAGE_KEY_STUDENTS = 'srnhs_face_registration_students_v1';
const LOCAL_STORAGE_KEY_SECTIONS = 'srnhs_face_registration_sections_v1';
const SUPABASE_STUDENT_SELECT_BASE = 'id, lrn, first_name, last_name, grade_level, section_id, photo_urls, parent_consent, created_at, student_guardians(id, name, relationship, phone_number, is_primary)';
const SUPABASE_STUDENT_SELECT_WITH_FACE = `${SUPABASE_STUDENT_SELECT_BASE}, face_descriptors, face_descriptor_version`;

export function isValidUUID(id?: string | null): boolean {
  if (!id || typeof id !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.trim());
}

export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

const DB_NAME = 'srnhs_face_biometrics_db_v1';
const DB_VERSION = 1;
const STORE_NAME = 'face_photos';

function openFaceDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'studentId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function savePhotosToDb(studentId: string, photos: { front?: string; left?: string; right?: string }): Promise<void> {
  try {
    const db = await openFaceDb();
    if (!db) return;
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put({ studentId, photos, updatedAt: new Date().toISOString() });
  } catch (e) {
    console.warn('IndexedDB photo save note:', e);
  }
}

export async function getPhotosFromDb(studentId: string): Promise<{ front?: string; left?: string; right?: string } | null> {
  try {
    const db = await openFaceDb();
    if (!db) return null;
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(studentId);
    return new Promise(resolve => {
      req.onsuccess = () => resolve(req.result ? req.result.photos : null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

// Convert and optimize image blob to high-fidelity JPEG data URL for robust face descriptor extraction
async function resizeBlobToDataUrl(blob: Blob, maxDim = 720): Promise<string> {
  return new Promise(resolve => {
    try {
      const img = new Image();
      const url = URL.createObjectURL(blob);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const canvas = document.createElement('canvas');
        let w = img.width || 720;
        let h = img.height || 720;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.88));
        } else {
          resolve('');
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve('');
      };
      img.src = url;
    } catch {
      resolve('');
    }
  });
}

const CANDIDATE_STUDENT_KEYS = [
  'srnhs_face_registration_students_v1',
  'srnhs_face_registration_students',
  'srnhs_students',
  'srnhs_students_v1',
  'students',
];

function clearStoredStudentKeys(): void {
  for (const key of CANDIDATE_STUDENT_KEYS) {
    try { localStorage.removeItem(key); } catch { }
    try { sessionStorage.removeItem(key); } catch { }
  }
}

export function getStoredStudents(): Student[] {
  try {
    for (const key of CANDIDATE_STUDENT_KEYS) {
      const raw =
        localStorage.getItem(key) ||
        (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null);
      if (raw) {
        const parsed: Student[] = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Only filter out the specific legacy dummy IDs (std-10x, std-20x, std-30x)
          const realStudents = parsed.filter(
            s =>
              s &&
              s.name &&
              !s.id?.startsWith('std-10') &&
              !s.id?.startsWith('std-20') &&
              !s.id?.startsWith('std-30')
          );
          if (realStudents.length > 0) {
            let changed = false;
            const cleaned = realStudents.map(s => {
              let stuId = s.id;
              if (!isValidUUID(stuId)) {
                stuId = generateUUID();
                changed = true;
                if (s.id) {
                  getPhotosFromDb(s.id).then(photos => {
                    if (photos) savePhotosToDb(stuId, photos);
                  });
                }
              }
              return {
                ...s,
                id: stuId,
              };
            });

            if (changed || key !== LOCAL_STORAGE_KEY_STUDENTS) {
              try { localStorage.setItem(LOCAL_STORAGE_KEY_STUDENTS, JSON.stringify(cleaned)); } catch { }
            }
            return cleaned;
          }
        }
      }
    }
  } catch (e) { }
  return [];
}

export async function fetchRegisteredStudents(): Promise<Student[]> {
  let students = getStoredStudents();

  // Supabase is authoritative for enrollment. Local storage may contain a
  // deleted student from an older device, so never use it to rebuild the
  // current roster when the cloud roster is available.
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('students')
      .select(SUPABASE_STUDENT_SELECT_WITH_FACE)
      .order('last_name');

    if (!error && data) {
      const sections = getStoredSections();
      const localById = new Map(students.map(student => [student.id, student]));
      students = data.map(row => {
        const cloudStudent = dbRowToStudent(row, sections);
        const localStudent = localById.get(cloudStudent.id);
        const localHasFaceRecord = Boolean(
          localStudent?.photoUrl ||
          localStudent?.registeredPhotos?.front ||
          (localStudent?.faceDescriptors && localStudent.faceDescriptors.length > 0)
        );
        return {
          ...cloudStudent,
          faceRegistrationStatus: cloudStudent.faceRegistrationStatus === 'registered' || localHasFaceRecord
            ? 'registered' as const
            : cloudStudent.faceRegistrationStatus,
          photoUrl: cloudStudent.photoUrl || localStudent?.photoUrl,
          registeredPhotos: cloudStudent.registeredPhotos || localStudent?.registeredPhotos,
          lastRegisteredAt: localStudent?.lastRegisteredAt,
          faceDescriptors: cloudStudent.faceDescriptors || localStudent?.faceDescriptors,
          faceDescriptorVersion: cloudStudent.faceDescriptorVersion || localStudent?.faceDescriptorVersion,
          guardianName: localStudent?.guardianName,
          guardianPhone: localStudent?.guardianPhone,
        };
      });
      saveStoredStudents(students);
    } else if (error) {
      // Some local/sandbox databases do not have the optional face descriptor columns yet.
      // Fall back to the base student schema and keep using the local browser store.
      const fallback = await supabase
        .from('students')
        .select(SUPABASE_STUDENT_SELECT_BASE)
        .order('last_name');

      if (!fallback.error && fallback.data) {
        const sections = getStoredSections();
        const localById = new Map(students.map(student => [student.id, student]));
        students = fallback.data.map(row => {
          const cloudStudent = dbRowToStudent(row, sections);
          const localStudent = localById.get(cloudStudent.id);
          const localHasFaceRecord = Boolean(
            localStudent?.photoUrl ||
            localStudent?.registeredPhotos?.front ||
            (localStudent?.faceDescriptors && localStudent.faceDescriptors.length > 0)
          );
          return {
            ...cloudStudent,
            faceRegistrationStatus: cloudStudent.faceRegistrationStatus === 'registered' || localHasFaceRecord
              ? 'registered' as const
              : cloudStudent.faceRegistrationStatus,
            photoUrl: cloudStudent.photoUrl || localStudent?.photoUrl,
            registeredPhotos: cloudStudent.registeredPhotos || localStudent?.registeredPhotos,
            lastRegisteredAt: localStudent?.lastRegisteredAt,
            faceDescriptors: localStudent?.faceDescriptors,
            faceDescriptorVersion: localStudent?.faceDescriptorVersion,
            guardianName: localStudent?.guardianName,
            guardianPhone: localStudent?.guardianPhone,
          };
        });
        saveStoredStudents(students);
      } else {
        console.warn('[Supabase] Registered student fetch note:', error.message || fallback.error?.message);
      }
    }
  }

  // Hydrate all registered students with high-res photos from IndexedDB
  const hydrated = await Promise.all(
    students.map(async s => {
      const primaryPhoto = s.registeredPhotos?.front || s.photoUrl;
      if (s.faceRegistrationStatus === 'registered' || primaryPhoto) {
        const dbPhotos = await getPhotosFromDb(s.id);
        if (dbPhotos && dbPhotos.front) {
          return {
            ...s,
            faceRegistrationStatus: 'registered' as const,
            photoUrl: dbPhotos.front,
            registeredPhotos: {
              front: dbPhotos.front,
              left: dbPhotos.left || dbPhotos.front,
              right: dbPhotos.right || dbPhotos.front,
            },
          };
        }

        // For mock/seed students, ensure left/right are strictly that student's own photo
        return {
          ...s,
          photoUrl: primaryPhoto,
          registeredPhotos: primaryPhoto ? {
            front: primaryPhoto,
            left: s.registeredPhotos?.left?.startsWith('data:') ? s.registeredPhotos.left : primaryPhoto,
            right: s.registeredPhotos?.right?.startsWith('data:') ? s.registeredPhotos.right : primaryPhoto,
          } : undefined,
        };
      }
      return s;
    })
  );

  return hydrated.filter(student => (
    student.faceRegistrationStatus === 'registered' && Boolean(student.registeredPhotos?.front || student.photoUrl)
  ));
}

export function saveStoredStudents(students: Student[]): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY_STUDENTS, JSON.stringify(students));
  } catch (err) {
    console.warn('LocalStorage quota warning, using memory/IndexedDB store:', err);
  }
}

// ── Local-only student isolation (logout/role change safety) ──────────

const KEPT_STUDENTS_KEY_PREFIX = 'srnhs_face_registration_students_v1_kept_';

function keptStudentsKey(userId: string): string {
  return `${KEPT_STUDENTS_KEY_PREFIX}${userId}`;
}

/**
 * Detect students that exist only in localStorage (not in Supabase),
 * tag them with the owner's user ID, store them separately, and clear
 * the main student list. Returns the kept students (for logging/notice).
 * Never deletes local-only data — just moves it to a per-user key so a
 * different user on the same browser cannot read it.
 */
export async function isolateLocalOnlyStudents(userId: string): Promise<Student[]> {
  const localStudents = getStoredStudents();
  if (localStudents.length === 0) {
    clearStoredStudentKeys();
    return [];
  }

  let cloudStudentIds = new Set<string>();
  if (isSupabaseConfigured && supabase) {
    try {
      const { data, error } = await supabase
        .from('students')
        .select('id');
      if (!error && data) {
        cloudStudentIds = new Set(data.map(r => r.id));
      }
    } catch { }
  }

  const localOnly = localStudents.filter(l => !cloudStudentIds.has(l.id));
  const syncedIds = localStudents.filter(l => cloudStudentIds.has(l.id)).map(l => l.id);

  if (localOnly.length > 0) {
    const tagged = localOnly.map(s => ({
      ...s,
      __keptBy: userId,
      __keptAt: new Date().toISOString(),
    }));
    try {
      localStorage.setItem(keptStudentsKey(userId), JSON.stringify(tagged));
    } catch { }

    clearStoredStudentKeys();

    // Clear face_photos for synced students only (keep local-only photos)
    await clearFacePhotosForStudentIds(syncedIds);
    return tagged;
  }

  // No local-only students: clear everything student-related
  clearStoredStudentKeys();
  await clearFacePhotosForStudentIds(localStudents.map(l => l.id));
  return [];
}

/**
 * Clear face_photos IndexedDB entries for the given student IDs.
 */
export async function clearFacePhotosForStudentIds(studentIds: string[]): Promise<void> {
  if (studentIds.length === 0) return;
  const db = await openFaceDb();
  if (!db) return;
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  for (const id of studentIds) {
    try { store.delete(id); } catch { }
  }
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

/**
 * Clear the unknown_captures IndexedDB store (used only on non-admin sign-in).
 */
export async function clearUnknownCapturesStore(): Promise<void> {
  const db = await openFaceDb();
  if (!db) return;
  if (!db.objectStoreNames.contains('unknown_captures')) return;
  const tx = db.transaction('unknown_captures', 'readwrite');
  const store = tx.objectStore('unknown_captures');
  store.clear();
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

/**
 * Retry pushing kept local-only students to Supabase on login.
 * Returns the students that were successfully pushed.
 */
export async function retryKeptStudents(userId: string, role: UserRole): Promise<Student[]> {
  if (role !== 'admin' || !isSupabaseConfigured || !supabase) return [];

  const key = keptStudentsKey(userId);
  const raw = localStorage.getItem(key);
  if (!raw) return [];
  let kept: Student[];
  try { kept = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(kept) || kept.length === 0) return [];

  const successfullyPushed: Student[] = [];
  for (const student of kept) {
    try {
      const nameParts = student.name.trim().split(/\s+/);
      const firstName = nameParts.slice(0, -1).join(' ') || nameParts[0] || 'Student';
      const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : '';
      const gradeLevelNum = student.sectionName === 'Grade 12' ? 12
        : student.sectionName === 'Grade 11' ? 11
          : student.sectionName === 'Grade 10' ? 10
            : 10;

      const photoUrls: string[] = [];
      if (student.registeredPhotos?.front) photoUrls.push(student.registeredPhotos.front);
      else if (student.photoUrl) photoUrls.push(student.photoUrl);
      if (student.registeredPhotos?.left) photoUrls.push(student.registeredPhotos.left);
      if (student.registeredPhotos?.right) photoUrls.push(student.registeredPhotos.right);

      const { data: inserted, error: insertErr } = await supabase
        .from('students')
        .upsert({
          id: student.id,
          lrn: student.studentNumber,
          first_name: firstName,
          last_name: lastName,
          gender: 'Not Specified',
          grade_level: gradeLevelNum,
          section_id: student.sectionId,
          parent_consent: true,
          consent_date: new Date().toISOString().split('T')[0],
          photo_urls: photoUrls,
        }, { onConflict: 'id' }).select().single();

      if (!insertErr && inserted) {
        successfullyPushed.push(student);
      } else {
        console.warn('[Auth] Kept student sync failed; record retained for retry.', insertErr?.message);
      }
    } catch (error) {
      console.warn('[Auth] Kept student sync failed; record retained for retry.', error);
    }
  }

  if (successfullyPushed.length > 0) {
    const pushedIds = new Set(successfullyPushed.map(student => student.id));
    const remaining = kept.filter(student => !pushedIds.has(student.id));
    if (remaining.length > 0) {
      localStorage.setItem(key, JSON.stringify(remaining));
    } else {
      localStorage.removeItem(key);
    }
  }

  return successfullyPushed;
}

// ── Helpers: map between Supabase DB schema and app Student/Section types ────

function dbRowToStudent(row: any, sections: Section[]): Student {
  const sec = sections.find(s => s.id === row.section_id);
  const firstName = row.first_name || '';
  const lastName = row.last_name || '';
  const fullName = [firstName, lastName].filter(Boolean).join(' ') || 'Unknown Student';

  const photos = Array.isArray(row.photo_urls)
    ? row.photo_urls
    : (typeof row.photo_urls === 'string' && row.photo_urls ? [row.photo_urls] : []);
  const frontPhoto = photos[0] || undefined;
  const leftPhoto = photos[1] || undefined;
  const rightPhoto = photos[2] || undefined;
  const hasPhotos = photos.length > 0;

  // Guardian from joined student_guardians (primary first, then any)
  const guardianRows: any[] = Array.isArray(row.student_guardians) ? row.student_guardians : [];
  const primaryG = guardianRows.find(g => g.is_primary) || guardianRows[0];

  return {
    id: row.id,
    name: fullName,
    studentNumber: row.lrn || '',
    sectionId: row.section_id || '',
    sectionName: sec?.name || '',
    faceRegistrationStatus: hasPhotos ? 'registered' : 'unregistered',
    photoUrl: frontPhoto,
    registeredPhotos: hasPhotos ? {
      front: frontPhoto,
      left: leftPhoto,
      right: rightPhoto,
    } : undefined,
    guardianName: primaryG?.name || undefined,
    guardianPhone: primaryG?.phone_number || undefined,
    faceDescriptors: Array.isArray(row.face_descriptors) ? row.face_descriptors : undefined,
    faceDescriptorVersion: row.face_descriptor_version || undefined,
  };
}

function dbRowToSection(row: any): Section {
  const gradeLevel = row.grade_level ? `Grade ${row.grade_level}` : 'Grade 10';
  // staff_profiles is joined only when the authenticated user has SELECT access
  const profile = row.staff_profiles;
  const teacherName = profile?.full_name || undefined;
  return {
    id: row.id,
    name: row.name || '',
    gradeLevel,
    teacherId: row.adviser_id || '',
    teacherName,
    totalStudents: 0,
    registeredStudents: 0,
  };
}

/**
 * Pull students and sections from Supabase and populate localStorage.
 * Call this on app startup — any device will then see up-to-date data.
 * Returns how many records were synced, or null if Supabase is not reachable.
 */
export async function syncFromSupabase(): Promise<{ students: number; sections: number } | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  try {
    // 1. Fetch sections from Supabase (join adviser profile for name display)
    const { data: sectionRows, error: secErr } = await supabase
      .from('sections')
      .select('id, name, grade_level, adviser_id, staff_profiles(id, full_name, email)')
      .order('grade_level');

    if (secErr) {
      console.warn('[Supabase] Sections fetch note:', secErr.message);
    }

    const dbSections: Section[] = (sectionRows || []).map((row: any) => ({
      id: row.id,
      name: row.name,
      grade_level: row.grade_level,
      gradeLevel: `Grade ${row.grade_level}`,
      teacherId: row.adviser_id || '',
      adviser_id: row.adviser_id || null,
      adviser_name: row.staff_profiles?.full_name || row.staff_profiles?.email || undefined,
    }));

    // Cloud sections are authoritative; never push stale local sections back to cloud.
    const mergedSections = dbSections;
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_SECTIONS, JSON.stringify(mergedSections));
    } catch { }

    // 2. Fetch students from Supabase (use scoped RPC for face descriptors; fall back to base columns)
    let studentRows: any[] | null = null;
    let stuErr: { message: string } | null = null;

    if (typeof (supabase as any).rpc === 'function') {
      const rpcRes = await (supabase as any).rpc('get_face_matching_gallery', { p_section_id: null });
      if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        studentRows = rpcRes.data;
      } else {
        stuErr = rpcRes.error;
      }
    }

    if (!studentRows) {
      const fallbackRes = await supabase
        .from('students')
        .select(SUPABASE_STUDENT_SELECT_BASE)
        .order('last_name');
      studentRows = fallbackRes.data;
      stuErr = fallbackRes.error;
    }

    if (stuErr) {
      console.warn('[Supabase] Students fetch note:', stuErr.message);
    }

    const dbStudents: Student[] = (studentRows || []).map(r => dbRowToStudent(r, mergedSections));
    // The cloud roster is authoritative. Do not merge or push stale local
    // students, otherwise a deletion on one device can be resurrected by
    // another device during startup.
    const mergedStudents = dbStudents;
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_STUDENTS, JSON.stringify(mergedStudents));
    } catch { }

    // Notify all components to re-render with fresh data
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new CustomEvent('srnhs_storage_sync'));

    return {
      students: mergedStudents.length,
      sections: mergedSections.length,
    };
  } catch (err) {
    console.warn('[Supabase] Sync failed, using local data:', err);
    return null;
  }
}

export async function deleteStudent(studentId: string): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    const { error } = await supabase.from('students').delete().eq('id', studentId);
    if (error) {
      console.error('[Supabase] Delete student failed:', error.message);
      throw new Error(`Student was not deleted from Supabase: ${error.message}`);
    }
  }

  const students = getStoredStudents().filter(s => s.id !== studentId);
  saveStoredStudents(students);

  try {
    const db = await openFaceDb();
    if (db) {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(studentId);
    }
  } catch { }
}

export async function addNewStudent(studentData: {
  id?: string;
  name: string;
  studentNumber: string; // LRN
  sectionId: string;
  sectionName?: string;
  guardianName?: string;
  guardianPhone?: string;
  photoUrl?: string;
}): Promise<Student> {
  const students = getStoredStudents();
  const sections = getStoredSections();
  const section = sections.find(s => s.id === studentData.sectionId);

  const cleanLrn = studentData.studentNumber.trim();
  const existingIndex = students.findIndex(s => s.studentNumber === cleanLrn);

  // Ensure student ID is a valid UUID
  const studentId = (studentData.id && isValidUUID(studentData.id))
    ? studentData.id
    : (existingIndex >= 0 && isValidUUID(students[existingIndex]!.id)
      ? students[existingIndex]!.id
      : generateUUID());

  // Ensure section ID is a valid UUID
  let finalSectionId = studentData.sectionId;
  if (!isValidUUID(finalSectionId)) {
    if (section && isValidUUID(section.id)) {
      finalSectionId = section.id;
    } else if (sections.length > 0 && sections[0] && isValidUUID(sections[0].id)) {
      finalSectionId = sections[0].id;
    }
  }

  const student: Student = {
    id: studentId,
    name: studentData.name.trim(),
    studentNumber: cleanLrn,
    sectionId: finalSectionId,
    sectionName: studentData.sectionName || section?.name || '',
    faceRegistrationStatus: existingIndex >= 0 ? students[existingIndex]!.faceRegistrationStatus : 'unregistered',
    lastRegisteredAt: existingIndex >= 0 ? students[existingIndex]!.lastRegisteredAt : undefined,
    photoUrl: studentData.photoUrl || (existingIndex >= 0 ? students[existingIndex]!.photoUrl : undefined),
    registeredPhotos: existingIndex >= 0 ? students[existingIndex]!.registeredPhotos : undefined,
    guardianName: studentData.guardianName?.trim() || undefined,
    guardianPhone: studentData.guardianPhone?.trim() || undefined,
  };

  if (existingIndex >= 0) {
    students[existingIndex] = student;
  } else {
    students.push(student);
  }

  saveStoredStudents(students);

  // If Supabase is configured, upsert (insert or update) the student record
  if (isSupabaseConfigured && supabase) {
    try {
      const nameParts = student.name.trim().split(/\s+/);
      const firstName = nameParts.slice(0, -1).join(' ') || nameParts[0] || 'Student';
      const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : '';
      const gradeLevelNum = section?.gradeLevel === 'Grade 12' ? 12
        : section?.gradeLevel === 'Grade 11' ? 11
          : section?.gradeLevel === 'Grade 10' ? 10
            : 10;

      // Ensure section exists in Supabase first to satisfy foreign key
      if (section && isValidUUID(section.id)) {
        await supabase.from('sections').upsert({
          id: section.id,
          name: section.name,
          grade_level: gradeLevelNum,
          adviser_id: (section.teacherId && isValidUUID(section.teacherId)) ? section.teacherId : null,
        }, { onConflict: 'id' });
      }

      const photoUrls: string[] = [];
      if (student.registeredPhotos?.front) photoUrls.push(student.registeredPhotos.front);
      else if (student.photoUrl) photoUrls.push(student.photoUrl);
      if (student.registeredPhotos?.left) photoUrls.push(student.registeredPhotos.left);
      if (student.registeredPhotos?.right) photoUrls.push(student.registeredPhotos.right);

      const { data: inserted, error: insertErr } = await supabase.from('students').upsert({
        id: student.id,
        lrn: student.studentNumber,
        first_name: firstName,
        last_name: lastName,
        gender: 'Not Specified',
        grade_level: gradeLevelNum,
        section_id: student.sectionId,
        parent_consent: true,
        consent_date: new Date().toISOString().split('T')[0],
        photo_urls: photoUrls,
      }, { onConflict: 'id' }).select().single();

      if (insertErr) {
        console.warn('Supabase student upsert warning:', insertErr.message);
      } else {
        console.log(`[Supabase] ✓ Student ${student.name} saved to database`);
      }

      if (inserted && (student.guardianName || student.guardianPhone)) {
        const { data: existingG } = await supabase
          .from('student_guardians')
          .select('id')
          .eq('student_id', inserted.id)
          .limit(1);

        const firstG = existingG && existingG[0];
        if (firstG) {
          await supabase.from('student_guardians').update({
            name: student.guardianName || 'Guardian',
            relationship: 'Guardian',
            phone_number: student.guardianPhone,
            is_primary: true,
          }).eq('id', firstG.id);
        } else {
          await supabase.from('student_guardians').insert({
            student_id: inserted.id,
            name: student.guardianName || 'Guardian',
            relationship: 'Guardian',
            phone_number: student.guardianPhone,
            is_primary: true,
          });
        }
      }
    } catch (e) {
      console.warn('Supabase student save note (data saved locally):', e);
    }
  }

  return student;
}

export function getStoredSections(): Section[] {
  // IDs that were ever used as hardcoded dummy/seed data — purge them always
  const LEGACY_IDS = new Set([
    'sec-101', 'sec-102', 'sec-103',
    'sec-stem-12', 'sec-tvl-12', 'sec-humss-11', 'sec-g10-1',
  ]);
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY_SECTIONS);
    if (raw) {
      const parsed: Section[] = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        let changed = false;
        const idMap = new Map<string, string>();

        const cleaned = parsed
          .filter(s => !LEGACY_IDS.has(s.id))
          .map(s => {
            let sectionId = s.id;
            if (!isValidUUID(sectionId)) {
              sectionId = generateUUID();
              idMap.set(s.id, sectionId);
              changed = true;
            }
            return {
              ...s,
              id: sectionId,
              teacherName: s.teacherName || 'Unassigned',
              totalStudents: 0,
              registeredStudents: 0,
            };
          });

        if (changed || cleaned.length !== parsed.length) {
          try { localStorage.setItem(LOCAL_STORAGE_KEY_SECTIONS, JSON.stringify(cleaned)); } catch { }
        }

        // If any section IDs were migrated, update student references in localStorage
        if (idMap.size > 0) {
          try {
            const rawStu = localStorage.getItem(LOCAL_STORAGE_KEY_STUDENTS);
            if (rawStu) {
              const students: Student[] = JSON.parse(rawStu);
              let stuChanged = false;
              const updatedStudents = students.map(st => {
                let updated = { ...st };
                if (idMap.has(st.sectionId)) {
                  updated.sectionId = idMap.get(st.sectionId)!;
                  stuChanged = true;
                }
                if (!isValidUUID(updated.id)) {
                  updated.id = generateUUID();
                  stuChanged = true;
                }
                return updated;
              });
              if (stuChanged) {
                localStorage.setItem(LOCAL_STORAGE_KEY_STUDENTS, JSON.stringify(updatedStudents));
              }
            }
          } catch { }
        }

        return cleaned;
      }
    }
  } catch (e) { }

  return [];
}

export function saveStoredSections(sections: Section[]): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY_SECTIONS, JSON.stringify(sections));
  } catch (err) {
    console.warn('LocalStorage quota warning (sections):', err);
  }
  // Also upsert to Supabase so other devices see the new section immediately
  if (isSupabaseConfigured && supabase) {
    const validSections = sections.filter(s => isValidUUID(s.id));
    if (validSections.length > 0) {
      const rows = validSections.map(s => ({
        id: s.id,
        name: s.name,
        grade_level: s.gradeLevel === 'Grade 12' ? 12
          : s.gradeLevel === 'Grade 11' ? 11
            : s.gradeLevel === 'Grade 10' ? 10
              : 10,
        adviser_id: (s.teacherId && isValidUUID(s.teacherId)) ? s.teacherId : null,
      }));
      supabase
        .from('sections')
        .upsert(rows, { onConflict: 'id' })
        .then(({ error }) => {
          if (error) console.warn('[Supabase] sections upsert note:', error.message);
          else console.log(`[Supabase] ✓ Synced ${rows.length} section(s) to cloud`);
        });
    }
  }
}

export async function fetchSections(): Promise<Section[]> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('sections')
      .select('id, name, grade_level, adviser_id, staff_profiles(id, full_name, email)')
      .order('grade_level')
      .order('name');

    if (error) {
      throw new Error(`Could not load sections: ${error.message}`);
    }

    const students = getStoredStudents();
    return (data || []).map(row => {
      const sec = dbRowToSection(row);
      const secStudents = students.filter(s => s.sectionId === sec.id);
      const regStudents = secStudents.filter(s => s.faceRegistrationStatus === 'registered');
      return {
        ...sec,
        totalStudents: secStudents.length,
        registeredStudents: regStudents.length,
      };
    });
  }

  await new Promise(r => setTimeout(r, 50));
  const sections = getStoredSections();
  const students = getStoredStudents();

  return sections.map(sec => {
    const secStudents = students.filter(s => s.sectionId === sec.id);
    const regStudents = secStudents.filter(s => s.faceRegistrationStatus === 'registered');
    return {
      ...sec,
      totalStudents: secStudents.length,
      registeredStudents: regStudents.length,
    };
  });
}

/**
 * Returns sections the current user is allowed to register faces for.
 * - Admin: all sections (same as fetchSections).
 * - Teacher: only sections where adviser_id = userId.
 * Falls back to localStorage if Supabase is unavailable.
 */
export async function fetchRegistrableSections(
  userId: string | null,
  isAdmin: boolean
): Promise<Section[]> {
  // Admin gets all sections
  if (isAdmin) return fetchSections();

  // Teacher: no userId means nothing accessible
  if (!userId) return [];

  const allSections = await fetchSections();

  // If Supabase is available, use it as source of truth for adviser_id
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('sections')
      .select('id, name, grade_level, adviser_id, staff_profiles(id, full_name, email)')
      .eq('adviser_id', userId)
      .order('grade_level');

    if (!error && data && data.length > 0) {
      const dbSections = data.map(dbRowToSection);
      // Hydrate counts from local storage
      return dbSections.map(sec => {
        const local = allSections.find(s => s.id === sec.id);
        return { ...sec, totalStudents: local?.totalStudents ?? 0, registeredStudents: local?.registeredStudents ?? 0 };
      });
    }
    // If RLS returns empty (no sections) vs error, treat as teacher with no sections
    if (!error) return [];
  }

  // Fallback: filter localStorage sections by teacherId field
  return allSections.filter(s => s.teacherId === userId);
}

export async function fetchSectionRoster(sectionId: string): Promise<Student[]> {
  if (isSupabaseConfigured && supabase) {
    const targetSectionId = sectionId && sectionId !== 'all' && isValidUUID(sectionId) ? sectionId : null;
    const { data, error } = await supabase.rpc('get_assigned_class_roster', {
      p_section_id: targetSectionId,
    });

    if (error) {
      throw new Error(`Could not load section roster: ${error.message}`);
    }

    const localById = new Map(getStoredStudents().map(s => [s.id, s]));
    const sections = await fetchSections();
    const secById = new Map(sections.map(s => [s.id, s]));

    return Promise.all(
      ((data as any[]) || []).map(async row => {
        const local = localById.get(row.id);
        const dbPhotos = await getPhotosFromDb(row.id);
        const fullName = [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Student';
        const secName = secById.get(row.section_id)?.name || local?.sectionName || '';
        const hasLocalPhotos = Boolean(dbPhotos?.front || local?.photoUrl);

        return {
          id: row.id,
          name: fullName,
          studentNumber: row.lrn || '',
          sectionId: row.section_id || '',
          sectionName: secName,
          faceRegistrationStatus: hasLocalPhotos ? ('registered' as const) : (local?.faceRegistrationStatus || 'unregistered'),
          photoUrl: dbPhotos?.front || local?.photoUrl,
          registeredPhotos: dbPhotos ? dbPhotos : local?.registeredPhotos,
          guardianName: local?.guardianName,
          guardianPhone: local?.guardianPhone,
        };
      })
    );
  }

  await new Promise(r => setTimeout(r, 150));
  const students = getStoredStudents();
  const sectionStudents =
    sectionId === 'all' || !sectionId
      ? students
      : students.filter(s => s.sectionId === sectionId);

  // Hydrate high-res photos from IndexedDB if available
  const hydrated = await Promise.all(
    sectionStudents.map(async s => {
      if (s.faceRegistrationStatus === 'registered') {
        const dbPhotos = await getPhotosFromDb(s.id);
        if (dbPhotos) {
          return {
            ...s,
            photoUrl: dbPhotos.front || s.photoUrl,
            registeredPhotos: {
              front: dbPhotos.front || s.registeredPhotos?.front || s.photoUrl,
              left: dbPhotos.left || s.registeredPhotos?.left,
              right: dbPhotos.right || s.registeredPhotos?.right,
            },
          };
        }
      }
      return s;
    })
  );

  return hydrated;
}

export async function submitFaceRegistration(
  payload: FaceRegistrationPayload
): Promise<FaceRegistrationResult> {
  await new Promise(r => setTimeout(r, 800)); // Simulate processing delay

  if (!payload.consentConfirmed) {
    throw new Error('Guardian consent confirmation is required before registration.');
  }

  const requiredAngles = ['front', 'left', 'right'];
  if (
    !payload.frames ||
    payload.frames.length !== requiredAngles.length ||
    requiredAngles.some(angle => payload.frames.filter(frame => frame.angle === angle).length !== 1)
  ) {
    throw new Error('Incomplete face capture angles. Please capture all 3 required angles (front, left, right).');
  }

  const students = getStoredStudents();
  const index = students.findIndex(s => s.id === payload.studentId);
  if (index === -1) {
    throw new Error('Student record not found in system database.');
  }

  if (!payload.faceDescriptors || payload.faceDescriptors.length !== 3) {
    throw new Error('Face descriptors are required for all three capture angles before registration can be saved.');
  }

  // Convert frame blobs to compact, optimized Data URLs
  const photoMap: { front?: string; left?: string; right?: string } = {};
  for (const frame of payload.frames) {
    if (frame.blob && frame.blob.size > 0) {
      photoMap[frame.angle] = await resizeBlobToDataUrl(frame.blob, 420);
    }
  }

  if (!photoMap.front || !photoMap.left || !photoMap.right) {
    throw new Error('All three face images must be readable before registration can be saved. Please recapture the missing angle.');
  }

  // Treat Supabase as authoritative when configured; do not report local success
  // if the cloud photos or descriptors could not be persisted.
  if (isSupabaseConfigured && supabase) {
    const photosToSave = [photoMap.front, photoMap.left, photoMap.right];
    const { data, error } = await supabase
      .from('students')
      .update({
        photo_urls: photosToSave,
        face_descriptors: payload.faceDescriptors,
        face_descriptor_version: FACE_DESCRIPTOR_VERSION,
      })
      .eq('id', payload.studentId)
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Face registration could not be saved to Supabase: ${error.message}`);
    }
    if (!data) {
      throw new Error('Face registration could not be saved: the student record was not found or is not accessible.');
    }

    console.log(`[Supabase] ✓ Updated ${photosToSave.length} face photo(s) and descriptors for student in cloud`);
  }

  // Save photos locally only after cloud persistence succeeds (when configured).
  await savePhotosToDb(payload.studentId, photoMap);

  const now = new Date().toISOString();
  students[index] = {
    ...students[index]!,
    faceRegistrationStatus: 'registered',
    lastRegisteredAt: now,
    photoUrl: photoMap.front || students[index]!.photoUrl,
    registeredPhotos: {
      front: photoMap.front || students[index]!.registeredPhotos?.front || students[index]!.photoUrl,
      left: photoMap.left || students[index]!.registeredPhotos?.left,
      right: photoMap.right || students[index]!.registeredPhotos?.right,
    },
    faceDescriptors: payload.faceDescriptors && payload.faceDescriptors.length > 0
      ? payload.faceDescriptors
      : students[index]!.faceDescriptors,
    faceDescriptorVersion: payload.faceDescriptors && payload.faceDescriptors.length > 0
      ? FACE_DESCRIPTOR_VERSION
      : students[index]!.faceDescriptorVersion,
  };
  saveStoredStudents(students);

  // Update section stats
  const sections = getStoredSections();
  const secIndex = sections.findIndex(s => s.id === payload.sectionId);
  if (secIndex !== -1) {
    const sectionStudents = students.filter(s => s.sectionId === payload.sectionId);
    const registeredCount = sectionStudents.filter(s => s.faceRegistrationStatus === 'registered').length;
    sections[secIndex] = {
      ...sections[secIndex]!,
      registeredStudents: registeredCount,
    };
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY_SECTIONS, JSON.stringify(sections));
    } catch { }
  }

  return {
    success: true,
    studentId: payload.studentId,
    message: 'Biometric face registration saved successfully.',
    qualityWarnings: [],
  };
}

export async function deleteFaceRegistration(studentId: string): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    if (!isValidUUID(studentId)) {
      throw new Error('Face registration was not deleted: the student has no valid cloud record ID.');
    }

    const { data, error } = await supabase
      .from('students')
      .update({
        photo_urls: [],
        face_descriptors: null,
        face_descriptor_version: null,
      })
      .eq('id', studentId)
      .select('id')
      .maybeSingle();
    if (error) {
      console.error('[Supabase] Delete face registration failed:', error.message);
      throw new Error(`Face registration was not deleted from Supabase: ${error.message}`);
    }
    if (!data) {
      throw new Error('Face registration was not deleted from Supabase: the student record was not found or is not accessible.');
    }
  }

  const students = getStoredStudents();
  const index = students.findIndex(s => s.id === studentId);
  if (index !== -1) {
    students[index] = {
      ...students[index]!,
      faceRegistrationStatus: 'unregistered',
      lastRegisteredAt: undefined,
      faceDescriptors: undefined,
      faceDescriptorVersion: undefined,
      photoUrl: undefined,
      registeredPhotos: undefined,
    };
    saveStoredStudents(students);
  }

  try {
    const db = await openFaceDb();
    if (db) {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(studentId);
    }
  } catch (error) {
    console.warn('[FaceRegistration] Local photo cleanup note:', error);
  }

  window.dispatchEvent(new Event('storage'));
  window.dispatchEvent(new CustomEvent('srnhs_storage_sync'));
}
