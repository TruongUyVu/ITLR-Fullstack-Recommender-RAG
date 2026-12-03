-- Schema nền tảng học tập CNTT. Chạy idempotent (IF NOT EXISTS) qua migrate.ts.

CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         CITEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  must_change_password BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;

-- Catalog đồng bộ từ data/it_learning_items.csv (nguồn chính trong Postgres).
CREATE TABLE IF NOT EXISTS courses (
  item_id     INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  type        TEXT,
  level       TEXT,
  description TEXT,
  category    TEXT,
  topics      TEXT,
  instructor  TEXT,
  platform    TEXT,
  link        TEXT
);

CREATE INDEX IF NOT EXISTS idx_courses_category ON courses (category);
CREATE INDEX IF NOT EXISTS idx_courses_type     ON courses (type);
ALTER TABLE courses ADD COLUMN IF NOT EXISTS admin_edited BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS publication_state TEXT NOT NULL DEFAULT 'published'
  CHECK (publication_state IN ('draft', 'published', 'hidden'));
ALTER TABLE courses ADD COLUMN IF NOT EXISTS draft_content JSONB;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS material_import_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_material_import_key
  ON courses (material_import_key) WHERE material_import_key IS NOT NULL;

-- IDs below -1 are reserved for courses created in the admin panel.
CREATE SEQUENCE IF NOT EXISTS authored_course_ids AS INTEGER
  INCREMENT BY -1 MAXVALUE -2 START WITH -2;

-- Khóa học người dùng đã lưu / đang học / hoàn thành.
CREATE TABLE IF NOT EXISTS enrollments (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  course_id  INTEGER NOT NULL REFERENCES courses (item_id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'saved' CHECK (status IN ('saved', 'in_progress', 'completed')),
  progress   INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, course_id)
);

CREATE INDEX IF NOT EXISTS idx_enrollments_user ON enrollments (user_id);

-- Lịch sử hội thoại chatbot (mỗi user nhiều cuộc trò chuyện).
CREATE TABLE IF NOT EXISTS conversations (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT 'Cuộc trò chuyện mới',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id              SERIAL PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content         TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages (conversation_id, id);

-- Tài liệu người dùng tải lên đính kèm vào một khóa học/tài liệu.
CREATE TABLE IF NOT EXISTS attachments (
  id          SERIAL PRIMARY KEY,
  course_id   INTEGER NOT NULL REFERENCES courses (item_id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users (id) ON DELETE SET NULL,
  filename    TEXT NOT NULL,        -- tên gốc người dùng tải lên
  mime        TEXT,
  size        INTEGER,
  data        BYTEA NOT NULL,       -- NỘI DUNG file lưu thẳng trong PostgreSQL (để deploy đa máy)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_attachments_course ON attachments (course_id);

-- ── Blog cộng đồng IT: bài viết · thích · bình luận ───────────────────────────
CREATE TABLE IF NOT EXISTS posts (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  content      TEXT NOT NULL DEFAULT '',
  image_data   BYTEA,                -- ảnh đính kèm (lưu thẳng trong PostgreSQL)
  image_mime   TEXT,
  doc_data     BYTEA,                -- tài liệu đính kèm (lưu thẳng trong PostgreSQL)
  doc_mime     TEXT,
  doc_original TEXT,                 -- tên gốc tài liệu (để hiển thị/tải xuống)
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts (created_at DESC);

CREATE TABLE IF NOT EXISTS post_likes (
  post_id INTEGER NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS post_comments (
  id         SERIAL PRIMARY KEY,
  post_id    INTEGER NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  content    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON post_comments (post_id, id);

-- Nội dung trích xuất từ file (PDF/DOCX/Excel) để xem inline + nạp vào dataset.
-- ALTER idempotent: áp dụng cho cả DB cũ lẫn mới.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS extracted_text TEXT;

-- ── Mạng xã hội: avatar · video bài viết · chia sẻ · kết bạn · nhắn tin ────────
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data BYTEA;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_mime TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS video_data BYTEA;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS video_mime TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS shared_from INTEGER REFERENCES posts (id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS friendships (
  id           SERIAL PRIMARY KEY,
  requester_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  addressee_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (requester_id, addressee_id),
  CHECK (requester_id <> addressee_id)
);
CREATE INDEX IF NOT EXISTS idx_friend_addressee ON friendships (addressee_id, status);

-- Lời giới thiệu kèm lời mời kết bạn (để người nhận biết lý do mà chấp nhận).
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS intro TEXT;

CREATE TABLE IF NOT EXISTS direct_messages (
  id           SERIAL PRIMARY KEY,
  sender_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  content      TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_dm_thread ON direct_messages (sender_id, recipient_id, id);

-- Tin nhắn đính kèm media + chia sẻ bài viết / khóa học vào đoạn chat (lưu thẳng trong PostgreSQL).
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS image_data  BYTEA;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS image_mime  TEXT;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS video_data  BYTEA;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS video_mime  TEXT;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS doc_data    BYTEA;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS doc_mime    TEXT;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS doc_original TEXT;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS shared_post_id   INTEGER REFERENCES posts (id) ON DELETE SET NULL;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS shared_course_id INTEGER REFERENCES courses (item_id) ON DELETE SET NULL;
ALTER TABLE direct_messages ALTER COLUMN content SET DEFAULT '';

-- Realtime: thời điểm người nhận đã đọc tin (cho "đã xem") + lần online gần nhất của user (presence).
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen TIMESTAMPTZ;
-- Lọc nhanh tin chưa đọc theo người nhận (đánh dấu đã xem).
CREATE INDEX IF NOT EXISTS idx_dm_unread ON direct_messages (recipient_id, sender_id) WHERE read_at IS NULL;

-- ── Bài học trong khóa học + tiến độ theo từng bài ─────────────
CREATE TABLE IF NOT EXISTS lessons (
  id         SERIAL PRIMARY KEY,
  course_id  INTEGER NOT NULL REFERENCES courses (item_id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  youtube_id TEXT NOT NULL,
  added_by   INTEGER REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS body_markdown TEXT;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS sort_order INTEGER;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS sql_fixture_key TEXT;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS sql_random_case_count SMALLINT CHECK (sql_random_case_count BETWEEN 0 AND 5);
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS sql_frozen_cases JSONB;

CREATE TABLE IF NOT EXISTS sql_frozen_datasets (
  id UUID PRIMARY KEY,
  owner_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
  snapshot BYTEA NOT NULL CHECK (octet_length(snapshot) BETWEEN 1 AND 12582912)
);
ALTER TABLE sql_frozen_datasets ADD COLUMN IF NOT EXISTS name TEXT
  CHECK (char_length(name) BETWEEN 1 AND 100);
ALTER TABLE sql_frozen_datasets ADD COLUMN IF NOT EXISTS import_review JSONB;
-- A removed dataset retains its UUID so a retry cannot recreate it from an old preview.
CREATE TABLE IF NOT EXISTS sql_hidden_review_events (
  id BIGSERIAL PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('regenerated', 'approved')),
  dataset_id UUID NOT NULL,
  previous_dataset_id UUID,
  actor_id INTEGER NOT NULL,
  actor_name TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  course_id INTEGER NOT NULL,
  course_title TEXT NOT NULL,
  lesson_id INTEGER NOT NULL,
  lesson_title TEXT NOT NULL,
  exercise_title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE sql_frozen_datasets ALTER COLUMN snapshot DROP NOT NULL;
CREATE TABLE IF NOT EXISTS sql_frozen_dataset_deletions (
  dataset_id UUID PRIMARY KEY,
  dataset_name TEXT,
  deleted_by_id INTEGER NOT NULL,
  deleted_by_name TEXT NOT NULL,
  deleted_by_email TEXT NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_sql_frozen_dataset_deletions_recent
  ON sql_frozen_dataset_deletions (deleted_at DESC, dataset_id DESC);
CREATE TABLE IF NOT EXISTS sql_frozen_history_exports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id INTEGER NOT NULL,
  actor_name TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  filters JSONB NOT NULL CHECK (jsonb_typeof(filters) = 'object'),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  status TEXT NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'completed', 'interrupted'))
);
ALTER TABLE sql_frozen_history_exports ADD COLUMN IF NOT EXISTS export_kind TEXT NOT NULL DEFAULT 'deletion_history';
ALTER TABLE sql_frozen_history_exports ADD COLUMN IF NOT EXISTS row_count BIGINT CHECK (row_count >= 0);
ALTER TABLE sql_frozen_history_exports ADD COLUMN IF NOT EXISTS actor_role TEXT CHECK (actor_role IN ('admin', 'user'));
DO $csv_export_schema$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'sql_frozen_history_exports'::regclass AND conname IN ('sql_frozen_history_exports_kind_allowed', 'sql_frozen_history_exports_kind_v2')
  ) THEN
    ALTER TABLE sql_frozen_history_exports
      DROP CONSTRAINT IF EXISTS sql_frozen_history_exports_export_kind_check,
      ADD CONSTRAINT sql_frozen_history_exports_kind_allowed
        CHECK (export_kind IN ('deletion_history', 'export_audit', 'study_progress'));
  END IF;
END $csv_export_schema$;
DO $hidden_csv_export_schema$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = 'sql_frozen_history_exports'::regclass AND conname = 'sql_frozen_history_exports_kind_v2') THEN
    ALTER TABLE sql_frozen_history_exports DROP CONSTRAINT IF EXISTS sql_frozen_history_exports_kind_allowed;
    ALTER TABLE sql_frozen_history_exports ADD CONSTRAINT sql_frozen_history_exports_kind_v2
      CHECK (export_kind IN ('deletion_history', 'export_audit', 'study_progress', 'hidden_history'));
  END IF;
END $hidden_csv_export_schema$;
CREATE INDEX IF NOT EXISTS idx_sql_frozen_history_exports_recent
  ON sql_frozen_history_exports (requested_at DESC, id DESC);
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS admin_edited BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS publication_state TEXT NOT NULL DEFAULT 'published'
  CHECK (publication_state IN ('draft', 'published', 'hidden'));
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS draft_content JSONB;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS sql_exercise JSONB;
CREATE SEQUENCE IF NOT EXISTS sql_exercise_ids AS INTEGER;
ALTER TABLE lessons ALTER COLUMN youtube_id DROP NOT NULL;
DO $lesson_schema$
BEGIN
  ALTER TABLE lessons DROP CONSTRAINT IF EXISTS lessons_has_content;
  ALTER TABLE lessons DROP CONSTRAINT IF EXISTS lessons_publication_has_content;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'lessons_publication_has_learning_content' AND conrelid = 'lessons'::regclass
  ) THEN
    ALTER TABLE lessons ADD CONSTRAINT lessons_publication_has_learning_content
      CHECK (publication_state = 'draft' OR youtube_id IS NOT NULL
        OR NULLIF(btrim(body_markdown), '') IS NOT NULL OR sql_exercise IS NOT NULL);
  END IF;
END $lesson_schema$;
CREATE INDEX IF NOT EXISTS idx_lessons_course ON lessons (course_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lessons_sql_fixture
  ON lessons (course_id, sql_fixture_key) WHERE sql_fixture_key IS NOT NULL;

-- Preserve the fixture identity when an existing SQL lesson is renamed or moved.
WITH fixture(key) AS (VALUES
  ('Thiết kế bảng và nạp dữ liệu'),
  ('Lọc dữ liệu và kết hợp bảng'),
  ('Thống kê tiến độ theo khóa'),
  ('Bài tổng kết — cập nhật và kiểm tra giao dịch')
)
UPDATE lessons l SET sql_fixture_key = fixture.key
FROM fixture
WHERE l.id = (
  SELECT id FROM lessons
   WHERE course_id = -1 AND title = fixture.key AND sql_fixture_key IS NULL
     AND added_by IS NULL AND body_markdown IS NOT NULL AND NOT admin_edited
   ORDER BY id LIMIT 1
)
AND NOT EXISTS (
  SELECT 1 FROM lessons WHERE course_id = -1 AND sql_fixture_key = fixture.key
);

CREATE TABLE IF NOT EXISTS lesson_progress (
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  lesson_id    INTEGER NOT NULL REFERENCES lessons (id) ON DELETE CASCADE,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, lesson_id)
);

CREATE TABLE IF NOT EXISTS lesson_sql_completions (
  user_id          INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  lesson_id        INTEGER NOT NULL REFERENCES lessons (id) ON DELETE CASCADE,
  example_index    INTEGER NOT NULL CHECK (example_index >= 0),
  exercise_version UUID NOT NULL,
  PRIMARY KEY (user_id, lesson_id, example_index)
);
CREATE INDEX IF NOT EXISTS idx_lesson_sql_completions_lesson ON lesson_sql_completions (lesson_id);

-- The earlier single exercise used slot 0 in drafts and history.
INSERT INTO lesson_sql_completions (user_id, lesson_id, example_index, exercise_version)
SELECT p.user_id, l.id, 0, (l.sql_exercise->>'version')::uuid
  FROM lessons l JOIN lesson_progress p ON p.lesson_id = l.id
 WHERE jsonb_typeof(l.sql_exercise) = 'object'
ON CONFLICT DO NOTHING;
UPDATE lessons SET sql_exercise = jsonb_build_array(sql_exercise || '{"id":0,"title":""}'::jsonb)
 WHERE jsonb_typeof(sql_exercise) = 'object';
UPDATE lessons
   SET draft_content = (draft_content - 'sqlExercise') || jsonb_build_object('sqlExercises',
     CASE WHEN jsonb_typeof(draft_content->'sqlExercise') = 'object'
          THEN jsonb_build_array((draft_content->'sqlExercise') || '{"id":0,"title":""}'::jsonb)
          ELSE '[]'::jsonb END)
 WHERE draft_content ? 'sqlExercise';

CREATE TABLE IF NOT EXISTS lesson_sql_drafts (
  user_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  lesson_id     INTEGER NOT NULL REFERENCES lessons (id) ON DELETE CASCADE,
  example_index INTEGER NOT NULL CHECK (example_index >= 0),
  sql_text      TEXT NOT NULL CHECK (char_length(sql_text) <= 8000),
  revision      INTEGER NOT NULL DEFAULT 1,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, lesson_id, example_index)
);

CREATE TABLE IF NOT EXISTS lesson_sql_attempts (
  user_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  lesson_id     INTEGER NOT NULL REFERENCES lessons (id) ON DELETE CASCADE,
  attempt_id    UUID NOT NULL,
  example_index INTEGER NOT NULL CHECK (example_index >= 0),
  sql_text      TEXT NOT NULL CHECK (char_length(sql_text) <= 8000),
  action        TEXT NOT NULL CHECK (action IN ('run', 'check')),
  outcome       TEXT NOT NULL CHECK (outcome IN ('ran', 'correct', 'different', 'sql-error', 'limit', 'unavailable')),
  feedback      TEXT NOT NULL,
  hints         TEXT[] NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, lesson_id, attempt_id)
);
CREATE INDEX IF NOT EXISTS idx_lesson_sql_attempts_recent
  ON lesson_sql_attempts (user_id, lesson_id, created_at DESC, attempt_id DESC);

-- ── Duyệt đóng góp: admin thêm trực tiếp = approved; user đóng góp = chờ duyệt ──
-- Khi thêm cột LẦN ĐẦU dùng DEFAULT true để grandfather dữ liệu CŨ (đã có sẵn) thành approved;
-- ngay sau đó hạ DEFAULT về false để mọi bản ghi MỚI mặc định = chờ duyệt (fail-closed).
-- => Dù có đường insert nào quên truyền 'approved', nội dung user vẫn KHÔNG tự lên công khai.
ALTER TABLE lessons     ADD COLUMN IF NOT EXISTS approved BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS approved BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE lessons     ALTER COLUMN approved SET DEFAULT false;
ALTER TABLE attachments ALTER COLUMN approved SET DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_lessons_pending     ON lessons (course_id)     WHERE approved = false;
CREATE INDEX IF NOT EXISTS idx_attachments_pending ON attachments (course_id) WHERE approved = false;
