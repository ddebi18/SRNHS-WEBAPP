import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockSupabaseState = vi.hoisted(() => ({
  insertPayload: null as Record<string, unknown> | null,
  insertError: null as { message: string; code?: string } | null,
  queryError: null as { message: string } | null,
}));

vi.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: () => ({
      insert: (payload: Record<string, unknown>) => {
        mockSupabaseState.insertPayload = payload;
        return {
          select: () => ({
            single: async () => ({
              data: [{ id: 'mock-insert-id' }],
              error: mockSupabaseState.insertError,
            }),
          }),
        };
      },
      select: () => ({
        order: async () => ({ data: [], error: mockSupabaseState.queryError }),
      }),
    }),
  },
}));

import { mockRecognitionAdapter } from '@/features/attendance/services/MockRecognitionAdapter';
import { supabaseRecognitionAdapter } from '@/features/attendance/services/SupabaseRecognitionAdapter';

const localEvent = {
  id: 'local-event-1',
  student_id: '00000000-0000-4000-8000-000000000001',
  student_name: 'Test Student',
  student_lrn: '123456789012',
  event_type: 'entry' as const,
  camera_id: 'camera-01',
  gate_id: 'gate-01',
  confidence_score: 0.91,
  source: 'camera' as const,
  captured_at: '2026-10-07T00:00:00.000Z',
};

const eventData = {
  student_id: localEvent.student_id,
  student_name: localEvent.student_name,
  event_type: 'entry' as const,
  camera_id: localEvent.camera_id,
  gate_id: localEvent.gate_id,
  confidence_score: localEvent.confidence_score,
};

describe('SupabaseRecognitionAdapter gate logging', () => {
  beforeEach(() => {
    mockSupabaseState.insertPayload = null;
    mockSupabaseState.insertError = null;
    mockSupabaseState.queryError = null;
    vi.spyOn(mockRecognitionAdapter, 'simulateScan').mockResolvedValue(localEvent);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes the schema-supported gate fields to recognition_events', async () => {
    await expect(supabaseRecognitionAdapter.logRecognitionEvent(eventData)).resolves.toEqual(localEvent);

    expect(mockSupabaseState.insertPayload).toEqual({
      student_id: eventData.student_id,
      event_type: eventData.event_type,
      camera_id: eventData.camera_id,
      gate_id: eventData.gate_id,
      room_id: null,
      confidence_score: eventData.confidence_score,
      source: 'camera',
    });
  });

  it('reports cloud authorization or persistence failures instead of returning success', async () => {
    mockSupabaseState.insertError = { message: 'new row violates row-level security policy' };

    await expect(supabaseRecognitionAdapter.logRecognitionEvent(eventData))
      .rejects.toThrow('Cloud gate log failed; the scan remains local only');
    expect(mockRecognitionAdapter.simulateScan).toHaveBeenCalledOnce();
  });

  it('treats a database-suppressed duplicate daily attendance event as already recorded', async () => {
    mockSupabaseState.insertError = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "recognition_events_student_event_manila_day_uidx"',
    };

    await expect(supabaseRecognitionAdapter.logRecognitionEvent(eventData)).resolves.toEqual(localEvent);
  });

  it('does not silently treat a local-only student ID as a cloud gate log', async () => {
    await expect(supabaseRecognitionAdapter.logRecognitionEvent({
      ...eventData,
      student_id: 'local-student-id',
    })).rejects.toThrow('student has no valid cloud record ID');

    expect(mockSupabaseState.insertPayload).toBeNull();
  });

  it('surfaces cloud history failure when strict loading is required for attendance deduplication', async () => {
    mockSupabaseState.queryError = { message: 'network unavailable' };

    await expect(supabaseRecognitionAdapter.getEvents({ strictCloud: true }))
      .rejects.toThrow('Cloud attendance history could not be loaded: network unavailable');
  });
});
