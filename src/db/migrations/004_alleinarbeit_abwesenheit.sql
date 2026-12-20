-- Stufe 3: Alleinarbeiterschutz (Lebenszeichen-Abfrage), Abwesenheiten (Urlaub/Krank), Schichtbörse

-- Lebenszeichen-Abfrage je Objekt (Minuten); NULL = aus
ALTER TABLE objects ADD COLUMN welfare_interval_min INTEGER CHECK (welfare_interval_min IS NULL OR welfare_interval_min BETWEEN 5 AND 240);

ALTER TABLE company
  ADD COLUMN welfare_grace_min INTEGER NOT NULL DEFAULT 5 CHECK (welfare_grace_min BETWEEN 1 AND 60),
  ADD COLUMN allow_shift_claim BOOLEAN NOT NULL DEFAULT TRUE;   -- Mitarbeiter dürfen offene Schichten selbst übernehmen

ALTER TABLE shifts
  ADD COLUMN welfare_interval_min INTEGER,
  ADD COLUMN welfare_due_at TIMESTAMPTZ,
  ADD COLUMN welfare_notified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN last_welfare_at TIMESTAMPTZ;
CREATE INDEX shifts_welfare_due_idx ON shifts(welfare_due_at) WHERE ended_at IS NULL AND welfare_due_at IS NOT NULL;

CREATE TABLE absences (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('vacation','sick','off','other')),
  from_date   DATE NOT NULL,
  to_date     DATE NOT NULL,
  status      TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','cancelled')),
  note        TEXT,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at  TIMESTAMPTZ,
  decision_note TEXT,
  released_shifts INTEGER NOT NULL DEFAULT 0,
  CHECK (to_date >= from_date)
);
CREATE INDEX absences_user_idx ON absences(user_id, from_date, to_date);

ALTER TABLE alerts DROP CONSTRAINT alerts_type_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_type_check CHECK (type IN
  ('outside_radius','missed_control','missing_checkout','blocked_scan','no_show','sos','incident','qualification','welfare','absence'));
