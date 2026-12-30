import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const siteUrl = Deno.env.get('SITE_URL') || req.headers.get('origin') || 'http://localhost:5173';

    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(
        JSON.stringify({ error: 'Server configuration error: missing Supabase environment variables' }),
        { status: 500, headers: corsHeaders }
      );
    }

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized: missing Authorization header' }),
        { status: 401, headers: corsHeaders }
      );
    }

    const caller = createClient(supabaseUrl, anonKey || serviceRoleKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: { user }, error: userErr } = await caller.auth.getUser();
    if (userErr || !user) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized: invalid or expired session' }),
        { status: 401, headers: corsHeaders }
      );
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Verify caller is admin or teacher
    const { data: callerStaff } = await admin
      .from('staff_profiles')
      .select('role, is_active')
      .eq('id', user.id)
      .single();

    if (!callerStaff || !callerStaff.is_active || !['admin', 'teacher'].includes(callerStaff.role)) {
      return new Response(
        JSON.stringify({ error: 'Forbidden: caller is not an authorized faculty member or administrator' }),
        { status: 403, headers: corsHeaders }
      );
    }

    let body: {
      action?: 'invite' | 'resend' | 'revoke';
      guardian_id?: string;
      student_id?: string;
      email?: string;
      mobile_number?: string;
      full_name?: string;
    } = {};

    try {
      body = await req.json();
    } catch {
      return new Response(
        JSON.stringify({ error: 'Invalid JSON request body' }),
        { status: 400, headers: corsHeaders }
      );
    }

    const { action = 'invite', guardian_id, student_id, email, mobile_number, full_name } = body;

    if (!guardian_id) {
      return new Response(
        JSON.stringify({ error: 'guardian_id is required' }),
        { status: 400, headers: corsHeaders }
      );
    }

    const { data: guardianRecord, error: guardianError } = await admin
      .from('guardians')
      .select('id, student_id, email, mobile_number, full_name, user_id')
      .eq('id', guardian_id)
      .maybeSingle();

    if (guardianError) throw guardianError;
    if (!guardianRecord) {
      return new Response(
        JSON.stringify({ error: 'Guardian record not found' }),
        { status: 404, headers: corsHeaders }
      );
    }

    if (callerStaff.role !== 'admin') {
      const { data: studentRecord, error: studentError } = await admin
        .from('students')
        .select('section_id')
        .eq('id', guardianRecord.student_id)
        .maybeSingle();

      if (studentError) throw studentError;

      const { data: sectionRecord, error: sectionError } = studentRecord?.section_id
        ? await admin
            .from('sections')
            .select('adviser_id')
            .eq('id', studentRecord.section_id)
            .maybeSingle()
        : { data: null, error: null };

      if (sectionError) throw sectionError;
      if (sectionRecord?.adviser_id !== user.id) {
        return new Response(
          JSON.stringify({ error: 'Forbidden: caller is not authorized for this student' }),
          { status: 403, headers: corsHeaders }
        );
      }
    }

    // ── Revoke Action ──
    if (action === 'revoke') {
      const linkedUserId = guardianRecord.user_id;

      const { error: unlinkError } = await admin
        .from('guardians')
        .update({
          user_id: null,
          invited_at: null,
          activated_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', guardian_id);

      if (unlinkError) throw unlinkError;

      if (linkedUserId) {
        const [{ data: staffMatch }, { count: remainingGuardianLinks }] = await Promise.all([
          admin
            .from('staff_profiles')
            .select('id')
            .eq('id', linkedUserId)
            .maybeSingle(),
          admin
            .from('guardians')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', linkedUserId),
        ]);

        if (!staffMatch && (remainingGuardianLinks ?? 0) === 0) {
          await admin.auth.admin.deleteUser(linkedUserId).catch(() => {});
        }
      }

      return new Response(
        JSON.stringify({ success: true, message: 'Guardian invitation revoked successfully.' }),
        { status: 200, headers: corsHeaders }
      );
    }

    // ── Invite / Resend Action ──
    const requestedEmail = (email || '').trim().toLowerCase();
    const recordEmail = (guardianRecord.email || '').trim().toLowerCase();

    if (recordEmail && requestedEmail && requestedEmail !== recordEmail) {
      return new Response(
        JSON.stringify({ error: 'Email does not match the guardian record on file.' }),
        { status: 400, headers: corsHeaders }
      );
    }

    const fallbackMobile = (guardianRecord.mobile_number || mobile_number || '').replace(/[^0-9]/g, '');
    const effectiveEmail = recordEmail || requestedEmail || `${fallbackMobile || guardian_id}@guardian.srnhs.local`;
    const guardianName = (guardianRecord.full_name || full_name || 'Guardian').trim();

    let authUserId: string | null = null;

    // Reject if the email belongs to any staff account
    const { data: staffByEmail, error: staffEmailErr } = await admin
      .from('staff_profiles')
      .select('id')
      .ilike('email', effectiveEmail)
      .maybeSingle();

    if (staffEmailErr) throw staffEmailErr;
    if (staffByEmail) {
      return new Response(
        JSON.stringify({ error: 'This email belongs to a staff account and cannot be linked as a guardian.' }),
        { status: 409, headers: corsHeaders }
      );
    }

    // Check if an auth user already exists for this email (supabase-js v2 has no getUserByEmail)
    let existingUser: { id: string; email?: string; email_confirmed_at?: string | null } | null = null;
    for (let page = 1; ; page++) {
      const { data: pageData, error: listErr } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
      if (listErr) throw listErr;
      const users = pageData?.users ?? [];
      const match = users.find((u) => (u.email || '').trim().toLowerCase() === effectiveEmail);
      if (match) {
        existingUser = match;
        break;
      }
      if (users.length < 1000) break;
    }

    let dispatchMessage = `Invitation successfully dispatched to ${effectiveEmail}.`;

    if (existingUser) {
      const { data: existingStaff, error: staffCheckErr } = await admin
        .from('staff_profiles')
        .select('id')
        .eq('id', existingUser.id)
        .maybeSingle();

      if (staffCheckErr) throw staffCheckErr;
      if (existingStaff) {
        return new Response(
          JSON.stringify({ error: 'This email belongs to a staff account and cannot be linked as a guardian.' }),
          { status: 409, headers: corsHeaders }
        );
      }

      if (!existingUser.email_confirmed_at) {
        // User exists from a prior unconfirmed invite — resend the invite email
        const { error: resendErr } = await admin.auth.admin.inviteUserByEmail(effectiveEmail, {
          data: { full_name: guardianName, role: 'guardian' },
          redirectTo: `${siteUrl.replace(/\/$/, '')}/set-password`,
        });
        if (resendErr) {
          return new Response(
            JSON.stringify({ error: resendErr.message || 'Failed to resend guardian invitation' }),
            { status: 400, headers: corsHeaders }
          );
        }
      } else {
        dispatchMessage = `Linked to existing confirmed account (${effectiveEmail}). They can sign in directly at /guardian/login.`;
      }
      authUserId = existingUser.id;
    } else {
      const { data: inviteData, error: inviteErr } = await admin.auth.admin.inviteUserByEmail(effectiveEmail, {
        data: { full_name: guardianName, role: 'guardian' },
        redirectTo: `${siteUrl.replace(/\/$/, '')}/set-password`,
      });

      if (inviteErr || !inviteData?.user) {
        return new Response(
          JSON.stringify({ error: inviteErr?.message || 'Failed to generate guardian invitation' }),
          { status: 400, headers: corsHeaders }
        );
      }
      authUserId = inviteData.user.id;
    }

    // Update guardian record with auth user_id and invited_at
    const nowIso = new Date().toISOString();
    const { error: linkError } = await admin
      .from('guardians')
      .update({
        user_id: authUserId,
        invited_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', guardian_id);

    if (linkError) throw linkError;

    return new Response(
      JSON.stringify({
        success: true,
        user_id: authUserId,
        invited_at: nowIso,
        message: dispatchMessage,
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    return new Response(
      JSON.stringify({ error: message }),
      { status: 500, headers: corsHeaders }
    );
  }
});
