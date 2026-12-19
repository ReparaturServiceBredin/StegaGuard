-- StegaGuard Grundschema

CREATE TABLE company (
  id                    INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  name                  TEXT NOT NULL,
  address               TEXT,
  retention_days        INTEGER NOT NULL DEFAULT 90 CHECK (retention_days >= 1),
  geofence_mode         TEXT NOT NULL DEFAULT 'flag' CHECK (geofence_mode IN ('flag','block')),
  max_shift_hours       INTEGER NOT NULL DEFAULT 12 CHECK (max_shift_hours >= 1),
  control_grace_minutes INTEGER NOT NULL DEFAULT 10 CHECK (control_grace_minutes >= 0),
  privacy_text          TEXT NOT NULL,
  privacy_version       INTEGER NOT NULL DEFAULT 1,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE branches (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  address    TEXT,
  phone      TEXT,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE objects (
  id                  SERIAL PRIMARY KEY,
  branch_id           INTEGER NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  name                TEXT NOT NULL,
  address             TEXT,
  lat                 DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng                 DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  radius_m            INTEGER NOT NULL DEFAULT 150 CHECK (radius_m BETWEEN 10 AND 10000),
  geofence_mode       TEXT CHECK (geofence_mode IN ('flag','block')), -- NULL = Firmeneinstellung
  control_interval_min INTEGER CHECK (control_interval_min IS NULL OR control_interval_min BETWEEN 5 AND 1440),
  max_shift_hours     INTEGER CHECK (max_shift_hours IS NULL OR max_shift_hours >= 1),
  notes               TEXT,
  qr_token            TEXT NOT NULL UNIQUE,
  qr_active           BOOLEAN NOT NULL DEFAULT TRUE,
  qr_generated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX objects_branch_idx ON objects(branch_id);

CREATE TABLE checkpoints (
  id              SERIAL PRIMARY KEY,
  object_id       INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  qr_token        TEXT NOT NULL UNIQUE,
  qr_generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX checkpoints_object_idx ON checkpoints(object_id);

CREATE TABLE subcontractors (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  contact_name TEXT,
  email        TEXT,
  phone        TEXT,
  address      TEXT,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE subcontractor_branches (
  subcontractor_id INTEGER NOT NULL REFERENCES subcontractors(id) ON DELETE CASCADE,
  branch_id        INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  PRIMARY KEY (subcontractor_id, branch_id)
);

CREATE TABLE subcontractor_objects (
  subcontractor_id INTEGER NOT NULL REFERENCES subcontractors(id) ON DELETE CASCADE,
  object_id        INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  PRIMARY KEY (subcontractor_id, object_id)
);

CREATE TABLE users (
  id                   SERIAL PRIMARY KEY,
  username             TEXT NOT NULL,
  password_hash        TEXT NOT NULL,
  display_name         TEXT NOT NULL,
  role                 TEXT NOT NULL CHECK (role IN ('superadmin','sub_admin','employee')),
  subcontractor_id     INTEGER REFERENCES subcontractors(id) ON DELETE RESTRICT,
  personnel_no         TEXT,
  phone                TEXT,
  active               BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  token_version        INTEGER NOT NULL DEFAULT 0,
  privacy_accepted_at  TIMESTAMPTZ,
  privacy_version      INTEGER,
  last_login_at        TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (role <> 'sub_admin' OR subcontractor_id IS NOT NULL),
  CHECK (role <> 'superadmin' OR subcontractor_id IS NULL)
);
CREATE UNIQUE INDEX users_username_uq ON users (lower(username));
CREATE INDEX users_sub_idx ON users(subcontractor_id);

CREATE TABLE shifts (
  id                   BIGSERIAL PRIMARY KEY,
  user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_id            INTEGER NOT NULL REFERENCES objects(id) ON DELETE RESTRICT,
  subcontractor_id     INTEGER REFERENCES subcontractors(id) ON DELETE SET NULL, -- Snapshot zum Zeitpunkt des Dienstes
  started_at           TIMESTAMPTZ NOT NULL,
  ended_at             TIMESTAMPTZ,
  control_interval_min INTEGER,          -- Snapshot der Objekteinstellung
  next_control_due_at  TIMESTAMPTZ,
  corrected            BOOLEAN NOT NULL DEFAULT FALSE,
  closed_by_admin      BOOLEAN NOT NULL DEFAULT FALSE,
  overdue_notified     BOOLEAN NOT NULL DEFAULT FALSE,
  note                 TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
-- Schutz gegen Doppel-Check-in: höchstens ein offener Dienst pro Mitarbeiter
CREATE UNIQUE INDEX shifts_one_open_per_user ON shifts(user_id) WHERE ended_at IS NULL;
CREATE INDEX shifts_started_idx ON shifts(started_at);
CREATE INDEX shifts_object_idx ON shifts(object_id);

CREATE TABLE scans (
  id               BIGSERIAL PRIMARY KEY,
  shift_id         BIGINT REFERENCES shifts(id) ON DELETE CASCADE,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_id        INTEGER NOT NULL REFERENCES objects(id) ON DELETE RESTRICT,
  checkpoint_id    INTEGER REFERENCES checkpoints(id) ON DELETE SET NULL,
  type             TEXT NOT NULL CHECK (type IN ('check_in','check_out','control')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  lat              DOUBLE PRECISION NOT NULL,
  lng              DOUBLE PRECISION NOT NULL,
  accuracy_m       DOUBLE PRECISION,
  distance_m       DOUBLE PRECISION NOT NULL,
  inside_geofence  BOOLEAN NOT NULL,
  user_agent       TEXT
);
CREATE INDEX scans_created_idx ON scans(created_at);
CREATE INDEX scans_shift_idx ON scans(shift_id);
CREATE INDEX scans_user_idx ON scans(user_id);

CREATE TABLE alerts (
  id               BIGSERIAL PRIMARY KEY,
  type             TEXT NOT NULL CHECK (type IN ('outside_radius','missed_control','missing_checkout','blocked_scan')),
  shift_id         BIGINT REFERENCES shifts(id) ON DELETE CASCADE,
  scan_id          BIGINT REFERENCES scans(id) ON DELETE CASCADE,
  user_id          INTEGER REFERENCES users(id) ON DELETE CASCADE,
  object_id        INTEGER REFERENCES objects(id) ON DELETE CASCADE,
  message          TEXT NOT NULL,
  due_at           TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_at  TIMESTAMPTZ,
  acknowledged_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX alerts_created_idx ON alerts(created_at);
CREATE INDEX alerts_open_idx ON alerts(acknowledged_at) WHERE acknowledged_at IS NULL;

CREATE TABLE shift_corrections (
  id          BIGSERIAL PRIMARY KEY,
  shift_id    BIGINT NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  admin_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  old_started_at TIMESTAMPTZ,
  old_ended_at   TIMESTAMPTZ,
  new_started_at TIMESTAMPTZ,
  new_ended_at   TIMESTAMPTZ,
  reason      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  username    TEXT,
  action      TEXT NOT NULL,
  entity      TEXT,
  entity_id   TEXT,
  details     JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_created_idx ON audit_log(created_at);
