import {
  Env,
  CORS_HEADERS,
  jsonResponse,
  uid,
  ensureClassroomSchema,
  getMondayWeekKey,
  getLastWeekKey,
  getMonthKey,
  getDayKey,
  getYesterdayKey,
  computeLevel,
  getAdminThresholds,
  computeSuccessStatus,
  getDeviceHash,
  checkRateLimit,
  recalculateStudentRanks,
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
  const storyTitle = String(body.storyTitle || storyId).trim().slice(0, 200);
  const collection = String(body.collection || 'general').trim().slice(0, 80);
  const language = String(body.language || 'en').trim().slice(0, 10);
  const totalQuestions = Math.max(1, Math.min(20, parseInt(body.totalQuestions, 10) || 3));
  const correctCount = Math.max(0, Math.min(totalQuestions, parseInt(body.correctCount, 10) || 0));
  const durationMs = Math.max(0, parseInt(body.durationMs, 10) || 0);

  if (!studentId || !storyId) {
    return jsonResponse({ success: false, error: 'studentId and storyId are required' }, 400);
  }

  const deviceHash = await getDeviceHash(request);
  const allowed = await checkRateLimit(env.DB, `quiz:${deviceHash}`, 35);
  if (!allowed) {
    return jsonResponse({ success: false, error: 'Too many quiz submissions this hour. Take a little break and enjoy reading!' }, 429);
  }

  const student = await env.DB.prepare('SELECT id FROM students WHERE id = ? AND is_deleted = 0').bind(studentId).first();
  if (!student) {
    return jsonResponse({ success: false, error: 'Student not found' }, 404);
  }

  // Check if this is the first scored attempt for this story
  const prevFirst = await env.DB.prepare(
    'SELECT id FROM quiz_attempts WHERE student_id = ? AND story_id = ? AND is_first_attempt = 1 LIMIT 1'
  ).bind(studentId, storyId).first();
  const isFirstAttempt = !prevFirst;

  // Check verified full narration on server
  const listenRow = await env.DB.prepare(
    'SELECT 1 FROM story_listens WHERE student_id = ? AND story_id = ? LIMIT 1'
  ).bind(studentId, storyId).first();
  const listenedFull = Boolean(listenRow);

  const accuracyPct = Math.round((correctCount / totalQuestions) * 100);
  const now = new Date();
  const weekKey = getMondayWeekKey(now);
  const lastWeekKey = getLastWeekKey(now);
  const monthKey = getMonthKey(now);
  const todayKey = getDayKey(now);
  const yesterdayKey = getYesterdayKey(now);

  // Anti-cheat checks
  const flagReasons: string[] = [];
  if (isFirstAttempt && durationMs > 0 && durationMs < 4000 && correctCount === totalQuestions) {
    flagReasons.push('Completed 100% in under 4 seconds');
  }
  const recentAttempts = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM quiz_attempts WHERE student_id = ? AND created_at >= datetime('now', '-1 hour')`
  ).bind(studentId).first() as { cnt: number } | null;
  if ((recentAttempts?.cnt || 0) >= 15) {
    flagReasons.push('More than 15 quizzes in 1 hour');
  }
  const deviceAccounts = await env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM students WHERE device_hash = ? AND is_deleted = 0'
  ).bind(deviceHash).first() as { cnt: number } | null;
  if ((deviceAccounts?.cnt || 0) > 5) {
    flagReasons.push('Many accounts created from one device');
  }

  const isFlagged = flagReasons.length > 0 ? 1 : 0;
  const reviewStatus = isFlagged ? 'flagged' : 'approved';
  const isHeld = isFlagged ? 1 : 0;

  // Fetch existing student_success
  const ss = await env.DB.prepare('SELECT * FROM student_success WHERE student_id = ?').bind(studentId).first() as any;

  // Calculate server-side points (retakes give 0 points)
  let answerPoints = 0;
  let perfectBonus = 0;
  let listenBonus = 0;
  let streakBonus = 0;
  let newStreak = ss?.current_streak || 0;
  let longestStreak = ss?.longest_streak || 0;
  let lastStreakDay = ss?.last_streak_day || null;

  if (isFirstAttempt) {
    answerPoints = correctCount * 10;
    if (correctCount === totalQuestions && totalQuestions >= 3) {
      perfectBonus = 10;
    }
    if (listenedFull) {
      listenBonus = 5;
    }
    // Daily streak calculation
    if (lastStreakDay !== todayKey) {
      if (lastStreakDay === yesterdayKey) {
        newStreak = newStreak + 1;
      } else {
        newStreak = 1;
      }
      if (newStreak > longestStreak) longestStreak = newStreak;
      lastStreakDay = todayKey;
      streakBonus = Math.min(25, newStreak * 5);
    }
  }

  const totalPointsAwarded = answerPoints + perfectBonus + listenBonus + streakBonus;
  const attemptId = uid('qa');

  await env.DB.prepare(
    `INSERT INTO quiz_attempts (
      id, student_id, story_id, story_title, collection, language,
      total_questions, correct_count, accuracy_pct, is_first_attempt,
      listened_full, duration_ms, points_awarded, is_flagged, flag_reason, review_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    attemptId, studentId, storyId, storyTitle, collection, language,
    totalQuestions, correctCount, accuracyPct, isFirstAttempt ? 1 : 0,
    listenedFull ? 1 : 0, durationMs, totalPointsAwarded, isFlagged, flagReasons.join('; '), reviewStatus
  ).run();

  // Insert points ledger entries
  const ledgerStatements: D1PreparedStatement[] = [];
  if (answerPoints > 0) {
    ledgerStatements.push(
      env.DB.prepare('INSERT INTO points_ledger (id, student_id, story_id, source, points, week_key, month_key, is_held) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(uid('pt'), studentId, storyId, 'quiz_correct', answerPoints, weekKey, monthKey, isHeld)
    );
  }
  if (perfectBonus > 0) {
    ledgerStatements.push(
      env.DB.prepare('INSERT INTO points_ledger (id, student_id, story_id, source, points, week_key, month_key, is_held) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(uid('pt'), studentId, storyId, 'perfect_first_bonus', perfectBonus, weekKey, monthKey, isHeld)
    );
  }
  if (listenBonus > 0) {
    ledgerStatements.push(
      env.DB.prepare('INSERT INTO points_ledger (id, student_id, story_id, source, points, week_key, month_key, is_held) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(uid('pt'), studentId, storyId, 'narration_bonus', listenBonus, weekKey, monthKey, isHeld)
    );
  }
  if (streakBonus > 0) {
    ledgerStatements.push(
      env.DB.prepare('INSERT INTO points_ledger (id, student_id, story_id, source, points, week_key, month_key, is_held) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(uid('pt'), studentId, storyId, 'daily_streak', streakBonus, weekKey, monthKey, isHeld)
    );
  }
  if (ledgerStatements.length > 0) {
    await env.DB.batch(ledgerStatements);
  }

  // Update collections, languages, consecutive perfects
  let collections: string[] = [];
  let languages: string[] = [];
  try { collections = JSON.parse(ss?.collections_json || '[]'); } catch {}
  try { languages = JSON.parse(ss?.languages_json || '[]'); } catch {}
  if (collection && !collections.includes(collection)) collections.push(collection);
  if (language && !languages.includes(language)) languages.push(language);

  let consecutivePerfect = ss?.consecutive_perfect_quizzes || 0;
  if (isFirstAttempt) {
    if (correctCount === totalQuestions && totalQuestions >= 3) {
      consecutivePerfect += 1;
    } else {
      consecutivePerfect = 0;
    }
  }

  // Recompute aggregates from approved ledger & attempts
  const [aggAttempts, aggTotalPts, aggWeekPts, aggLastWeekPts, aggMonthPts, aggStoriesRead, aggListened] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS quizzes, COALESCE(SUM(correct_count), 0) AS correct, COALESCE(SUM(total_questions), 0) AS total_q FROM quiz_attempts WHERE student_id = ? AND is_first_attempt = 1').bind(studentId).first() as Promise<any>,
    env.DB.prepare('SELECT COALESCE(SUM(points), 0) AS pts FROM points_ledger WHERE student_id = ? AND is_held = 0').bind(studentId).first() as Promise<any>,
    env.DB.prepare('SELECT COALESCE(SUM(points), 0) AS pts FROM points_ledger WHERE student_id = ? AND week_key = ? AND is_held = 0').bind(studentId, weekKey).first() as Promise<any>,
    env.DB.prepare('SELECT COALESCE(SUM(points), 0) AS pts FROM points_ledger WHERE student_id = ? AND week_key = ? AND is_held = 0').bind(studentId, lastWeekKey).first() as Promise<any>,
    env.DB.prepare('SELECT COALESCE(SUM(points), 0) AS pts FROM points_ledger WHERE student_id = ? AND month_key = ? AND is_held = 0').bind(studentId, monthKey).first() as Promise<any>,
    env.DB.prepare('SELECT COUNT(DISTINCT story_id) AS cnt FROM quiz_attempts WHERE student_id = ?').bind(studentId).first() as Promise<any>,
    env.DB.prepare('SELECT COUNT(*) AS cnt FROM story_listens WHERE student_id = ?').bind(studentId).first() as Promise<any>,
  ]);

  const totalQuizzes = aggAttempts?.quizzes || 0;
  const totalCorrect = aggAttempts?.correct || 0;
  const totalQ = aggAttempts?.total_q || 0;
  const newAcc = totalQ > 0 ? Math.round((totalCorrect / totalQ) * 1000) / 10 : 0;
  const newTotalPts = aggTotalPts?.pts || 0;
  const newWeekPts = aggWeekPts?.pts || 0;
  const newLastWeekPts = aggLastWeekPts?.pts || 0;
  const newMonthPts = aggMonthPts?.pts || 0;
  const storiesRead = aggStoriesRead?.cnt || 0;
  const storiesListened = aggListened?.cnt || 0;

  // Award badges
  const newBadges: Array<{ key: string; name: string }> = [];
  const tryAwardBadge = async (key: string, name: string, condition: boolean) => {
    if (!condition) return;
    const res = await env.DB!.prepare(
      'INSERT OR IGNORE INTO badges (id, student_id, badge_key, badge_name) VALUES (?, ?, ?, ?)'
    ).bind(uid('bdg'), studentId, key, name).run();
    if (res.meta && (res.meta as any).changes > 0) {
      newBadges.push({ key, name });
    }
  };

  await tryAwardBadge('first_story', 'First Story', storiesRead >= 1);
  await tryAwardBadge('streak_5', '5-Day Streak', newStreak >= 5);
  await tryAwardBadge('quiz_champion', 'Quiz Champion', consecutivePerfect >= 3);
  await tryAwardBadge('listener_10', 'Listener', storiesListened >= 10);
  await tryAwardBadge('world_explorer', 'World Explorer', collections.length >= 5);
  await tryAwardBadge('language_star', 'Language Star', languages.length >= 2);

  const badgeCntRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM badges WHERE student_id = ?').bind(studentId).first() as { cnt: number } | null;
  const badgesCount = badgeCntRow?.cnt || 0;
  const levelInfo = computeLevel(newTotalPts);
  const thresholds = await getAdminThresholds(env.DB);
  const successStatus = computeSuccessStatus(newAcc, newWeekPts, newLastWeekPts, now.toISOString(), thresholds);

  await env.DB.prepare(
    `UPDATE student_success
     SET stories_read = ?, stories_listened = ?, quizzes_taken = ?,
         correct_answers = ?, total_questions_answered = ?, accuracy_pct = ?,
         total_points = ?, points_this_week = ?, points_last_week = ?, points_this_month = ?,
         current_streak = ?, longest_streak = ?, last_streak_day = ?,
         level_name = ?, badges_earned_count = ?, consecutive_perfect_quizzes = ?,
         collections_json = ?, languages_json = ?, success_status = ?, last_active = CURRENT_TIMESTAMP
     WHERE student_id = ?`
  ).bind(
    storiesRead, storiesListened, totalQuizzes,
    totalCorrect, totalQ, newAcc,
    newTotalPts, newWeekPts, newLastWeekPts, newMonthPts,
    newStreak, longestStreak, lastStreakDay,
    levelInfo.name, badgesCount, consecutivePerfect,
    JSON.stringify(collections), JSON.stringify(languages), successStatus,
    studentId
  ).run();

  await recalculateStudentRanks(env.DB, studentId);
  await invalidateLeaderboardCache(env.DB);

  let friendlyMessage = '';
  if (!isFirstAttempt) {
    friendlyMessage = 'Great practice! You already earned points for this story earlier.';
  } else if (isFlagged) {
    friendlyMessage = `Great effort! Your ${totalPointsAwarded} points are queued for quick teacher verification.`;
  } else {
    friendlyMessage = `Awesome reading! You earned +${totalPointsAwarded} points!`;
  }

  return jsonResponse({
    success: true,
    isFirstAttempt,
    isFlagged: Boolean(isFlagged),
    pointsAwarded: isFirstAttempt ? totalPointsAwarded : 0,
    breakdown: {
      answerPoints,
      perfectBonus,
      listenBonus,
      streakBonus,
    },
    newBadges,
    level: levelInfo,
    totalPoints: newTotalPts,
    currentStreak: newStreak,
    friendlyMessage,
  });
};
