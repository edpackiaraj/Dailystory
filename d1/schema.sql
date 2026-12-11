-- D1 Database Schema for Dhinam Oru Kathai (Cloudflare SQLite)

-- 1. Submissions Table (User submitted stories)
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_location TEXT,
  author_email TEXT,
  language TEXT NOT NULL DEFAULT 'en',
  genre TEXT DEFAULT 'Folktales',
  age_group TEXT DEFAULT 'All',
  story_text TEXT NOT NULL,
  moral TEXT,
  consent_agreed INTEGER NOT NULL DEFAULT 1,
  originality_declared INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending', -- pending, approved, rejected
  reviewer_notes TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  reviewed_at DATETIME
);

-- Index for moderating submissions
CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status);
CREATE INDEX IF NOT EXISTS idx_submissions_language ON submissions(language);

-- 2. Subscribers Table (Adult-only double opt-in)
CREATE TABLE IF NOT EXISTS subscribers (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_verification', -- pending_verification, active, unsubscribed
  preferred_language TEXT NOT NULL DEFAULT 'en',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  confirmed_at DATETIME,
  unsubscribed_at DATETIME
);

CREATE INDEX IF NOT EXISTS idx_subscribers_email ON subscribers(email);
CREATE INDEX IF NOT EXISTS idx_subscribers_status ON subscribers(status);

-- 3. Feedback and Content Reports
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  story_id TEXT,
  feedback_type TEXT NOT NULL, -- 'report_problem', 'reaction', 'contact', 'translation_issue'
  rating TEXT, -- 'loved', 'happy', 'neutral'
  category TEXT, -- 'typo', 'content_concern', 'audio_issue', 'suggestion'
  message TEXT,
  sender_name TEXT,
  sender_email TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- 'open', 'resolved', 'dismissed'
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_feedback_story ON feedback(story_id);
CREATE INDEX IF NOT EXISTS idx_feedback_type ON feedback(feedback_type);

-- 4. Daily Story Scheduling Archive
CREATE TABLE IF NOT EXISTS daily_schedule (
  id TEXT PRIMARY KEY,
  calendar_date TEXT UNIQUE NOT NULL, -- YYYY-MM-DD
  story_id TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_daily_date ON daily_schedule(calendar_date);

-- 5. Privacy-Safe Aggregated Story Metrics (Zero personal child tracking)
CREATE TABLE IF NOT EXISTS story_metrics (
  story_id TEXT NOT NULL,
  language TEXT NOT NULL,
  reads_count INTEGER DEFAULT 0,
  listens_count INTEGER DEFAULT 0,
  completions_count INTEGER DEFAULT 0,
  quiz_attempts INTEGER DEFAULT 0,
  quiz_passed INTEGER DEFAULT 0,
  likes_count INTEGER DEFAULT 0,
  last_active DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (story_id, language)
);

-- 6. Admin Audit Log (Behind Cloudflare Access)
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id TEXT PRIMARY KEY,
  admin_email TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 7. Site Visits & Real-time Hit Counters (Multi-Period & Live)
CREATE TABLE IF NOT EXISTS site_visits (
  page TEXT PRIMARY KEY,
  count INTEGER DEFAULT 0,
  last_visit DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Daily aggregations for Today, This Week, This Month, This Year, Lifetime
CREATE TABLE IF NOT EXISTS site_hits_daily (
  day TEXT PRIMARY KEY, -- Format: YYYY-MM-DD
  count INTEGER DEFAULT 0,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Active live visitors ping (cleaned up every 5 minutes)
CREATE TABLE IF NOT EXISTS site_active_visitors (
  session_id TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL, -- Unix timestamp in seconds
  page TEXT
);

CREATE INDEX IF NOT EXISTS idx_active_visitors_seen ON site_active_visitors(last_seen);
CREATE INDEX IF NOT EXISTS idx_hits_daily_day ON site_hits_daily(day);


-- ============================================================================
-- CLASSROOM, GAMIFICATION & 6-LEVEL LEADERBOARD SCHEMA
-- ============================================================================

CREATE TABLE IF NOT EXISTS nations (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS states (
  id TEXT PRIMARY KEY,
  nation_code TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(nation_code, code)
);

CREATE TABLE IF NOT EXISTS districts (
  id TEXT PRIMARY KEY,
  state_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(state_id, name)
);

CREATE TABLE IF NOT EXISTS schools (
  id TEXT PRIMARY KEY,
  district_id TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  place TEXT NOT NULL,
  is_home_learners INTEGER DEFAULT 0,
  under13_wider_approved INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS classrooms (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  class_name TEXT NOT NULL,
  grade_band TEXT NOT NULL DEFAULT '3-5',
  subject TEXT,
  teacher_name TEXT NOT NULL,
  visible_levels_json TEXT DEFAULT '{"class":true,"school":true,"district":false,"state":false,"national":false,"international":false}',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS classroom_assignments (
  id TEXT PRIMARY KEY,
  classroom_code TEXT NOT NULL,
  story_id TEXT NOT NULL,
  story_title TEXT NOT NULL,
  story_url TEXT NOT NULL,
  collection TEXT,
  scheduled_date TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_assignments_class ON classroom_assignments(classroom_code, scheduled_date);

CREATE TABLE IF NOT EXISTS register_sequences (
  seq_key TEXT PRIMARY KEY,
  last_serial INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  register_number TEXT NOT NULL UNIQUE,
  short_code TEXT NOT NULL,
  full_name TEXT NOT NULL,
  nickname TEXT NOT NULL,
  class_name TEXT NOT NULL,
  grade_band TEXT NOT NULL DEFAULT '3-5',
  classroom_code TEXT,
  school_id TEXT NOT NULL,
  place TEXT NOT NULL,
  district_id TEXT NOT NULL,
  state_id TEXT NOT NULL,
  nation_code TEXT NOT NULL,
  age_under_13 INTEGER NOT NULL DEFAULT 1,
  parent_consent INTEGER NOT NULL DEFAULT 1,
  device_hash TEXT,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  registered_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_students_school ON students(school_id, is_deleted);
CREATE INDEX IF NOT EXISTS idx_students_class ON students(classroom_code, is_deleted);
CREATE INDEX IF NOT EXISTS idx_students_reg ON students(register_number);
CREATE INDEX IF NOT EXISTS idx_students_dup ON students(school_id, class_name, full_name, is_deleted);

CREATE TABLE IF NOT EXISTS story_listens (
  student_id TEXT NOT NULL,
  story_id TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  listened_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (student_id, story_id)
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  story_id TEXT NOT NULL,
  story_title TEXT,
  collection TEXT,
  language TEXT NOT NULL DEFAULT 'en',
  total_questions INTEGER NOT NULL,
  correct_count INTEGER NOT NULL,
  accuracy_pct REAL NOT NULL,
  is_first_attempt INTEGER NOT NULL DEFAULT 1,
  listened_full INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER DEFAULT 0,
  points_awarded INTEGER NOT NULL DEFAULT 0,
  is_flagged INTEGER NOT NULL DEFAULT 0,
  flag_reason TEXT,
  review_status TEXT NOT NULL DEFAULT 'approved',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_quiz_student ON quiz_attempts(student_id, story_id);
CREATE INDEX IF NOT EXISTS idx_quiz_flagged ON quiz_attempts(is_flagged, review_status);

CREATE TABLE IF NOT EXISTS points_ledger (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  story_id TEXT,
  source TEXT NOT NULL,
  points INTEGER NOT NULL,
  week_key TEXT NOT NULL,
  month_key TEXT NOT NULL,
  is_held INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ledger_student_week ON points_ledger(student_id, week_key, is_held);
CREATE INDEX IF NOT EXISTS idx_ledger_student_month ON points_ledger(student_id, month_key, is_held);

CREATE TABLE IF NOT EXISTS badges (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  badge_key TEXT NOT NULL,
  badge_name TEXT NOT NULL,
  earned_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(student_id, badge_key)
);

CREATE TABLE IF NOT EXISTS student_success (
  student_id TEXT PRIMARY KEY,
  stories_read INTEGER NOT NULL DEFAULT 0,
  stories_listened INTEGER NOT NULL DEFAULT 0,
  quizzes_taken INTEGER NOT NULL DEFAULT 0,
  correct_answers INTEGER NOT NULL DEFAULT 0,
  total_questions_answered INTEGER NOT NULL DEFAULT 0,
  accuracy_pct REAL NOT NULL DEFAULT 0,
  total_points INTEGER NOT NULL DEFAULT 0,
  points_this_week INTEGER NOT NULL DEFAULT 0,
  points_last_week INTEGER NOT NULL DEFAULT 0,
  points_this_month INTEGER NOT NULL DEFAULT 0,
  current_streak INTEGER NOT NULL DEFAULT 0,
  longest_streak INTEGER NOT NULL DEFAULT 0,
  last_streak_day TEXT,
  level_name TEXT NOT NULL DEFAULT 'Bronze Reader',
  badges_earned_count INTEGER NOT NULL DEFAULT 0,
  consecutive_perfect_quizzes INTEGER NOT NULL DEFAULT 0,
  collections_json TEXT NOT NULL DEFAULT '[]',
  languages_json TEXT NOT NULL DEFAULT '[]',
  rank_class INTEGER,
  rank_school INTEGER,
  rank_district INTEGER,
  rank_state INTEGER,
  rank_nation INTEGER,
  rank_world INTEGER,
  success_status TEXT NOT NULL DEFAULT 'Good',
  last_active DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS leaderboard_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  rate_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);
