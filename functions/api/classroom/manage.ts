import {
  Env,
  CORS_HEADERS,
  jsonResponse,
  uid,
  ensureClassroomSchema,
  normalizeClassCode,
  inferGradeBand,
  resolveNationCode,
  resolveStateCode,
  makeCode,
  invalidateLeaderboardCache,
} from '../lib/classroom-db';

export const onRequestOptions: PagesFunction = async () => new Response(null, { headers: CORS_HEADERS });

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (!env?.DB) {
    return jsonResponse({ success: false, error: 'Database not configured' }, 503);
  }
  await ensureClassroomSchema(env.DB);

  const url = new URL(request.url);
  const action = url.searchParams.get('action') || 'all';
  const classroomCode = url.searchParams.get('classroom_code') ? normalizeClassCode(url.searchParams.get('classroom_code')!) : '';

  if (action === 'schools') {
    const res = await env.DB.prepare(
      `SELECT sc.id, sc.code, sc.name, sc.place, sc.is_home_learners,
              d.name AS district, st.name AS state, n.name AS nation
       FROM schools sc
       JOIN districts d ON d.id = sc.district_id
       JOIN states st ON st.id = d.state_id
       JOIN nations n ON n.code = st.nation_code
       ORDER BY sc.is_home_learners ASC, sc.name ASC
       LIMIT 200`
    ).all();
    return jsonResponse({ success: true, schools: res.results || [] });
  }

  if (action === 'assignments') {
    const res = classroomCode
      ? await env.DB.prepare('SELECT * FROM classroom_assignments WHERE classroom_code = ? ORDER BY scheduled_date DESC, created_at DESC LIMIT 100').bind(classroomCode).all()
      : await env.DB.prepare('SELECT * FROM classroom_assignments ORDER BY scheduled_date DESC, created_at DESC LIMIT 100').all();
    return jsonResponse({ success: true, assignments: res.results || [] });
  }

  const [clsRes, assignRes, schoolsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT c.*, sc.name AS school_name, sc.code AS school_code
       FROM classrooms c
       LEFT JOIN schools sc ON sc.id = c.school_id
       ORDER BY c.created_at DESC LIMIT 100`
    ).all(),
    classroomCode
      ? env.DB.prepare('SELECT * FROM classroom_assignments WHERE classroom_code = ? ORDER BY scheduled_date DESC, created_at DESC LIMIT 100').bind(classroomCode).all()
      : env.DB.prepare('SELECT * FROM classroom_assignments ORDER BY scheduled_date DESC, created_at DESC LIMIT 100').all(),
    env.DB.prepare(
      `SELECT sc.id, sc.code, sc.name, sc.place, sc.is_home_learners,
              d.name AS district, st.name AS state, n.name AS nation
       FROM schools sc
       JOIN districts d ON d.id = sc.district_id
       JOIN states st ON st.id = d.state_id
       JOIN nations n ON n.code = st.nation_code
       ORDER BY sc.name ASC LIMIT 200`
    ).all(),
  ]);

  return jsonResponse({
    success: true,
    classrooms: clsRes.results || [],
    assignments: assignRes.results || [],
    schools: schoolsRes.results || [],
  });
};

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

  const action = String(body.action || '');

  if (action === 'create_classroom') {
    const className = String(body.className || '').trim();
    const subject = String(body.subject || 'Moral Stories').trim();
    const teacherName = String(body.teacherName || '').trim();
    const code = normalizeClassCode(String(body.code || `CLASS-${Math.floor(100 + Math.random() * 900)}`));
    const schoolName = String(body.schoolName || 'Community School').trim();
    const place = String(body.place || 'General').trim();
    const district = String(body.district || 'General').trim();
    const state = String(body.state || 'Tamil Nadu').trim();
    const nation = String(body.nation || 'India').trim();
    const gradeBand = inferGradeBand(className, body.gradeBand ? String(body.gradeBand) : undefined);

    if (!className || !teacherName || !code) {
      return jsonResponse({ success: false, error: 'Class name, teacher name, and class code are required' }, 400);
    }

    const nationCode = resolveNationCode(nation);
    await env.DB.prepare('INSERT OR IGNORE INTO nations (code, name) VALUES (?, ?)').bind(nationCode, nation).run();
    const stateCode = resolveStateCode(state);
    const stateId = `${nationCode}_${stateCode}`;
    await env.DB.prepare('INSERT OR IGNORE INTO states (id, nation_code, code, name) VALUES (?, ?, ?, ?)').bind(stateId, nationCode, stateCode, state).run();
    const districtId = `${stateId}_${makeCode(district, 16)}`;
    await env.DB.prepare('INSERT OR IGNORE INTO districts (id, state_id, name) VALUES (?, ?, ?)').bind(districtId, stateId, district).run();

    let schoolRow = await env.DB.prepare('SELECT id FROM schools WHERE district_id = ? AND LOWER(name) = LOWER(?) LIMIT 1').bind(districtId, schoolName).first() as { id: string } | null;
    if (!schoolRow) {
      const seqKey = `SCHOOL_${nationCode}_${stateCode}`;
      await env.DB.prepare('INSERT INTO register_sequences (seq_key, last_serial) VALUES (?, 1) ON CONFLICT(seq_key) DO UPDATE SET last_serial = last_serial + 1').bind(seqKey).run();
      const seqRow = await env.DB.prepare('SELECT last_serial FROM register_sequences WHERE seq_key = ?').bind(seqKey).first() as { last_serial: number };
      const schoolCode = `S${String(seqRow.last_serial).padStart(4, '0')}`;
      const schoolId = uid('sch');
      await env.DB.prepare('INSERT INTO schools (id, district_id, code, name, place) VALUES (?, ?, ?, ?, ?)').bind(schoolId, districtId, schoolCode, schoolName, place).run();
      schoolRow = { id: schoolId };
    }

    const existingCls = await env.DB.prepare('SELECT id FROM classrooms WHERE code = ?').bind(code).first();
    if (existingCls) {
      return jsonResponse({ success: false, error: `Class code ${code} already exists. Please choose another.` }, 409);
    }

    const clsId = uid('cls');
    await env.DB.prepare(
      'INSERT INTO classrooms (id, school_id, code, class_name, grade_band, subject, teacher_name) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(clsId, schoolRow.id, code, className, gradeBand, subject, teacherName).run();

    return jsonResponse({ success: true, classroom: { id: clsId, code, class_name: className, grade_band: gradeBand, subject, teacher_name: teacherName, school_name: schoolName } }, 201);
  }

  if (action === 'assign_story') {
    const classroomCode = normalizeClassCode(String(body.classroomCode || ''));
    const storyId = String(body.storyId || '').trim();
    const storyTitle = String(body.storyTitle || '').trim();
    const storyUrl = String(body.storyUrl || '').trim();
    const collection = String(body.collection || '').trim();
    const scheduledDate = String(body.scheduledDate || new Date().toISOString().slice(0, 10)).trim();

    if (!classroomCode || !storyId || !storyTitle || !storyUrl) {
      return jsonResponse({ success: false, error: 'Missing assignment details' }, 400);
    }

    const id = uid('asg');
    await env.DB.prepare(
      'INSERT INTO classroom_assignments (id, classroom_code, story_id, story_title, story_url, collection, scheduled_date) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(id, classroomCode, storyId, storyTitle, storyUrl, collection, scheduledDate).run();

    return jsonResponse({ success: true, assignment: { id, classroom_code: classroomCode, story_id: storyId, story_title: storyTitle, story_url: storyUrl, collection, scheduled_date: scheduledDate } }, 201);
  }

  if (action === 'update_visibility') {
    const classroomCode = normalizeClassCode(String(body.classroomCode || ''));
    const visibleLevels = body.visibleLevels || {};
    if (!classroomCode) {
      return jsonResponse({ success: false, error: 'classroomCode is required' }, 400);
    }

    const cleanLevels = {
      class: Boolean(visibleLevels.class ?? true),
      school: Boolean(visibleLevels.school ?? true),
      district: Boolean(visibleLevels.district ?? false),
      state: Boolean(visibleLevels.state ?? false),
      national: Boolean(visibleLevels.national ?? false),
      international: Boolean(visibleLevels.international ?? false),
    };

    await env.DB.prepare('UPDATE classrooms SET visible_levels_json = ? WHERE code = ?').bind(JSON.stringify(cleanLevels), classroomCode).run();
    await invalidateLeaderboardCache(env.DB);
    return jsonResponse({ success: true, visibleLevels: cleanLevels });
  }

  return jsonResponse({ success: false, error: 'Unknown action' }, 400);
};
