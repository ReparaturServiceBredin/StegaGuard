-- Stufe 1: Kunden & Aufträge, Schichtplan (Soll/Ist), Wachbuch, Unterschriften, Kundenportal, Notruf

CREATE TABLE customers (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  contact_name TEXT,
  email        TEXT,
  phone        TEXT,
  address      TEXT,
  report_email TEXT,            -- Empfänger der Leistungsnachweise (Standard: email)
  notes        TEXT,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE objects ADD COLUMN customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL;
CREATE INDEX objects_customer_idx ON objects(customer_id);

ALTER TABLE company
  ADD COLUMN emergency_phone TEXT,
  ADD COLUMN noshow_minutes  INTEGER NOT NULL DEFAULT 15 CHECK (noshow_minutes BETWEEN 1 AND 240);

-- Auftrag = Leistungsvereinbarung für ein Objekt inkl. Schichtmuster
CREATE TABLE orders (
  id                SERIAL PRIMARY KEY,
  object_id         INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  title             TEXT NOT NULL,
  valid_from        DATE NOT NULL,
  valid_to          DATE,
  scope             TEXT,          -- Leistungsumfang (für Bericht/Angebot)
  instructions      TEXT,          -- Dienstanweisung für das Wachpersonal
  hourly_rate       NUMERIC(10,2),
  report_mode       TEXT NOT NULL DEFAULT 'shift' CHECK (report_mode IN ('shift','none')),
  require_signature BOOLEAN NOT NULL DEFAULT FALSE,
  weekdays          INTEGER[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}',  -- ISO: 1 = Montag … 7 = Sonntag
  start_time        TIME,
  end_time          TIME,
  headcount         INTEGER NOT NULL DEFAULT 1 CHECK (headcount BETWEEN 1 AND 20),
  active            BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX orders_object_idx ON orders(object_id);

-- Geplante Schichten (Soll)
CREATE TABLE planned_shifts (
  id               BIGSERIAL PRIMARY KEY,
  order_id         INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  object_id        INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  user_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  starts_at        TIMESTAMPTZ NOT NULL,
  ends_at          TIMESTAMPTZ NOT NULL,
  note             TEXT,
  noshow_notified  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX planned_starts_idx ON planned_shifts(starts_at);
CREATE INDEX planned_user_idx ON planned_shifts(user_id, starts_at);
CREATE INDEX planned_object_idx ON planned_shifts(object_id, starts_at);

-- Ist-Dienst mit geplanter Schicht verknüpfen, Berichtsversand merken
ALTER TABLE shifts
  ADD COLUMN planned_shift_id BIGINT REFERENCES planned_shifts(id) ON DELETE SET NULL,
  ADD COLUMN report_sent_at   TIMESTAMPTZ,
  ADD COLUMN report_sent_to   TEXT,
  ADD COLUMN report_error     TEXT,
  ADD COLUMN signature_skipped_reason TEXT;
CREATE UNIQUE INDEX shifts_planned_uq ON shifts(planned_shift_id) WHERE planned_shift_id IS NOT NULL;

-- Digitales Wachbuch
CREATE TABLE incidents (
  id          BIGSERIAL PRIMARY KEY,
  shift_id    BIGINT NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  object_id   INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  category    TEXT NOT NULL,
  severity    TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','important','critical')),
  text        TEXT NOT NULL,
  lat         DOUBLE PRECISION,
  lng         DOUBLE PRECISION,
  accuracy_m  DOUBLE PRECISION,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX incidents_created_idx ON incidents(created_at);
CREATE INDEX incidents_object_idx ON incidents(object_id, created_at);

CREATE TABLE incident_photos (
  id          BIGSERIAL PRIMARY KEY,
  incident_id BIGINT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  mime        TEXT NOT NULL,
  data        BYTEA NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX incident_photos_idx ON incident_photos(incident_id);

-- Unterschriften (als Vektor-Striche gespeichert: {w, h, strokes: [[[x,y],…],…]})
CREATE TABLE shift_signatures (
  id          BIGSERIAL PRIMARY KEY,
  shift_id    BIGINT NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  signer_name TEXT NOT NULL,
  signer_role TEXT NOT NULL CHECK (signer_role IN ('customer','guard')),
  strokes     JSONB NOT NULL,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shift_id, signer_role)
);

-- Monatsbestätigung durch den Kunden im Portal
CREATE TABLE report_confirmations (
  id             SERIAL PRIMARY KEY,
  customer_id    INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  month          DATE NOT NULL,
  confirmed_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  confirmed_name TEXT NOT NULL,
  remark         TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (customer_id, month)
);

-- Neue Warnungsarten
ALTER TABLE alerts DROP CONSTRAINT alerts_type_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_type_check CHECK (type IN
  ('outside_radius','missed_control','missing_checkout','blocked_scan','no_show','sos','incident'));
ALTER TABLE alerts
  ADD COLUMN planned_shift_id BIGINT REFERENCES planned_shifts(id) ON DELETE CASCADE,
  ADD COLUMN incident_id      BIGINT REFERENCES incidents(id) ON DELETE CASCADE,
  ADD COLUMN lat              DOUBLE PRECISION,
  ADD COLUMN lng              DOUBLE PRECISION,
  ADD COLUMN accuracy_m       DOUBLE PRECISION;

-- Rolle "Kunde" (Kundenportal)
ALTER TABLE users ADD COLUMN customer_id INTEGER REFERENCES customers(id) ON DELETE RESTRICT;
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('superadmin','sub_admin','employee','customer'));
ALTER TABLE users ADD CONSTRAINT users_customer_check CHECK (
  (role = 'customer' AND customer_id IS NOT NULL AND subcontractor_id IS NULL) OR (role <> 'customer' AND customer_id IS NULL));
