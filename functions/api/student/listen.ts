import {
  Env,
  CORS_HEADERS,
  jsonResponse,
  uid,
  ensureClassroomSchema,
  invalidateLeaderboardCache,
} from '../lib/classroom-db';

export const onRequestOptions: PagesFunction = async () => new Response(null, { headers: CORS_HEADERS });

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (!env?.DB) {
    return jsonResponse({ success: false, error: 'Database not configured' }, 503);
  }
  await ensureClassroomSchema(env.DB);

  let body: any;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ success: false, error: 'Invalid JSON' }, 400);
  }

  const studentId = String(body.studentId || '').trim();
  const storyId = String(body.storyId || '').trim();
  const language = String(body.language || 'en').trim().slice(0, 10);

  if (!studentId || !storyId) {
    return jsonResponse({ success: false, error: 'studentId and storyId are required' }, 400);
  }

  const student = await env.DB.prepare('SELECT id FROM students WHERE id = ? AND is_deleted = 0').bind(studentId).first();
  if (!student) {
    return jsonResponse({ success: false, error: 'Student not found' }, 404);
  }

  const existing = await env.DB.prepare('SELECT 1 FROM story_listens WHERE student_id = ? AND story_id = ?').bind(studentId, storyId).first();
  if (!existing) {
    await env.DB.prepare(
      'INSERT INTO story_listens (student_id, story_id, language) VALUES (?, ?, ?)'
    ).bind(studentId, storyId, language).run();

    await env.DB.prepare(
      `UPDATE student_success
       SET stories_listened = (SELECT COUNT(*) FROM story_listens WHERE student_id = ?),
           last_active = CURRENT_TIMESTAMP
       WHERE student_id = ?`
    ).bind(studentId, studentId).run();

    const ss = await env.DB.prepare('SELECT stories_listened FROM student_success WHERE student_id = ?').bind(studentId).first() as { stories_listened: number } | null;
    if (ss && ss.stories_listened >= 10) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO badges (id, student_id, badge_key, badge_name) VALUES (?, ?, 'listener_10', 'Listener')`
      ).bind(uid('bdg'), studentId).run();
      await env.DB.prepare(
        'UPDATE student_success SET badges_earned_count = (SELECT COUNT(*) FROM badges WHERE student_id = ?) WHERE student_id = ?'
      ).bind(studentId, studentId).run();
    }

    await invalidateLeaderboardCache(env.DB);
  }

  return jsonResponse({ success: true, verifiedListen: true });
};
