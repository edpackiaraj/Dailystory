import {
  Env,
  CORS_HEADERS,
  jsonResponse,
  uid,
  ensureClassroomSchema,
  hasProfanity,
  normalizeClassCode,
  inferGradeBand,
  resolveNationCode,
  resolveStateCode,
  makeCode,
  computeLevel,
  getDeviceHash,
  recalculateStudentRanks,
} from '../lib/classroom-db';

export const onRequestOptions: PagesFunction = async () => new Response(null, { headers: CORS_HEADERS });

async function buildStudentProfile(db: D1Database, studentId: string) {
  const row = await db.prepare(
    `SELECT s.*,
            sc.name AS school_name, sc.code AS school_code, sc.is_home_learners, sc.under13_wider_approved,
            d.name AS district_name,
            st.name AS state_name, st.code AS state_code,
            n.name AS nation_name,
            c.visible_levels_json,
            ss.stories_read, ss.stories_listened, ss.quizzes_taken, ss.correct_answers,
            ss.total_questions_answered, ss.accuracy_pct, ss.total_points,
            ss.points_this_week, ss.points_last_week, ss.points_this_month,
            ss.current_streak, ss.longest_streak, ss.level_name, ss.badges_earned_count,
            ss.rank_class, ss.rank_school, ss.rank_district, ss.rank_state, ss.rank_nation, ss.rank_world,
            ss.last_active
     FROM students s
     JOIN schools sc ON sc.id = s.school_id
     JOIN districts d ON d.id = s.district_id
     JOIN states st ON st.id = s.state_id
     JOIN nations n ON n.code = s.nation_code
     LEFT JOIN classrooms c ON c.code = s.classroom_code
     LEFT JOIN student_success ss ON ss.student_id = s.id
     WHERE s.id = ? AND s.is_deleted = 0`
  ).bind(studentId).first() as any;

  if (!row) return null;

  const badgesRes = await db.prepare(
    'SELECT badge_key, badge_name, earned_at FROM badges WHERE student_id = ? ORDER BY earned_at ASC'
  ).bind(studentId).all();

  const totalPts = Number(row.total_points || 0);
  const levelInfo = computeLevel(totalPts);

  // Compute percentiles at each level
  const getPercentile = async (whereSql: string, params: unknown[], rankVal: number | null) => {
    const cntRow = await db.prepare(
      `SELECT COUNT(*) AS total FROM students s WHERE s.is_deleted = 0 AND ${whereSql}`
    ).bind(...params).first() as { total: number } | null;
    const total = Math.max(1, cntRow?.total || 1);
    const rank = rankVal || 1;
    const topPct = Math.max(1, Math.min(100, Math.round((rank / total) * 100)));
    return { rank, total, topPct };
  };

  const [pClass, pSchool, pDistrict, pState, pNation, pWorld] = await Promise.all([
    row.classroom_code
      ? getPercentile('s.classroom_code = ?', [row.classroom_code], row.rank_class)
      : getPercentile('s.school_id = ? AND s.class_name = ?', [row.school_id, row.class_name], row.rank_class),
    getPercentile('s.school_id = ?', [row.school_id], row.rank_school),
    getPercentile('s.district_id = ?', [row.district_id], row.rank_district),
    getPercentile('s.state_id = ?', [row.state_id], row.rank_state),
    getPercentile('s.nation_code = ?', [row.nation_code], row.rank_nation),
    getPercentile('1 = 1', [], row.rank_world),
  ]);

  let visibleLevels = { class: true, school: true, district: false, state: false, national: false, international: false };
  try {
    if (row.visible_levels_json) visibleLevels = { ...visibleLevels, ...JSON.parse(row.visible_levels_json) };
  } catch {}
  if (row.age_under_13 && !row.under13_wider_approved) {
    visibleLevels.district = false;
    visibleLevels.state = false;
    visibleLevels.national = false;
    visibleLevels.international = false;
  }

  return {
    id: row.id,
    registerNumber: row.register_number,
    shortCode: row.short_code,
    fullName: row.full_name,
    nickname: row.nickname,
    className: row.class_name,
    gradeBand: row.grade_band,
    classroomCode: row.classroom_code,
    schoolName: row.school_name,
    schoolCode: row.school_code,
    isHomeLearners: Boolean(row.is_home_learners),
    place: row.place,
    districtName: row.district_name,
    stateName: row.state_name,
    nationName: row.nation_name,
    nationCode: row.nation_code,
    ageUnder13: Boolean(row.age_under_13),
    under13WiderApproved: Boolean(row.under13_wider_approved),
    visibleLevels,
    registeredAt: row.registered_at,
    stats: {
      storiesRead: row.stories_read || 0,
      storiesListened: row.stories_listened || 0,
      quizzesTaken: row.quizzes_taken || 0,
      correctAnswers: row.correct_answers || 0,
      accuracyPct: Math.round(row.accuracy_pct || 0),
      totalPoints: totalPts,
      pointsThisWeek: row.points_this_week || 0,
      pointsThisMonth: row.points_this_month || 0,
      currentStreak: row.current_streak || 0,
      longestStreak: row.longest_streak || 0,
      level: levelInfo,
      badges: badgesRes.results || [],
      ranks: {
        class: pClass,
        school: pSchool,
        district: pDistrict,
        state: pState,
        national: pNation,
        international: pWorld,
      },
      lastActive: row.last_active,
    },
  };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (!env?.DB) {
    return jsonResponse({ success: false, error: 'Database not configured' }, 503);
  }
  await ensureClassroomSchema(env.DB);

  const url = new URL(request.url);
  const regNo = (url.searchParams.get('register_number') || '').trim().toUpperCase();
  const studentId = (url.searchParams.get('student_id') || '').trim();

  if (!regNo && !studentId) {
    return jsonResponse({ success: false, error: 'Provide register_number or student_id' }, 400);
  }

  let foundId = studentId;
  if (!foundId && regNo) {
    const match = await env.DB.prepare(
      `SELECT id FROM students WHERE (UPPER(register_number) = ? OR UPPER(short_code) = ?) AND is_deleted = 0 ORDER BY registered_at DESC LIMIT 1`
    ).bind(regNo, regNo).first() as { id: string } | null;
    if (!match) {
      return jsonResponse({ success: false, error: 'Register number not found. Please check your code or register as a new student.' }, 404);
    }
    foundId = match.id;
  }

  const profile = await buildStudentProfile(env.DB, foundId);
  if (!profile) {
    return jsonResponse({ success: false, error: 'Student not found' }, 404);
  }

  return jsonResponse({ success: true, student: profile });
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
    return jsonResponse({ success: false, error: 'Invalid JSON body' }, 400);
  }

  const fullName = String(body.fullName || '').trim();
  const className = String(body.className || '').trim();
  const schoolInput = String(body.school || '').trim();
  const place = String(body.place || '').trim();
  const district = String(body.district || '').trim();
  const state = String(body.state || '').trim();
  const nation = String(body.nation || '').trim();
  const nickname = String(body.nickname || '').trim();
  const classroomCode = body.classroomCode ? normalizeClassCode(String(body.classroomCode)) : '';
  const gradeBand = inferGradeBand(className, body.gradeBand ? String(body.gradeBand) : undefined);
  const ageUnder13 = body.ageUnder13 === false ? 0 : 1;
  const parentConsent = Boolean(body.parentConsent);
  const isHomeLearner = Boolean(body.isHomeLearner) || schoolInput.toLowerCase() === 'home learners';

  // Validate required fields
  const missing: string[] = [];
  if (!fullName) missing.push('Full Name');
  if (!className) missing.push('Class/Grade');
  if (!schoolInput && !isHomeLearner) missing.push('School');
  if (!place) missing.push('Place');
  if (!district) missing.push('District');
  if (!state) missing.push('State');
  if (!nation) missing.push('Nation');
  if (!nickname) missing.push('Public Nickname');

  if (missing.length > 0) {
    return jsonResponse({ success: false, error: `Please fill all required fields: ${missing.join(', ')}` }, 400);
  }

  if (!parentConsent) {
    return jsonResponse({ success: false, error: 'School or parent consent is required to register.' }, 400);
  }

  if (hasProfanity(nickname) || hasProfanity(fullName)) {
    return jsonResponse({ success: false, error: 'Please choose a kind, school-appropriate nickname and name.' }, 400);
  }

  // 1. Resolve Nation -> State -> District -> School
  const nationCode = resolveNationCode(nation);
  await env.DB.prepare('INSERT OR IGNORE INTO nations (code, name) VALUES (?, ?)').bind(nationCode, nation).run();

  const stateCode = resolveStateCode(state);
  const stateId = `${nationCode}_${stateCode}`;
  await env.DB.prepare('INSERT OR IGNORE INTO states (id, nation_code, code, name) VALUES (?, ?, ?, ?)').bind(stateId, nationCode, stateCode, state).run();

  const districtSlug = makeCode(district, 16);
  const districtId = `${stateId}_${districtSlug}`;
  await env.DB.prepare('INSERT OR IGNORE INTO districts (id, state_id, name) VALUES (?, ?, ?)').bind(districtId, stateId, district).run();

  const schoolName = isHomeLearner ? `Home Learners (${district})` : schoolInput;
  let schoolRow = await env.DB.prepare(
    'SELECT id, code FROM schools WHERE district_id = ? AND LOWER(name) = LOWER(?) LIMIT 1'
  ).bind(districtId, schoolName).first() as { id: string; code: string } | null;

  if (!schoolRow) {
    const seqKey = `SCHOOL_${nationCode}_${stateCode}`;
    await env.DB.prepare(
      'INSERT INTO register_sequences (seq_key, last_serial) VALUES (?, 1) ON CONFLICT(seq_key) DO UPDATE SET last_serial = last_serial + 1'
    ).bind(seqKey).run();
    const seqRow = await env.DB.prepare('SELECT last_serial FROM register_sequences WHERE seq_key = ?').bind(seqKey).first() as { last_serial: number };
    const schoolCode = isHomeLearner
      ? `HL${String(seqRow.last_serial).padStart(3, '0')}`
      : `S${String(seqRow.last_serial).padStart(4, '0')}`;
    const schoolId = uid('sch');
    await env.DB.prepare(
      'INSERT INTO schools (id, district_id, code, name, place, is_home_learners) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(schoolId, districtId, schoolCode, schoolName, place, isHomeLearner ? 1 : 0).run();
    schoolRow = { id: schoolId, code: schoolCode };
  }

  // 2. Duplicate check: same name + same class + same school
  const dup = await env.DB.prepare(
    `SELECT register_number, short_code FROM students
     WHERE school_id = ? AND LOWER(TRIM(full_name)) = LOWER(TRIM(?)) AND UPPER(TRIM(class_name)) = UPPER(TRIM(?)) AND is_deleted = 0
     LIMIT 1`
  ).bind(schoolRow.id, fullName, className).first() as { register_number: string; short_code: string } | null;

  if (dup) {
    return jsonResponse({
      success: false,
      duplicate: true,
      error: `Already registered? A student named "${fullName}" in class "${className}" at "${schoolName}" is already registered (${dup.short_code}). Please sign in with your Register Number.`,
      existingShortCode: dup.short_code,
    }, 409);
  }

  // 3. Ensure classroom exists if classroomCode provided
  if (classroomCode) {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO classrooms (id, school_id, code, class_name, grade_band, subject, teacher_name)
       VALUES (?, ?, ?, ?, ?, 'General Reading', 'Class Teacher')`
    ).bind(uid('cls'), schoolRow.id, classroomCode, className, gradeBand).run();
  }

  // 4. Generate unique never-reused register number: <NationCode>-<StateCode>-<SchoolCode>-<Class>-<3-digit serial>
  const classCodePart = normalizeClassCode(className).slice(0, 8);
  const studentSeqKey = `STU_${schoolRow.code}_${classCodePart}`;
  await env.DB.prepare(
    'INSERT INTO register_sequences (seq_key, last_serial) VALUES (?, 1) ON CONFLICT(seq_key) DO UPDATE SET last_serial = last_serial + 1'
  ).bind(studentSeqKey).run();
  const stuSeqRow = await env.DB.prepare('SELECT last_serial FROM register_sequences WHERE seq_key = ?').bind(studentSeqKey).first() as { last_serial: number };
  const serialStr = String(stuSeqRow.last_serial).padStart(3, '0');

  const shortCode = `${classCodePart}-${serialStr}`;
  const registerNumber = `${nationCode}-${stateCode}-${schoolRow.code}-${shortCode}`;
  const studentId = uid('stu');
  const deviceHash = await getDeviceHash(request);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO students (
        id, register_number, short_code, full_name, nickname, class_name, grade_band,
        classroom_code, school_id, place, district_id, state_id, nation_code,
        age_under_13, parent_consent, device_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).bind(
      studentId, registerNumber, shortCode, fullName, nickname, className, gradeBand,
      classroomCode || null, schoolRow.id, place, districtId, stateId, nationCode,
      ageUnder13, deviceHash
    ),
    env.DB.prepare(
      `INSERT INTO student_success (student_id, level_name, success_status) VALUES (?, 'Bronze Reader', 'Good')`
    ).bind(studentId),
  ]);

  await recalculateStudentRanks(env.DB, studentId);
  const profile = await buildStudentProfile(env.DB, studentId);

  return jsonResponse({
    success: true,
    student: profile,
    message: `Welcome, ${nickname}! Your Register Number is ${registerNumber} (Short: ${shortCode}).`,
  }, 201);
};
