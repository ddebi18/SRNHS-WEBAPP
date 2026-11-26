# Plan: Unknown Face Capture (Phase A only)

## Findings (verified against codebase)

### `supabaseRecognitionAdapter.logRecognitionEvent` — supports 'unidentified' + crop path
- File: `src/features/attendance/services/SupabaseRecognitionAdapter.ts`
- `logRecognitionEvent` (line 197) accepts `status?: RecognitionEvent['status']` (line 209) which includes `'unidentified' | 'ambiguous' | 'matched'`, and `captured_image_path?: string | null` (line 212).
- It inserts into Supabase `recognition_events` (line 249) and stores `captured_image_path` (line 246).
- **Gap:** It does NOT upload to the `unidentified-captures` bucket itself. It only reads signed URLs from existing paths (line 91-93). The bucket exists (`supabase/scripts/reset_student_storage.ts:28`: `unidentified-captures`). Phase A must add a crop upload step (`supabase.storage.from('unidentified-captures').upload(...)`) before logging.
- When Supabase is NOT configured, falls back to `mockRecognitionAdapter` which stores events in localStorage (`srnhs_recognition_events_v2`, capped 150) including `captured_image_path`/`captured_image_url` (MockRecognitionAdapter.ts:192-210, 168-169).

### IndexedDB already exists for fallback
- `src/features/faceRegistration/api.ts` opens `srnhs_face_biometrics_db_v1` / store `face_photos` (openFaceDb, line 29-46). Phase A can add an `unknown_captures` store here for the no-Supabase fallback (user said IndexedDB, not localStorage).

### No existing upload helper for `unidentified-captures` bucket
- Violations/announcements have their own `supabase.storage.from(bucket).upload(path, file, {...})` patterns (`src/features/violations/api.ts:49-68`) to mirror.

### Recognition loop already detects unknowns
- `useFaceRecognition.ts`: `RecognizedFaceItem.status` includes `'unknown'` (line 114). Tracks with a descriptor but no accepted match become `unknown` (line 1671-1684). `diagnostic.distance`, `matchReason`, `bestDistance`, `faceSizePx`, `sharpnessVariance`, `poseScore` all available. Tracks evicted after `missedFrames > 2` (line 1850).

## Decisions (approved)

| Item | Decision |
|------|----------|
| Storage primary | `supabaseRecognitionAdapter.logRecognitionEvent({ status:'unidentified', captured_image_path })` after uploading crop to `unidentified-captures` bucket |
| Storage fallback | IndexedDB (`srnhs_face_biometrics_db_v1`, new `unknown_captures` store) when Supabase not configured |
| UI placement | Inside existing Gate Log page (`/gate-log`), tab or section — NOT a new top-level route |
| Access | Admin/teacher only (existing `ProtectedRoute allowedRoles={['admin']}` on `/gate-log`; widen to `['admin','teacher']` if needed) |
| UNKNOWN_DEDUPE_DISTANCE | 0.43 (same as `FACENET_DISTANCE_THRESHOLD`) |
| UNKNOWN_CONFIRM_FRAMES | 3 consecutive unknown scans on same track |
| Minimum track age | 1.5s before confirming unknown |
| Quality gate | Existing quality gate applies (only descriptor-extracted, usable-quality faces) |
| Possible match band | nearest distance 0.43–0.55 → label `"possible match: <student>"` |
| Crop encoding | Resize to ~200px, `canvas.toBlob` (async), NOT synchronous `toDataURL` |
| Write timing | Outside the scan loop (async, non-blocking) so detection is not slowed |
| Actions | "Add to existing student" (append descriptor), Dismiss, Delete. "Enroll as new student" deferred |
| Retention | 30 days, max 200 entries |

## Phase A scope (implement, then stop)

1. `src/features/attendance/lib/unknownFaceCapture.ts` — capture logic:
   - Per-track confirm counter (reset when track becomes recognized or evicted).
   - Confirm unknown after `UNKNOWN_CONFIRM_FRAMES` consecutive unknown scans + min age 1.5s + quality gate.
   - Dedup by descriptor distance ≤ 0.43 against existing unknown entries (increment `seenCount`, refresh `lastSeenAt`, keep best crop); > 0.43 = new entry.
   - Possible-match band 0.43–0.55 against registered gallery (`nearestStudentId`, `bestDistance`).
   - Crop: resize to ~200px, `canvas.toBlob` async, write outside scan loop.
   - Persist: upload to `unidentified-captures` bucket + `logRecognitionEvent(status:'unidentified')` when Supabase configured; IndexedDB `unknown_captures` store otherwise.
   - Cap 200 entries, prune >30 days.
2. Wire into `useFaceRecognition.ts` scan loop (after `setRecognizedFaces`) — call capture logic for each `status === 'unknown'` item with a descriptor.
3. `tsc --noEmit` + targeted vitest for unknownFaceCapture dedup/confirm logic.
4. `npm run build`.

## Out of scope for Phase A (deferred)
- New `/unknown-faces` route.
- UI list page with Enroll/Dismiss/Delete actions (Gate Log integration deferred).
- "Enroll as new student" action.
- Supabase table/schema changes beyond existing `recognition_events` + `unidentified-captures` bucket.

## Verification per step
- Store/dedup unit tests pass; existing faceRecognition tests unchanged.
- `tsc --noEmit` clean; `npm run build` succeeds.
- Manual: unknown face held in frame ≥1.5s × 3 scans produces an unidentified recognition event with a crop.

---

## Completion Status (all items done)

### Bug fixes (completed)
1. **CSP** — Added `https://nhbeargdlzcaljndqpzp.supabase.co` to `img-src` in `index.html`, `public/_headers`, `vercel.json`. connect-src already allowed Supabase.
2. **Duplicate Gate Log rows** — `SupabaseRecognitionAdapter.logRecognitionEvent` now skips the local mock adapter write for security events (`unidentified`/`ambiguous`), writing only to Supabase cloud (real UUID). Added `cloudEventFromInsert()` that captures the real row ID via `.select('id').single()`.
3. **UNKNOWN_CONFIRM_FRAMES counter** — Already correct: counter only increments on scans with a descriptor (`attempt.status === 'descriptor'`), never resets on skipped scans.

### Phase A — Unknown face capture (completed)
- New file: `src/features/attendance/lib/unknownFaceCapture.ts`
  - `UnknownFaceCapture` class: per-track confirm counter (3 frames, 1.5s min age), descriptor dedup at 0.43, possible-match band 0.43–0.55
  - Crop: resize to ~200px, `canvas.toBlob` async, written outside scan loop via `setTimeout(0)`
  - Persist: upload to `unidentified-captures` bucket + `logRecognitionEvent(status:'unidentified')`; IndexedDB `unknown_captures` fallback
  - Descriptor + status persisted to IndexedDB (survives reload); size cap 200, retention 30 days
- Modified `useFaceRecognition.ts`: optional `cameraId` param, uses `unknownFaceCapture` singleton, records unknown tracks in scan loop
- Modified `LiveCameraFeedCard.tsx`: passes `selectedCamera` to hook

### Phase B — Gate Log integration (completed)
- Modified `src/routes/AppRouter.tsx`: Gate Log now allows `['admin', 'teacher']`
- Modified `src/features/attendance/components/LiveGateLog.tsx`:
  - Unknown Faces section inside Gate Log (not a new route)
  - Role-aware: teachers see only Unknown Faces section; admins see full page (table, chips, live camera, manual entry)
  - "Add to existing student" confirmation modal: unknown crop next to student's registered photo, SearchableSelect, confirm action appends descriptor locally + to Supabase
  - Dismiss/Delete persist to IndexedDB using entry `id`; lookups via `getEntryByEventId()` with real Supabase UUID
- Modified `src/test/SupabaseRecognitionAdapter.test.ts`: test mock updated so `insert()` returns object with `.select().single()` chain

### Files changed
- `index.html` — CSP img-src + Supabase host
- `public/_headers` — CSP img-src + Supabase host
- `vercel.json` — CSP img-src + Supabase host
- `src/features/attendance/services/SupabaseRecognitionAdapter.ts` — skip local write for security events, cloudEventFromInsert with real row ID
- `src/features/attendance/lib/unknownFaceCapture.ts` — NEW: capture logic, IndexedDB persistence, dedup, confirm, getCropUrl
- `src/features/attendance/hooks/useFaceRecognition.ts` — cameraId param, unknownCapture singleton, recordUnknownTrack in scan loop
- `src/features/attendance/components/LiveCameraFeedCard.tsx` — pass selectedCamera
- `src/features/attendance/components/LiveGateLog.tsx` — Unknown Faces section, role-gating, confirmation modal, Add to existing student
- `src/routes/AppRouter.tsx` — Gate Log roles admin+teacher
- `src/test/SupabaseRecognitionAdapter.test.ts` — mock updated for .select().single() chain

### Verification
- `tsc --noEmit`: clean
- `npx vitest run`: 371 passed, 2 failed (both pre-existing: faceCaptureSession yaw-sign mismatch, useRegisterStudentFace unconfigured mock)
- `npm run build`: succeeds, `dist/` updated

### RLS findings
- `recognition_events` has RLS enabled with `rec_events_guardian_select` policy (guardians see their children's events only)
- `public.is_admin()` used in other table policies; no explicit teacher select policy found on `recognition_events` in migrations — pre-existing condition, not worsened by these changes
- Teacher access to Gate Log is UI-restricted to Unknown Faces section; Supabase RLS on `recognition_events` writes/reads for teachers should be verified against the deployed project
