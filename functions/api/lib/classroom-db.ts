// Shared D1 Helpers for Daily Tale Classroom, Gamification & Leaderboards

export interface Env {
  DB?: D1Database;
  ADMIN_PASSWORD?: string;
  TEACHER_PASSWORD?: string;
  SCHOOL_ADMIN_PASSWORD?: string;
}

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Role, X-Admin-Scope',
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
};

export function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, ...(extraHeaders || {}) },
  });
}

export function uid(prefix = ''): string {
  const rand = crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).slice(2, 14);
  return prefix ? `${prefix}_${rand}` : rand;
}

export function getMondayWeekKey(date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayOfWeek = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dayOfWeek);
  return d.toISOString().slice(0, 10);
}

export function getLastWeekKey(date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayOfWeek = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dayOfWeek - 7);
  return d.toISOString().slice(0, 10);
}

export function getMonthKey(date = new Date()): string {
  return date.toISOString().slice(0, 7); // YYYY-MM
}

export function getDayKey(date = new Date()): string {
  return date.toISOString().slice(0, 10); // YYYY-MM-DD
}

export function getYesterdayKey(date = new Date()): string {
  const d = new Date(date.getTime() - 86400000);
  return d.toISOString().slice(0, 10);
}

// Bad-word filter for public nicknames (multi-lingual safe baseline)
const BLOCKED_WORDS = [
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'damn', 'crap', 'dick', 'cock', 'pussy',
  'whore', 'slut', 'idiot', 'stupid', 'dumb', 'loser', 'hate', 'kill', 'porn', 'sex',
  'nigger', 'nigga', 'fag', 'retard', 'suck', 'boob', 'penis', 'vagina', 'nazi',
  'badword', 'hell', 'bloody', 'moron', 'jerk', 'scum', 'trash'
];

export function hasProfanity(input: string): boolean {
  const normalized = input.toLowerCase().replace(/[^a-z0-9]/g, '');
  const spaced = input.toLowerCase().replace(/[^a-z0-9\s]/g, ' ');
  for (const word of BLOCKED_WORDS) {
    if (normalized.includes(word) || spaced.split(/\s+/).includes(word)) {
      return true;
    }
  }
  return false;
}

export function normalizeClassCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'GEN';
}

export function inferGradeBand(className: string, explicitBand?: string): string {
  const valid = ['1-2', '3-5', '6-8', '9-12', 'Open'];
  if (explicitBand && valid.includes(explicitBand)) return explicitBand;
  const m = className.match(/\d+/);
  if (m) {
    const g = parseInt(m[0], 10);
    if (g <= 2) return '1-2';
    if (g <= 5) return '3-5';
    if (g <= 8) return '6-8';
    if (g <= 12) return '9-12';
  }
  return '3-5';
}

export function makeCode(name: string, maxLen = 4): string {
  const clean = name.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'XX';
  return clean.slice(0, maxLen);
}

const NATION_CODES: Record<string, string> = {
  india: 'IN',
  'united states': 'US',
  usa: 'US',
  'united kingdom': 'UK',
  uk: 'UK',
  singapore: 'SG',
  malaysia: 'MY',
  'sri lanka': 'LK',
  uae: 'AE',
  'united arab emirates': 'AE',
  canada: 'CA',
  australia: 'AU',
  germany: 'DE',
  france: 'FR',
  japan: 'JP',
  china: 'CN',
};

const STATE_CODES: Record<string, string> = {
  'tamil nadu': 'TN',
  tamilnadu: 'TN',
  kerala: 'KL',
  karnataka: 'KA',
  'andhra pradesh': 'AP',
  telangana: 'TS',
  maharashtra: 'MH',
  delhi: 'DL',
  gujarat: 'GJ',
  rajasthan: 'RJ',
  'uttar pradesh': 'UP',
  'west bengal': 'WB',
  punjab: 'PB',
  haryana: 'HR',
  bihar: 'BR',
  odisha: 'OD',
  assam: 'AS',
  puducherry: 'PY',
};

export function resolveNationCode(nation: string): string {
  const key = nation.trim().toLowerCase();
  if (NATION_CODES[key]) return NATION_CODES[key];
  return makeCode(nation, 2).padEnd(2, 'X');
}

export function resolveStateCode(state: string): string {
  const key = state.trim().toLowerCase();
  if (STATE_CODES[key]) return STATE_CODES[key];
  const words = state.trim().toUpperCase().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).replace(/[^A-Z0-9]/g, 'X');
  }
  return makeCode(state, 2).padEnd(2, 'X');
}

export interface LevelInfo {
  name: string;
  emoji: string;
  minPoints: number;
  nextLevelName: string | null;
  nextLevelPoints: number | null;
  progressPct: number;
}

export function computeLevel(totalPoints: number): LevelInfo {
  if (totalPoints >= 700) {
    return { name: 'Story Master', emoji: '👑', minPoints: 700, nextLevelName: null, nextLevelPoints: null, progressPct: 100 };
  }
  if (totalPoints >= 300) {
    return {
      name: 'Gold Reader',
      emoji: '🥇',
      minPoints: 300,
      nextLevelName: 'Story Master',
      nextLevelPoints: 700,
      progressPct: Math.min(100, Math.round(((totalPoints - 300) / 400) * 100)),
    };
  }
  if (totalPoints >= 100) {
    return {
      name: 'Silver Reader',
      emoji: '🥈',
      minPoints: 100,
      nextLevelName: 'Gold Reader',
      nextLevelPoints: 300,
      progressPct: Math.min(100, Math.round(((totalPoints - 100) / 200) * 100)),
    };
  }
  return {
    name: 'Bronze Reader',
    emoji: '🥉',
    minPoints: 0,
    nextLevelName: 'Silver Reader',
    nextLevelPoints: 100,
    progressPct: Math.min(100, Math.round((totalPoints / 100) * 100)),
  };
}

export interface AdminThresholds {
  excellent_min_accuracy: number;
  good_min_accuracy: number;
  needs_support_max_accuracy: number;
  active_days_window: number;
  min_group_active_students: number;
  cache_ttl_seconds: number;
}

export const DEFAULT_THRESHOLDS: AdminThresholds = {
  excellent_min_accuracy: 85,
  good_min_accuracy: 60,
  needs_support_max_accuracy: 40,
  active_days_window: 7,
  min_group_active_students: 5,
  cache_ttl_seconds: 420,
};

export async function getAdminThresholds(db: D1Database): Promise<AdminThresholds> {
  try {
    const res = await db.prepare('SELECT key, value FROM admin_settings').all();
    const out = { ...DEFAULT_THRESHOLDS };
    for (const row of (res.results || []) as Array<{ key: string; value: string }>) {
      if (row.key in out) {
        const num = Number(row.value);
        if (!Number.isNaN(num)) {
          (out as Record<string, number>)[row.key] = num;
        }
      }
    }
    return out;
  } catch {
    return { ...DEFAULT_THRESHOLDS };
  }
}

export function computeSuccessStatus(
  accuracyPct: number,
  pointsThisWeek: number,
  pointsLastWeek: number,
  lastActiveIso: string | null | undefined,
  thresholds: AdminThresholds
): string {
  const nowMs = Date.now();
  const lastMs = lastActiveIso ? Date.parse(lastActiveIso.replace(' ', 'T') + (lastActiveIso.includes('Z') ? '' : 'Z')) : nowMs;
  const daysSince = Number.isNaN(lastMs) ? 0 : (nowMs - lastMs) / 86400000;

  if (daysSince >= thresholds.active_days_window || accuracyPct < thresholds.needs_support_max_accuracy) {
    return 'Needs Support';
  }
  if (accuracyPct >= thresholds.excellent_min_accuracy) {
    return 'Excellent';
  }
  if (accuracyPct >= thresholds.good_min_accuracy) {
    return 'Good';
  }
  if (pointsThisWeek > pointsLastWeek) {
    return 'Improving';
  }
  return 'Needs Support';
}

export async function getDeviceHash(request: Request): Promise<string> {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const ua = request.headers.get('user-agent') || 'unknown';
  const raw = new TextEncoder().encode(`${ip}|${ua}`);
  const digest = await crypto.subtle.digest('SHA-256', raw);
  return Array.from(new Uint8Array(digest)).slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function checkRateLimit(db: D1Database, rateKey: string, maxPerHour = 30): Promise<boolean> {
  const nowSec = Math.floor(Date.now() / 1000);
  const row = await db.prepare('SELECT count, window_start FROM rate_limits WHERE rate_key = ?').bind(rateKey).first() as { count: number; window_start: number } | null;
  if (!row || nowSec - row.window_start > 3600) {
    await db.prepare('INSERT INTO rate_limits (rate_key, count, window_start) VALUES (?, 1, ?) ON CONFLICT(rate_key) DO UPDATE SET count = 1, window_start = excluded.window_start').bind(rateKey, nowSec).run();
    return true;
  }
  if (row.count >= maxPerHour) {
    return false;
  }
  await db.prepare('UPDATE rate_limits SET count = count + 1 WHERE rate_key = ?').bind(rateKey).run();
  return true;
}

export async function invalidateLeaderboardCache(db: D1Database): Promise<void> {
  try {
    await db.prepare('DELETE FROM leaderboard_cache').run();
  } catch {
    // ignore
  }
}

export async function recalculateStudentRanks(db: D1Database, studentId: string): Promise<void> {
  const st = await db.prepare('SELECT id, classroom_code, school_id, district_id, state_id, nation_code, grade_band FROM students WHERE id = ? AND is_deleted = 0').bind(studentId).first() as any;
  if (!st) return;

  const succ = await db.prepare('SELECT total_points FROM student_success WHERE student_id = ?').bind(studentId).first() as any;
  const pts = succ ? Number(succ.total_points || 0) : 0;

  const countHigher = async (whereClause: string, params: unknown[]) => {
    const r = await db.prepare(
      `SELECT COUNT(*) AS cnt FROM student_success ss
       JOIN students s ON s.id = ss.student_id
       WHERE s.is_deleted = 0 AND ss.total_points > ? AND ${whereClause}`
    ).bind(pts, ...params).first() as { cnt: number } | null;
    return (r?.cnt || 0) + 1;
  };

  const [rClass, rSchool, rDistrict, rState, rNation, rWorld] = await Promise.all([
    st.classroom_code ? countHigher('s.classroom_code = ?', [st.classroom_code]) : countHigher('s.school_id = ? AND s.class_name = (SELECT class_name FROM students WHERE id = ?)', [st.school_id, studentId]),
    countHigher('s.school_id = ?', [st.school_id]),
    countHigher('s.district_id = ?', [st.district_id]),
    countHigher('s.state_id = ?', [st.state_id]),
    countHigher('s.nation_code = ?', [st.nation_code]),
    countHigher('1 = 1', []),
  ]);

  await db.prepare(
    `UPDATE student_success
     SET rank_class = ?, rank_school = ?, rank_district = ?, rank_state = ?, rank_nation = ?, rank_world = ?
     WHERE student_id = ?`
  ).bind(rClass, rSchool, rDistrict, rState, rNation, rWorld, studentId).run();
}

export interface AdminAuthResult {
  authorized: boolean;
  role: 'super_admin' | 'school_admin' | 'teacher';
  scope?: string;
}

export function verifyAdminAuth(request: Request, env: Env): AdminAuthResult {
  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  const requestedRole = (request.headers.get('X-Admin-Role') || 'super_admin') as 'super_admin' | 'school_admin' | 'teacher';
  const scope = request.headers.get('X-Admin-Scope') || '';

  const superPass = env.ADMIN_PASSWORD || 'dailytale-admin-2026';
  const schoolPass = env.SCHOOL_ADMIN_PASSWORD || 'dailytale-school-2026';
  const teacherPass = env.TEACHER_PASSWORD || 'dailytale-teacher-2026';

  if (token === superPass) {
    return { authorized: true, role: 'super_admin', scope };
  }
  if (requestedRole === 'school_admin' && token === schoolPass) {
    return { authorized: true, role: 'school_admin', scope };
  }
  if (requestedRole === 'teacher' && (token === teacherPass || token === schoolPass)) {
    return { authorized: true, role: 'teacher', scope };
  }
  return { authorized: false, role: 'teacher' };
}

let schemaEnsured = false;

export async function ensureClassroomSchema(db: D1Database): Promise<void> {
  if (schemaEnsured) return;
  const statements = [
    `CREATE TABLE IF NOT EXISTS nations (code TEXT PRIMARY KEY, name TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS states (id TEXT PRIMARY KEY, nation_code TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE(nation_code, code))`,
    `CREATE TABLE IF NOT EXISTS districts (id TEXT PRIMARY KEY, state_id TEXT NOT NULL, name TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE(state_id, name))`,
    `CREATE TABLE IF NOT EXISTS schools (id TEXT PRIMARY KEY, district_id TEXT NOT NULL, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, place TEXT NOT NULL, is_home_learners INTEGER DEFAULT 0, under13_wider_approved INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS classrooms (id TEXT PRIMARY KEY, school_id TEXT NOT NULL, code TEXT NOT NULL UNIQUE, class_name TEXT NOT NULL, grade_band TEXT NOT NULL DEFAULT '3-5', subject TEXT, teacher_name TEXT NOT NULL, visible_levels_json TEXT DEFAULT '{"class":true,"school":true,"district":false,"state":false,"national":false,"international":false}', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS classroom_assignments (id TEXT PRIMARY KEY, classroom_code TEXT NOT NULL, story_id TEXT NOT NULL, story_title TEXT NOT NULL, story_url TEXT NOT NULL, collection TEXT, scheduled_date TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS register_sequences (seq_key TEXT PRIMARY KEY, last_serial INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS students (id TEXT PRIMARY KEY, register_number TEXT NOT NULL UNIQUE, short_code TEXT NOT NULL, full_name TEXT NOT NULL, nickname TEXT NOT NULL, class_name TEXT NOT NULL, grade_band TEXT NOT NULL DEFAULT '3-5', classroom_code TEXT, school_id TEXT NOT NULL, place TEXT NOT NULL, district_id TEXT NOT NULL, state_id TEXT NOT NULL, nation_code TEXT NOT NULL, age_under_13 INTEGER NOT NULL DEFAULT 1, parent_consent INTEGER NOT NULL DEFAULT 1, device_hash TEXT, is_deleted INTEGER NOT NULL DEFAULT 0, registered_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS story_listens (student_id TEXT NOT NULL, story_id TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'en', listened_at DATETIME DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (student_id, story_id))`,
    `CREATE TABLE IF NOT EXISTS quiz_attempts (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, story_id TEXT NOT NULL, story_title TEXT, collection TEXT, language TEXT NOT NULL DEFAULT 'en', total_questions INTEGER NOT NULL, correct_count INTEGER NOT NULL, accuracy_pct REAL NOT NULL, is_first_attempt INTEGER NOT NULL DEFAULT 1, listened_full INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER DEFAULT 0, points_awarded INTEGER NOT NULL DEFAULT 0, is_flagged INTEGER NOT NULL DEFAULT 0, flag_reason TEXT, review_status TEXT NOT NULL DEFAULT 'approved', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS points_ledger (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, story_id TEXT, source TEXT NOT NULL, points INTEGER NOT NULL, week_key TEXT NOT NULL, month_key TEXT NOT NULL, is_held INTEGER NOT NULL DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS badges (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, badge_key TEXT NOT NULL, badge_name TEXT NOT NULL, earned_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE(student_id, badge_key))`,
    `CREATE TABLE IF NOT EXISTS student_success (student_id TEXT PRIMARY KEY, stories_read INTEGER NOT NULL DEFAULT 0, stories_listened INTEGER NOT NULL DEFAULT 0, quizzes_taken INTEGER NOT NULL DEFAULT 0, correct_answers INTEGER NOT NULL DEFAULT 0, total_questions_answered INTEGER NOT NULL DEFAULT 0, accuracy_pct REAL NOT NULL DEFAULT 0, total_points INTEGER NOT NULL DEFAULT 0, points_this_week INTEGER NOT NULL DEFAULT 0, points_last_week INTEGER NOT NULL DEFAULT 0, points_this_month INTEGER NOT NULL DEFAULT 0, current_streak INTEGER NOT NULL DEFAULT 0, longest_streak INTEGER NOT NULL DEFAULT 0, last_streak_day TEXT, level_name TEXT NOT NULL DEFAULT 'Bronze Reader', badges_earned_count INTEGER NOT NULL DEFAULT 0, consecutive_perfect_quizzes INTEGER NOT NULL DEFAULT 0, collections_json TEXT NOT NULL DEFAULT '[]', languages_json TEXT NOT NULL DEFAULT '[]', rank_class INTEGER, rank_school INTEGER, rank_district INTEGER, rank_state INTEGER, rank_nation INTEGER, rank_world INTEGER, success_status TEXT NOT NULL DEFAULT 'Good', last_active DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS admin_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS leaderboard_cache (cache_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS rate_limits (rate_key TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, window_start INTEGER NOT NULL)`,
  ];

  await db.batch(statements.map(sql => db.prepare(sql)));

  // Seed default admin_settings if empty
  const defaults = Object.entries(DEFAULT_THRESHOLDS);
  await db.batch(
    defaults.map(([k, v]) =>
      db.prepare('INSERT OR IGNORE INTO admin_settings (key, value) VALUES (?, ?)').bind(k, String(v))
    )
  );
  schemaEnsured = true;
}
