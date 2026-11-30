import { euclideanDistance } from './faceNetMatcher';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { supabaseRecognitionAdapter } from '../services/SupabaseRecognitionAdapter';

export const UNKNOWN_CONFIRM_FRAMES = 3;
export const UNKNOWN_MIN_AGE_MS = 1500;
export const UNKNOWN_DEDUPE_DISTANCE = 0.43;
export const UNKNOWN_POSSIBLE_MATCH_MAX = 0.55;
export const UNKNOWN_RETENTION_DAYS = 30;
export const UNKNOWN_MAX_ENTRIES = 200;
export const UNKNOWN_CROP_MAX_DIM = 200;
export const UNKNOWN_RELOG_MINUTES = 10;

export interface UnknownFaceEntry {
  id: string;
  eventId: string | null;
  cameraId: string;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
  bestDistance: number | null;
  nearestStudentId: string | null;
  nearestStudentName: string | null;
  cropPath: string | null;
  cropUrl: string | null;
  blob?: Blob; // only populated for IndexedDB-loaded entries; not serialized
  descriptor: number[];
  status: 'pending' | 'dismissed' | 'enrolled';
  source: 'supabase' | 'indexeddb';
}

interface UnknownTrackState {
  count: number;
  firstUnknownAt: number;
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `unk-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function copyCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (ctx) ctx.drawImage(src, 0, 0);
  return c;
}

function resizeForBlob(src: HTMLCanvasElement, maxDim = UNKNOWN_CROP_MAX_DIM): HTMLCanvasElement {
  let w = src.width;
  let h = src.height;
  if (Math.max(w, h) > maxDim) {
    if (w >= h) {
      h = Math.round((h * maxDim) / w);
      w = maxDim;
    } else {
      w = Math.round((w * maxDim) / h);
      h = maxDim;
    }
  }
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (ctx) ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (result) => resolve(result ?? null),
        'image/jpeg',
        0.88
      );
    } catch {
      resolve(null);
    }
  });
}

// ── IndexedDB fallback (Supabase not configured) ─────────────────────
const IDB_NAME = 'srnhs_face_biometrics_db_v1';
const IDB_STORE = 'unknown_captures';
const IDB_VERSION = 1;

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveToIdb(
  id: string,
  blob: Blob | null,
  cameraId: string,
  descriptor: number[] | null,
  status: 'pending' | 'dismissed' | 'enrolled'
): Promise<boolean> {
  const db = await openIdb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({
        id,
        blob: blob ?? null,
        cameraId,
        descriptor: descriptor ?? null,
        status,
        updatedAt: new Date().toISOString(),
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function loadAllFromIdb(): Promise<UnknownFaceEntry[]> {
  const db = await openIdb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => {
        const rows = (req.result ?? []) as Array<{
          id: string; eventId: string | null; cameraId: string; firstSeenAt: string;
          lastSeenAt: string; seenCount: number; bestDistance: number | null;
          nearestStudentId: string | null; nearestStudentName: string | null;
          cropPath: string | null; cropUrl: string | null; blob: Blob | null;
          descriptor: number[] | null;
          status: 'pending' | 'dismissed' | 'enrolled'; source: 'supabase' | 'indexeddb';
          updatedAt: string;
        }>;
        resolve(rows.map(r => ({
          id: r.id, eventId: r.eventId ?? null, cameraId: r.cameraId,
          firstSeenAt: r.firstSeenAt, lastSeenAt: r.lastSeenAt, seenCount: r.seenCount,
          bestDistance: r.bestDistance, nearestStudentId: r.nearestStudentId,
          nearestStudentName: r.nearestStudentName, cropPath: r.cropPath,
          cropUrl: r.cropUrl, blob: r.blob ?? undefined, descriptor: r.descriptor ?? [], status: r.status,
          source: r.source,
        })));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function deleteFromIdb(id: string): Promise<boolean> {
  const db = await openIdb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function updateEntryInIdb(
  id: string,
  updates: Partial<Pick<UnknownFaceEntry, 'status' | 'seenCount' | 'bestDistance' | 'nearestStudentId' | 'nearestStudentName' | 'lastSeenAt'>>
): Promise<boolean> {
  const db = await openIdb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const row = getReq.result;
        if (!row) {
          resolve(false);
          return;
        }
        store.put({ ...row, ...updates, updatedAt: new Date().toISOString() });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      };
      getReq.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

// ── Persist a confirmed unknown face outside the scan loop ───────────
async function persistUnknownFace(
  entry: UnknownFaceEntry,
  cropCanvas: HTMLCanvasElement
): Promise<boolean> {
  const resized = resizeForBlob(cropCanvas);
  const blob = await canvasToBlob(resized);
  if (!blob) return false;

  if (isSupabaseConfigured && supabase) {
    const path = `unknown-captures/${entry.cameraId}/${Date.now()}_${entry.id}.jpg`;
    console.info(`[UnknownFace] Upload started for entry ${entry.id} to ${path}`);
    try {
      const { error } = await supabase.storage
        .from('unidentified-captures')
        .upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (error) {
        console.warn('[UnknownFace] Supabase upload failed:', error.message);
        return false;
      }
      entry.cropPath = path;
      entry.source = 'supabase';
      console.info(`[UnknownFace] Upload succeeded for entry ${entry.id}`);
      const loggedEvent = await supabaseRecognitionAdapter.logRecognitionEvent({
        student_id: null,
        student_name: entry.nearestStudentName ?? 'Unidentified Individual',
        student_lrn: undefined,
        event_type: 'entry',
        camera_id: entry.cameraId,
        gate_id: entry.cameraId,
        room_name: 'Main Gate Turnstile',
        confidence_score: entry.bestDistance ?? 0.42,
        status: entry.nearestStudentId ? 'ambiguous' : 'unidentified',
        top_similarity_score: entry.bestDistance ?? 0.42,
        candidate_student_ids: entry.nearestStudentId
          ? [
              {
                student_id: entry.nearestStudentId,
                student_name: entry.nearestStudentName ?? 'Unknown',
                lrn: '',
                similarity: entry.bestDistance ?? 0,
              },
            ]
          : [],
        captured_image_path: path ?? undefined,
      });
      entry.eventId = loggedEvent.id;
      return true;
    } catch (err) {
      console.warn('[UnknownFace] Persist error:', err);
      return false;
    }
  }

  // IndexedDB fallback (no Supabase)
  const stored = await saveToIdb(
    entry.id,
    blob,
    entry.cameraId,
    entry.descriptor,
    entry.status
  );
  if (!stored) return false;
  entry.cropPath = entry.id;
  entry.source = 'indexeddb';
  entry.cropUrl = URL.createObjectURL(blob);
  const loggedEvent = await supabaseRecognitionAdapter.logRecognitionEvent({
    student_id: null,
    student_name: entry.nearestStudentName ?? 'Unidentified Individual',
    student_lrn: undefined,
    event_type: 'entry',
    camera_id: entry.cameraId,
    gate_id: entry.cameraId,
    room_name: 'Main Gate Turnstile',
    confidence_score: entry.bestDistance ?? 0.42,
    status: entry.nearestStudentId ? 'ambiguous' : 'unidentified',
    top_similarity_score: entry.bestDistance ?? 0.42,
    candidate_student_ids: entry.nearestStudentId
      ? [
          {
            student_id: entry.nearestStudentId,
            student_name: entry.nearestStudentName ?? 'Unknown',
            lrn: '',
            similarity: entry.bestDistance ?? 0,
          },
        ]
      : [],
    captured_image_path: entry.id ?? undefined,
  });
  entry.eventId = loggedEvent.id;
  return true;
}

export class UnknownFaceCapture {
  private tracks = new Map<string, UnknownTrackState>();
  private recorded = new Set<string>();
  private entries = new Map<string, UnknownFaceEntry>();

  constructor(private cameraId: string) {
    this.init();
  }

  /** Load persisted entries from IndexedDB so they survive page reloads. */
  async init(): Promise<void> {
    try {
      const rows = await loadAllFromIdb();
      for (const row of rows) {
        this.entries.set(row.id, row);
      }
    } catch {
      // Init failure is non-fatal; entries start empty.
    }
  }

  /** Call once per scan for every track whose face is currently unknown. */
  recordUnknownTrack({
    trackId,
    descriptor,
    cropCanvas,
    quality,
    timestamp,
    nearestStudentId,
    bestDistance,
    nearestStudentName,
  }: {
    trackId: string;
    descriptor: Float32Array;
    cropCanvas: HTMLCanvasElement;
    quality: { faceSizePx: number; score: number };
    timestamp: number;
    nearestStudentId: string | null;
    bestDistance: number | null;
    nearestStudentName: string | null;
  }): void {
    // Quality gate: only usable, reasonably-sized faces.
    if (!quality || quality.faceSizePx < 60) return;

    let st = this.tracks.get(trackId);
    if (!st) {
      st = { count: 0, firstUnknownAt: timestamp };
      this.tracks.set(trackId, st);
    }
    st.count++;

    const ageMs = timestamp - st.firstUnknownAt;
    if (st.count < UNKNOWN_CONFIRM_FRAMES || ageMs < UNKNOWN_MIN_AGE_MS) return;
    if (this.recorded.has(trackId)) return;

    this.recorded.add(trackId);
    console.info(
      `[UnknownFace] Confirm threshold reached for track ${trackId} after ${st.count} scans (age ${ageMs}ms)`,
    );
    this.confirmAndPersist({
      trackId,
      descriptor,
      cropCanvas: copyCanvas(cropCanvas),
      timestamp,
      nearestStudentId,
      bestDistance,
      nearestStudentName,
    });
  }

  /** Call when a track leaves the frame so its counter does not linger. */
  forgetTrack(trackId: string): void {
    this.tracks.delete(trackId);
  }

  getEntries(): UnknownFaceEntry[] {
    return Array.from(this.entries.values());
  }

  /** Look up an entry by the recognition event ID logged to the Gate Log. */
  getEntryByEventId(eventId: string): UnknownFaceEntry | undefined {
    return Array.from(this.entries.values()).find(e => e.eventId === eventId);
  }

  /** Signed URL cache keyed by entry id. Revoked when the entry is dismissed/deleted. */
  private signedUrlCache = new Map<string, { url: string; expiresAt: number }>();

  /** Best available URL for the entry's crop image. Uses a signed URL for Supabase
   *  storage (private bucket) so teachers can view crops without a public bucket. */
  async getCropUrl(entry: UnknownFaceEntry): Promise<string | null> {
    if (entry.cropUrl) return entry.cropUrl;
    if (entry.blob) {
      const url = URL.createObjectURL(entry.blob);
      // Blob URLs are short-lived UI references; the caller is responsible for revoking
      // via URL.revokeObjectURL when done. We cache nothing here.
      return url;
    }
    if (entry.source === 'supabase' && entry.cropPath && supabase && isSupabaseConfigured) {
      const now = Date.now();
      const cached = this.signedUrlCache.get(entry.id);
      if (cached && cached.expiresAt > now) return cached.url;
      try {
        const { data, error } = await supabase.storage
          .from('unidentified-captures')
          .createSignedUrl(entry.cropPath, 3600);
        if (error || !data?.signedUrl) {
          console.warn('[UnknownFace] createSignedUrl failed:', error?.message ?? 'no url');
          return null;
        }
        this.signedUrlCache.set(entry.id, { url: data.signedUrl, expiresAt: now + 3_500_000 });
        return data.signedUrl;
      } catch (err) {
        console.warn('[UnknownFace] createSignedUrl exception:', err);
        return null;
      }
    }
    return null;
  }

  /** Revoke any cached signed URL references for an entry. Call before removing an
   *  entry from the store to avoid leaking object URLs. */
  revokeCropUrl(entry: UnknownFaceEntry): void {
    if (entry.blob) {
      // Blob URLs created via URL.createObjectURL are not tracked here; callers must
      // revoke them at the UI layer when the crop image is unmounted.
    }
    this.signedUrlCache.delete(entry.id);
  }

  /** Dismiss an entry (client-side + persists status change by entry id). */
  dismissEntry(entryId: string): void {
    const entry = this.entries.get(entryId);
    if (entry) {
      entry.status = 'dismissed';
      this.signedUrlCache.delete(entryId);
      void updateEntryInIdb(entryId, { status: 'dismissed' });
    }
  }

  /** Delete an entry from memory and IndexedDB by entry id. */
  async deleteEntry(entryId: string): Promise<void> {
    const entry = this.entries.get(entryId);
    if (entry) this.signedUrlCache.delete(entryId);
    this.entries.delete(entryId);
    void deleteFromIdb(entryId);
  }

  private async confirmAndPersist(opts: {
    trackId: string;
    descriptor: Float32Array;
    cropCanvas: HTMLCanvasElement;
    timestamp: number;
    nearestStudentId: string | null;
    bestDistance: number | null;
    nearestStudentName: string | null;
  }): Promise<void> {
    const now = new Date().toISOString();
    const nowMs = Date.now();

    // Dedup against existing entries by descriptor distance.
    let closest: UnknownFaceEntry | null = null;
    let closestDist = Number.POSITIVE_INFINITY;
    for (const entry of this.entries.values()) {
      const d = euclideanDistance(opts.descriptor, entry.descriptor);
      if (d < closestDist) {
        closestDist = d;
        closest = d <= UNKNOWN_DEDUPE_DISTANCE ? entry : null;
      }
    }

    if (closest) {
      // Repeat visitor: update counts, keep best crop (no re-upload).
      console.info(
        `[UnknownFace] Dedupe hit: track ${opts.trackId} matches existing entry ${closest.id} (distance ${closestDist.toFixed(4)}, threshold ${UNKNOWN_DEDUPE_DISTANCE})`,
      );
      const previousLastSeenAt = closest.lastSeenAt;
      closest.seenCount += 1;
      closest.lastSeenAt = now;

      // Persist seenCount and lastSeenAt to IndexedDB so they survive reload.
      void updateEntryInIdb(closest.id, {
        seenCount: closest.seenCount,
        lastSeenAt: closest.lastSeenAt,
      });

      // Update best distance / nearest student if this detection is closer.
      if (
        opts.bestDistance !== null &&
        (closest.bestDistance === null || opts.bestDistance < closest.bestDistance)
      ) {
        closest.bestDistance = opts.bestDistance;
        closest.nearestStudentId = opts.nearestStudentId ?? closest.nearestStudentId;
        closest.nearestStudentName = opts.nearestStudentName ?? closest.nearestStudentName;
      }

      // Log a new gate event if the previous one is older than UNKNOWN_RELOG_MINUTES.
      const minutesSinceLastSeen =
        (nowMs - new Date(previousLastSeenAt).getTime()) / 1000 / 60;
      if (minutesSinceLastSeen >= UNKNOWN_RELOG_MINUTES) {
        console.info(
          `[UnknownFace] Returning visitor ${closest.id} after ${minutesSinceLastSeen.toFixed(1)} min (>= ${UNKNOWN_RELOG_MINUTES} min), logging new gate event`,
        );
        setTimeout(() => {
          void persistUnknownFace(closest, opts.cropCanvas).catch((err) => {
            console.warn('[UnknownFace] persistUnknownFace (relog) rejected:', err);
          });
        }, 0);
      }
      return;
    }

    console.info(
      `[UnknownFace] Dedupe miss: track ${opts.trackId} created new entry (nearest distance ${closestDist.toFixed(4)}, threshold ${UNKNOWN_DEDUPE_DISTANCE})`,
    );

    const entry: UnknownFaceEntry = {
      id: generateId(),
      eventId: null,
      cameraId: this.cameraId,
      firstSeenAt: now,
      lastSeenAt: now,
      seenCount: 1,
      bestDistance: opts.bestDistance ?? null,
      nearestStudentId: opts.nearestStudentId ?? null,
      nearestStudentName: opts.nearestStudentName ?? null,
      cropPath: null,
      cropUrl: null,
      descriptor: Array.from(opts.descriptor),
      status: 'pending',
      source: 'supabase',
    };
    this.entries.set(entry.id, entry);
    this.pruneEntries();

    // Persist descriptor + status to IndexedDB so "Add to existing student" survives reload,
    // even if the crop image is later purged by retention policy.
    void saveToIdb(entry.id, null, this.cameraId, entry.descriptor, entry.status);

    // Persist outside the synchronous scan flow so detection is not slowed.
    setTimeout(() => {
      void persistUnknownFace(entry, opts.cropCanvas).catch((err) => {
        console.warn('[UnknownFace] persistUnknownFace rejected:', err);
      });
    }, 0);
  }

  private pruneEntries(): void {
    const now = Date.now();
    const cutoff = now - UNKNOWN_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    for (const [id, entry] of this.entries.entries()) {
      if (new Date(entry.lastSeenAt).getTime() < cutoff) {
        this.entries.delete(id);
      }
    }
    // Size cap: evict oldest dismissed/pending entries first, then oldest overall.
    if (this.entries.size <= UNKNOWN_MAX_ENTRIES) return;
    const ordered = Array.from(this.entries.values()).sort(
      (a, b) =>
        (a.status === 'dismissed' ? 0 : 1) -
        (b.status === 'dismissed' ? 0 : 1) ||
        new Date(a.lastSeenAt).getTime() - new Date(b.lastSeenAt).getTime()
    );
    while (this.entries.size > UNKNOWN_MAX_ENTRIES && ordered.length) {
      this.entries.delete(ordered.shift()!.id);
    }
  }
}

// Singleton instance shared between the recognition loop (capture) and Gate Log (UI).
export const unknownFaceCapture = new UnknownFaceCapture('cam-01');
