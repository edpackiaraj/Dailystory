import {
  Env,
  CORS_HEADERS,
  jsonResponse,
  ensureClassroomSchema,
  verifyAdminAuth,
  getAdminThresholds,
  computeSuccessStatus,
  recalculateStudentRanks,
  invalidateLeaderboardCache,
} from '../lib/classroom-db';

export const onRequestOptions: PagesFunction = async () => new Response(null, { headers: CORS_HEADERS });

function csvCell(val: unknown): string {
  const s = String(val ?? '').replace(/"/g, '""');
  return `"${s}"`;
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (!env?.DB) {
    return jsonResponse({ success: false, error: 'Database not configured' }, 503);
  }
  await ensureClassroomSchema(env.DB);

  const auth = verifyAdminAuth(request, env);
  if (!auth.authorized) {
    return jsonResponse({ success: false, error: 'Unauthorized. Invalid teacher or admin password.' }, 401);
  }

  const url = new URL(request.url);
  const format = url.searchParams.get('format') || 'json';
  const filterClass = url.searchParams.get('class_code') || '';

  const whereParts: string[] = ['s.is_deleted = 0'];
  const params: unknown[] = [];

  if (auth.role === 'teacher' && auth.scope) {
    whereParts.push('s.classroom_code = ?');
    params.push(auth.scope.toUpperCase());
  } else if (auth.role === 'school_admin' && auth.scope) {
    whereParts.push('sc.code = ?');
    params.push(auth.scope.toUpperCase());
  } else if (filterClass && filterClass !== 'ALL') {
    whereParts.push('s.classroom_code = ?');
    params.push(filterClass.toUpperCase());
  }

  const rowsRes = await env.DB.prepare(
    `SELECT s.id, s.register_number, s.short_code, s.full_name, s.nickname, s.class_name, s.classroom_code,
            s.place, s.registered_at,
            sc.name AS school_name, sc.code AS school_code, sc.under13_wider_approved,
            d.name AS district_name, st.name AS state_name, n.name AS nation_name,
            ss.stories_read, ss.stories_listened, ss.quizzes_taken, ss.correct_answers,
            ss.accuracy_pct, ss.total_points, ss.current_streak, ss.level_name,
            ss.badges_earned_count, ss.rank_class, ss.rank_school, ss.rank_district,
            ss.rank_state, ss.rank_nation, ss.rank_world, ss.success_status, ss.last_active
     FROM students s
     JOIN schools sc ON sc.id = s.school_id
     JOIN districts d ON d.id = s.district_id
     JOIN states st ON st.id = s.state_id
     JOIN nations n ON n.code = s.nation_code
     LEFT JOIN student_success ss ON ss.student_id = s.id
     WHERE ${whereParts.join(' AND ')}
     ORDER BY ss.total_points DESC, s.registered_at DESC
     LIMIT 1000`
  ).bind(...params).all();

  const rows = (rowsRes.results || []) as any[];

  if (format === 'csv') {
    const headers = [
      // Group A (Details)
      'Name', 'Register Number', 'Class', 'School', 'Place', 'District', 'State', 'Nation', 'Registered On',
      // Group B (SUCCESS)
      'Stories Read', 'Stories Listened', 'Quizzes Taken', 'Correct Answers', 'Accuracy %',
      'Total Points', 'Current Streak', 'Level', 'Badges Earned',
      'Rank in Class', 'Rank in School', 'Rank in District', 'Rank in State', 'Rank in Nation', 'Rank in World',
      'Success Status', 'Last Active',
    ];
    const lines = [headers.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push([
        r.full_name, r.register_number, r.class_name, r.school_name, r.place, r.district_name, r.state_name, r.nation_name, r.registered_at,
        r.stories_read ?? 0, r.stories_listened ?? 0, r.quizzes_taken ?? 0, r.correct_answers ?? 0, `${Math.round(r.accuracy_pct ?? 0)}%`,
        r.total_points ?? 0, r.current_streak ?? 0, r.level_name ?? 'Bronze Reader', r.badges_earned_count ?? 0,
        r.rank_class ?? '-', r.rank_school ?? '-', r.rank_district ?? '-', r.rank_state ?? '-', r.rank_nation ?? '-', r.rank_world ?? '-',
        r.success_status ?? 'Good', r.last_active ?? '',
      ].map(csvCell).join(','));
    }
    // UTF-8 BOM for Excel & Google Sheets compatibility
    const csvBody = '\uFEFF' + lines.join('\r\n');
    return new Response(csvBody, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="DailyTale_Student_Success_${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    });
  }

  const [thresholds, flaggedRes, schoolsRes] = await Promise.all([
    getAdminThresholds(env.DB),
    env.DB.prepare(
      `SELECT qa.id, qa.student_id, qa.story_title, qa.correct_count, qa.total_questions, qa.duration_ms,
              qa.points_awarded, qa.flag_reason, qa.created_at, s.full_name, s.register_number, s.classroom_code
       FROM quiz_attempts qa
       JOIN students s ON s.id = qa.student_id
       WHERE qa.review_status = 'flagged' AND s.is_deleted = 0
       ORDER BY qa.created_at DESC LIMIT 50`
    ).all(),
    env.DB.prepare(
      'SELECT id, code, name, place, under13_wider_approved FROM schools ORDER BY name ASC LIMIT 200'
    ).all(),
  ]);

  return jsonResponse({
    success: true,
    role: auth.role,
    rows,
    thresholds,
    flaggedAttempts: flaggedRes.results || [],
    schools: schoolsRes.results || [],
  });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (!env?.DB) {
    return jsonResponse({ success: false, error: 'Database not configured' }, 503);
  }
  await ensureClassroomSchema(env.DB);

  const auth = verifyAdminAuth(request, env);
  if (!auth.authorized) {
    return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ success: false, error: 'Invalid JSON' }, 400);
  }

  const action = String(body.action || '');

  if (action === 'update_thresholds') {
    if (auth.role !== 'super_admin') {
      return jsonResponse({ success: false, error: 'Only super admin can update thresholds' }, 403);
    }
    const keys = [
      'excellent_min_accuracy',
      'good_min_accuracy',
      'needs_support_max_accuracy',
      'active_days_window',
      'min_group_active_students',
      'cache_ttl_seconds',
    ];
    const stmts: D1PreparedStatement[] = [];
    for (const k of keys) {
      if (body[k] !== undefined) {
        stmts.push(
          env.DB.prepare('INSERT INTO admin_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP').bind(k, String(Number(body[k])))
        );
      }
    }
    if (stmts.length > 0) await env.DB.batch(stmts);

    const thresholds = await getAdminThresholds(env.DB);
    const allStudents = await env.DB.prepare('SELECT student_id, accuracy_pct, points_this_week, points_last_week, last_active FROM student_success').all();
    const updStmts: D1PreparedStatement[] = [];
    for (const row of (allStudents.results || []) as any[]) {
      const status = computeSuccessStatus(row.accuracy_pct, row.points_this_week, row.points_last_week, row.last_active, thresholds);
      updStmts.push(env.DB.prepare('UPDATE student_success SET success_status = ? WHERE student_id = ?').bind(status, row.student_id));
    }
    if (updStmts.length > 0) await env.DB.batch(updStmts);
    await invalidateLeaderboardCache(env.DB);

    return jsonResponse({ success: true, thresholds });
  }

  if (action === 'review_attempt') {
    const attemptId = String(body.attemptId || '');
    const decision = body.decision === 'approve' ? 'approved' : 'rejected';
    const qa = await env.DB.prepare('SELECT student_id, story_id FROM quiz_attempts WHERE id = ?').bind(attemptId).first() as { student_id: string; story_id: string } | null;
    if (!qa) return jsonResponse({ success: false, error: 'Attempt not found' }, 404);

    if (decision === 'approved') {
      await env.DB.batch([
        env.DB.prepare("UPDATE quiz_attempts SET review_status = 'approved', is_flagged = 0 WHERE id = ?").bind(attemptId),
        env.DB.prepare('UPDATE points_ledger SET is_held = 0 WHERE student_id = ? AND story_id = ?').bind(qa.student_id, qa.story_id),
      ]);
    } else {
      await env.DB.batch([
        env.DB.prepare("UPDATE quiz_attempts SET review_status = 'rejected' WHERE id = ?").bind(attemptId),
        env.DB.prepare('DELETE FROM points_ledger WHERE student_id = ? AND story_id = ? AND is_held = 1').bind(qa.student_id, qa.story_id),
      ]);
    }

    const tot = await env.DB.prepare('SELECT COALESCE(SUM(points), 0) AS pts FROM points_ledger WHERE student_id = ? AND is_held = 0').bind(qa.student_id).first() as { pts: number };
    await env.DB.prepare('UPDATE student_success SET total_points = ? WHERE student_id = ?').bind(tot.pts, qa.student_id).run();
    await recalculateStudentRanks(env.DB, qa.student_id);
    await invalidateLeaderboardCache(env.DB);
    return jsonResponse({ success: true, decision });
  }

  if (action === 'approve_under13_wider') {
    if (auth.role === 'teacher') {
      return jsonResponse({ success: false, error: 'Only school admin or super admin can approve under-13 wider boards' }, 403);
    }
    const schoolId = String(body.schoolId || '');
    const approved = body.approved ? 1 : 0;
    await env.DB.prepare('UPDATE schools SET under13_wider_approved = ? WHERE id = ?').bind(approved, schoolId).run();
    await invalidateLeaderboardCache(env.DB);
    return jsonResponse({ success: true, schoolId, approved: Boolean(approved) });
  }

  return jsonResponse({ success: false, error: 'Unknown action' }, 400);
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (!env?.DB) {
    return jsonResponse({ success: false, error: 'Database not configured' }, 503);
  }
  await ensureClassroomSchema(env.DB);

  const auth = verifyAdminAuth(request, env);
  if (!auth.authorized || auth.role === 'teacher') {
    return jsonResponse({ success: false, error: 'Only school admin or super admin can remove accounts' }, 403);
  }

  const url = new URL(request.url);
  const studentId = url.searchParams.get('student_id') || '';
  if (!studentId) {
    return jsonResponse({ success: false, error: 'student_id is required' }, 400);
  }

  await env.DB.batch([
    env.DB.prepare("UPDATE students SET is_deleted = 1, full_name = '[Removed]', nickname = 'Removed' WHERE id = ?").bind(studentId),
    env.DB.prepare('DELETE FROM points_ledger WHERE student_id = ?').bind(studentId),
    env.DB.prepare('DELETE FROM badges WHERE student_id = ?').bind(studentId),
    env.DB.prepare('DELETE FROM student_success WHERE student_id = ?').bind(studentId),
  ]);

  await invalidateLeaderboardCache(env.DB);
  return jsonResponse({ success: true, removedStudentId: studentId });
};
