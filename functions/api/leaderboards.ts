import {
  Env,
  CORS_HEADERS,
  jsonResponse,
  ensureClassroomSchema,
  getMondayWeekKey,
  getMonthKey,
  getAdminThresholds,
  computeLevel,
} from './lib/classroom-db';

export const onRequestOptions: PagesFunction = async () => new Response(null, { headers: CORS_HEADERS });

type BoardLevel = 'class' | 'school' | 'district' | 'state' | 'national' | 'international';
type TimePeriod = 'week' | 'month' | 'all';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (!env?.DB) {
    return jsonResponse({ success: false, error: 'Database not configured' }, 503);
  }
  await ensureClassroomSchema(env.DB);

  const url = new URL(request.url);
  const level = (url.searchParams.get('level') || 'class') as BoardLevel;
  const period = (url.searchParams.get('period') || 'week') as TimePeriod;
  const gradeBand = url.searchParams.get('grade_band') || 'ALL';
  const studentId = url.searchParams.get('student_id') || '';

  // Optional scope overrides
  let classroomCode = url.searchParams.get('classroom_code') || '';
  let schoolId = url.searchParams.get('school_id') || '';
  let districtId = url.searchParams.get('district_id') || '';
  let stateId = url.searchParams.get('state_id') || '';
  let nationCode = url.searchParams.get('nation_code') || '';
  let scopeLabel = 'Global';

  let studentRow: any = null;
  let blockedReason: string | null = null;

  if (studentId) {
    studentRow = await env.DB.prepare(
      `SELECT s.*, sc.name AS school_name, sc.is_home_learners, sc.under13_wider_approved,
              d.name AS district_name, st.name AS state_name, n.name AS nation_name,
              c.visible_levels_json
       FROM students s
       JOIN schools sc ON sc.id = s.school_id
       JOIN districts d ON d.id = s.district_id
       JOIN states st ON st.id = s.state_id
       JOIN nations n ON n.code = s.nation_code
       LEFT JOIN classrooms c ON c.code = s.classroom_code
       WHERE s.id = ? AND s.is_deleted = 0`
    ).bind(studentId).first() as any;

    if (studentRow) {
      classroomCode = classroomCode || studentRow.classroom_code || '';
      schoolId = schoolId || studentRow.school_id;
      districtId = districtId || studentRow.district_id;
      stateId = stateId || studentRow.state_id;
      nationCode = nationCode || studentRow.nation_code;

      // Check teacher visibility & under-13 protection
      let vis: Record<string, boolean> = { class: true, school: true, district: false, state: false, national: false, international: false };
      try {
        if (studentRow.visible_levels_json) vis = { ...vis, ...JSON.parse(studentRow.visible_levels_json) };
      } catch {}

      if (studentRow.age_under_13 && !studentRow.is_home_learners && !studentRow.under13_wider_approved && ['district', 'state', 'national', 'international'].includes(level)) {
        blockedReason = 'Wider leaderboards (District, State, National, International) require school-admin approval for under-13 students.';
      } else if (studentRow.classroom_code && vis[level] === false) {
        blockedReason = `Your teacher has currently turned off the ${level} leaderboard for your class.`;
      }
    }
  }

  if (blockedReason) {
    return jsonResponse({ success: true, blocked: true, message: blockedReason, level, period });
  }

  if (level === 'class') scopeLabel = classroomCode || (studentRow?.class_name || 'Class');
  else if (level === 'school') scopeLabel = studentRow?.school_name || 'School';
  else if (level === 'district') scopeLabel = studentRow?.district_name || 'District';
  else if (level === 'state') scopeLabel = studentRow?.state_name || 'State';
  else if (level === 'national') scopeLabel = studentRow?.nation_name || 'National';
  else scopeLabel = 'World';

  const thresholds = await getAdminThresholds(env.DB);
  const nowSec = Math.floor(Date.now() / 1000);
  const cacheKey = `lb:${level}:${period}:${gradeBand}:${classroomCode}:${schoolId}:${districtId}:${stateId}:${nationCode}`;

  const cached = await env.DB.prepare(
    'SELECT payload_json, expires_at FROM leaderboard_cache WHERE cache_key = ?'
  ).bind(cacheKey).first() as { payload_json: string; expires_at: number } | null;

  let boardData: any = null;
  if (cached && cached.expires_at > nowSec) {
    try {
      boardData = JSON.parse(cached.payload_json);
    } catch {}
  }

  if (!boardData) {
    // Build scope WHERE clause
    const whereParts: string[] = ['s.is_deleted = 0'];
    const whereParams: unknown[] = [];

    if (level === 'class') {
      if (classroomCode) {
        whereParts.push('s.classroom_code = ?');
        whereParams.push(classroomCode);
      } else if (schoolId && studentRow?.class_name) {
        whereParts.push('s.school_id = ? AND s.class_name = ?');
        whereParams.push(schoolId, studentRow.class_name);
      }
    } else if (level === 'school' && schoolId) {
      whereParts.push('s.school_id = ?');
      whereParams.push(schoolId);
    } else if (level === 'district' && districtId) {
      whereParts.push('s.district_id = ?');
      whereParams.push(districtId);
    } else if (level === 'state' && stateId) {
      whereParts.push('s.state_id = ?');
      whereParams.push(stateId);
    } else if (level === 'national' && nationCode) {
      whereParts.push('s.nation_code = ?');
      whereParams.push(nationCode);
    }

    if (gradeBand && gradeBand !== 'ALL') {
      whereParts.push('s.grade_band = ?');
      whereParams.push(gradeBand);
    }

    const whereSql = whereParts.join(' AND ');
    const pointsExpr = period === 'week'
      ? `COALESCE((SELECT SUM(pl.points) FROM points_ledger pl WHERE pl.student_id = s.id AND pl.week_key = '${getMondayWeekKey()}' AND pl.is_held = 0), 0)`
      : period === 'month'
      ? `COALESCE((SELECT SUM(pl.points) FROM points_ledger pl WHERE pl.student_id = s.id AND pl.month_key = '${getMonthKey()}' AND pl.is_held = 0), 0)`
      : `COALESCE(ss.total_points, 0)`;

    const hideSchool = ['state', 'national', 'international'].includes(level);

    // 1. Individual Top 10 (Privacy-safe: nickname + short_code + level ONLY; never full_name)
    const indRes = await env.DB.prepare(
      `SELECT s.id, s.nickname, s.short_code, s.grade_band,
              ${hideSchool ? "''" : 'sc.name'} AS school_label,
              ${pointsExpr} AS period_points,
              COALESCE(ss.total_points, 0) AS total_points,
              COALESCE(ss.current_streak, 0) AS current_streak,
              COALESCE(ss.stories_listened, 0) AS stories_listened
       FROM students s
       JOIN schools sc ON sc.id = s.school_id
       LEFT JOIN student_success ss ON ss.student_id = s.id
       WHERE ${whereSql}
       ORDER BY period_points DESC, ss.total_points DESC, s.registered_at ASC
       LIMIT 10`
    ).bind(...whereParams).all();

    const individualTop10 = (indRes.results || []).map((r: any, idx: number) => ({
      rank: idx + 1,
      studentId: r.id,
      nickname: r.nickname,
      shortCode: r.short_code,
      gradeBand: r.grade_band,
      level: computeLevel(Number(r.total_points || 0)).name,
      levelEmoji: computeLevel(Number(r.total_points || 0)).emoji,
      points: Number(r.period_points || 0),
      streak: Number(r.current_streak || 0),
    }));

    // 2. Group vs Group boards (ranked by AVERAGE points per active student; min 5 active students)
    const minGroup = thresholds.min_group_active_students || 5;
    let groupType = '';
    let groupJoin = '';
    let groupSelect = '';
    let groupBy = '';

    if (level === 'school' || level === 'district') {
      groupType = 'School vs School';
      groupJoin = 'JOIN schools g ON g.id = s.school_id';
      groupSelect = 'g.id AS group_id, g.name AS group_name';
      groupBy = 'g.id, g.name';
    } else if (level === 'state') {
      groupType = 'District vs District';
      groupJoin = 'JOIN districts g ON g.id = s.district_id';
      groupSelect = 'g.id AS group_id, g.name AS group_name';
      groupBy = 'g.id, g.name';
    } else if (level === 'national') {
      groupType = 'State vs State';
      groupJoin = 'JOIN states g ON g.id = s.state_id';
      groupSelect = 'g.id AS group_id, g.name AS group_name';
      groupBy = 'g.id, g.name';
    } else if (level === 'international') {
      groupType = 'Country vs Country';
      groupJoin = 'JOIN nations g ON g.code = s.nation_code';
      groupSelect = 'g.code AS group_id, g.name AS group_name';
      groupBy = 'g.code, g.name';
    }

    let groupBoard: any[] = [];
    if (groupType) {
      const grpWhere = whereParts.filter(p => !p.includes('s.grade_band')).join(' AND ');
      const grpParams = whereParams.slice(0, gradeBand !== 'ALL' ? whereParams.length - 1 : whereParams.length);
      const grpRes = await env.DB.prepare(
        `SELECT ${groupSelect},
                COUNT(DISTINCT CASE WHEN ${pointsExpr} > 0 THEN s.id END) AS active_students,
                ROUND(AVG(CASE WHEN ${pointsExpr} > 0 THEN ${pointsExpr} END), 1) AS avg_points
         FROM students s
         ${groupJoin}
         LEFT JOIN student_success ss ON ss.student_id = s.id
         WHERE ${grpWhere}
         GROUP BY ${groupBy}
         HAVING active_students >= ?
         ORDER BY avg_points DESC
         LIMIT 15`
      ).bind(...grpParams, minGroup).all();

      groupBoard = (grpRes.results || []).map((g: any, idx: number) => ({
        rank: idx + 1,
        groupName: g.group_name,
        activeStudents: Number(g.active_students || 0),
        avgPoints: Number(g.avg_points || 0),
      }));
    }

    // 3. Extra boards: Most Improved This Week, Longest Streak, Most Stories Listened
    const [improvedRes, streakRes, listenedRes] = await Promise.all([
      env.DB.prepare(
        `SELECT s.id, s.nickname, s.short_code, COALESCE(ss.total_points, 0) AS total_points,
                (COALESCE(ss.points_this_week, 0) - COALESCE(ss.points_last_week, 0)) AS improvement
         FROM students s
         LEFT JOIN student_success ss ON ss.student_id = s.id
         WHERE ${whereSql} AND (COALESCE(ss.points_this_week, 0) - COALESCE(ss.points_last_week, 0)) > 0
         ORDER BY improvement DESC
         LIMIT 10`
      ).bind(...whereParams).all(),
      env.DB.prepare(
        `SELECT s.id, s.nickname, s.short_code, COALESCE(ss.total_points, 0) AS total_points,
                COALESCE(ss.longest_streak, 0) AS longest_streak
         FROM students s
         LEFT JOIN student_success ss ON ss.student_id = s.id
         WHERE ${whereSql} AND COALESCE(ss.longest_streak, 0) > 0
         ORDER BY longest_streak DESC
         LIMIT 10`
      ).bind(...whereParams).all(),
      env.DB.prepare(
        `SELECT s.id, s.nickname, s.short_code, COALESCE(ss.total_points, 0) AS total_points,
                COALESCE(ss.stories_listened, 0) AS stories_listened
         FROM students s
         LEFT JOIN student_success ss ON ss.student_id = s.id
         WHERE ${whereSql} AND COALESCE(ss.stories_listened, 0) > 0
         ORDER BY stories_listened DESC
         LIMIT 10`
      ).bind(...whereParams).all(),
    ]);

    boardData = {
      level,
      period,
      gradeBand,
      scopeLabel,
      minGroupActiveStudents: minGroup,
      individualTop10,
      groupType,
      groupBoard,
      extraBoards: {
        mostImproved: (improvedRes.results || []).map((r: any, i: number) => ({
          rank: i + 1,
          nickname: r.nickname,
          shortCode: r.short_code,
          level: computeLevel(Number(r.total_points || 0)).name,
          value: `+${r.improvement} pts`,
        })),
        longestStreak: (streakRes.results || []).map((r: any, i: number) => ({
          rank: i + 1,
          nickname: r.nickname,
          shortCode: r.short_code,
          level: computeLevel(Number(r.total_points || 0)).name,
          value: `${r.longest_streak} days`,
        })),
        mostListened: (listenedRes.results || []).map((r: any, i: number) => ({
          rank: i + 1,
          nickname: r.nickname,
          shortCode: r.short_code,
          level: computeLevel(Number(r.total_points || 0)).name,
          value: `${r.stories_listened} stories`,
        })),
      },
      generatedAt: new Date().toISOString(),
    };

    const ttl = Math.max(300, Math.min(600, thresholds.cache_ttl_seconds || 420));
    await env.DB.prepare(
      'INSERT INTO leaderboard_cache (cache_key, payload_json, expires_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, expires_at = excluded.expires_at'
    ).bind(cacheKey, JSON.stringify(boardData), nowSec + ttl).run();
  }

  // Compute personal rank & percentile if studentId is provided
  let myStanding: any = null;
  if (studentRow) {
    const pointsExpr = period === 'week'
      ? `COALESCE((SELECT SUM(pl.points) FROM points_ledger pl WHERE pl.student_id = s.id AND pl.week_key = '${getMondayWeekKey()}' AND pl.is_held = 0), 0)`
      : period === 'month'
      ? `COALESCE((SELECT SUM(pl.points) FROM points_ledger pl WHERE pl.student_id = s.id AND pl.month_key = '${getMonthKey()}' AND pl.is_held = 0), 0)`
      : `COALESCE(ss.total_points, 0)`;

    const myPtsRow = await env.DB.prepare(
      `SELECT ${pointsExpr} AS my_pts, COALESCE(ss.total_points, 0) AS total_points
       FROM students s LEFT JOIN student_success ss ON ss.student_id = s.id
       WHERE s.id = ?`
    ).bind(studentRow.id).first() as { my_pts: number; total_points: number } | null;

    const myPts = Number(myPtsRow?.my_pts || 0);
    const scopeWhere =
      level === 'class' && studentRow.classroom_code ? 's.classroom_code = ?'
      : level === 'school' ? 's.school_id = ?'
      : level === 'district' ? 's.district_id = ?'
      : level === 'state' ? 's.state_id = ?'
      : level === 'national' ? 's.nation_code = ?'
      : '1 = 1';
    const scopeParam =
      level === 'class' && studentRow.classroom_code ? [studentRow.classroom_code]
      : level === 'school' ? [studentRow.school_id]
      : level === 'district' ? [studentRow.district_id]
      : level === 'state' ? [studentRow.state_id]
      : level === 'national' ? [studentRow.nation_code]
      : [];

    const totalRow = await env.DB.prepare(
      `SELECT COUNT(*) AS total FROM students s WHERE s.is_deleted = 0 AND ${scopeWhere}`
    ).bind(...scopeParam).first() as { total: number } | null;

    const higherRow = await env.DB.prepare(
      `SELECT COUNT(*) AS higher FROM students s LEFT JOIN student_success ss ON ss.student_id = s.id
       WHERE s.is_deleted = 0 AND ${scopeWhere} AND ${pointsExpr} > ?`
    ).bind(...scopeParam, myPts).first() as { higher: number } | null;

    const total = Math.max(1, totalRow?.total || 1);
    const rank = (higherRow?.higher || 0) + 1;
    const topPct = Math.max(1, Math.min(100, Math.round((rank / total) * 100)));

    myStanding = {
      nickname: studentRow.nickname,
      shortCode: studentRow.short_code,
      rank,
      total,
      topPct,
      points: myPts,
      level: computeLevel(Number(myPtsRow?.total_points || 0)).name,
      percentileLabel: `Top ${topPct}% in ${scopeLabel}`,
    };
  }

  return jsonResponse(
    { success: true, ...boardData, myStanding },
    200,
    { 'Cache-Control': 'public, max-age=300' }
  );
};
