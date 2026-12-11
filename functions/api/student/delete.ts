import {
  Env,
  CORS_HEADERS,
  jsonResponse,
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
  const registerNumber = String(body.registerNumber || '').trim().toUpperCase();

  if (!studentId || !registerNumber) {
    return jsonResponse({ success: false, error: 'studentId and registerNumber are required' }, 400);
  }

  const student = await env.DB.prepare(
    'SELECT id FROM students WHERE id = ? AND UPPER(register_number) = ? AND is_deleted = 0'
  ).bind(studentId, registerNumber).first();

  if (!student) {
    return jsonResponse({ success: false, error: 'Matching student account not found' }, 404);
  }

  // Anonymize & mark deleted while keeping register_number reserved so it is never reused
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE students SET is_deleted = 1, full_name = '[Deleted]', nickname = 'Deleted', place = '[Deleted]', device_hash = NULL WHERE id = ?`
    ).bind(studentId),
    env.DB.prepare('DELETE FROM points_ledger WHERE student_id = ?').bind(studentId),
    env.DB.prepare('DELETE FROM badges WHERE student_id = ?').bind(studentId),
    env.DB.prepare('DELETE FROM quiz_attempts WHERE student_id = ?').bind(studentId),
    env.DB.prepare('DELETE FROM story_listens WHERE student_id = ?').bind(studentId),
    env.DB.prepare('DELETE FROM student_success WHERE student_id = ?').bind(studentId),
  ]);

  await invalidateLeaderboardCache(env.DB);
  return jsonResponse({ success: true, message: 'Your student data has been permanently removed from our servers.' });
};
