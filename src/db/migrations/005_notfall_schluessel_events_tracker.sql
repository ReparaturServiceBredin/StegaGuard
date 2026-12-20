-- Stufe 4: Notfall-Stempeln, Filialleiter, Schlüsselübergabe, Veranstaltungen mit Positionen,
-- automatische Rechnungen/Mahnungen/DATEV, GPS-Tracker-Schnittstelle

/* ---------- Filialleiter + Stempel-PIN ---------- */
ALTER TABLE users
  ADD COLUMN branch_id        INTEGER REFERENCES branches(id) ON DELETE SET NULL,  -- Stammfiliale (Mitarbeiter) bzw. Filiale (Filialleiter)
  ADD COLUMN pin_hash         TEXT,
  ADD COLUMN pin_failed       INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN pin_locked_until TIMESTAMPTZ;
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('superadmin','sub_admin','branch_admin','employee','customer'));
ALTER TABLE users ADD CONSTRAINT users_branch_admin_check CHECK (role <> 'branch_admin' OR (branch_id IS NOT NULL AND subcontractor_id IS NULL));
CREATE INDEX users_branch_idx ON users(branch_id);

/* ---------- Notfall-Stempeln ---------- */
ALTER TABLE shifts
  ADD COLUMN manual        BOOLEAN NOT NULL DEFAULT FALSE,   -- von der Leitstelle nachgetragen (kein Scan)
  ADD COLUMN manual_reason TEXT,
  ADD COLUMN manual_by     INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE scans
  ADD COLUMN source      TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app','proxy','terminal')),
  ADD COLUMN via_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;  -- Gerät/Konto, über das gestempelt wurde

ALTER TABLE company
  ADD COLUMN proxy_scan_enabled BOOLEAN NOT NULL DEFAULT TRUE;

/* ---------- Schlüssel & Ausrüstung ---------- */
CREATE TABLE keys (
  id             SERIAL PRIMARY KEY,
  object_id      INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  label          TEXT NOT NULL,
  code           TEXT,                       -- Schlüssel-/Inventarnummer
  kind           TEXT NOT NULL DEFAULT 'key' CHECK (kind IN ('key','card','radio','device','document','other')),
  home           TEXT,                       -- Aufbewahrungsort, z. B. „Schlüsseltresor Pforte“
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  holder_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  holder_name    TEXT,                       -- externer Empfänger (Kunde, Hausmeister)
  held_since     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX keys_object_idx ON keys(object_id);
CREATE INDEX keys_holder_idx ON keys(holder_user_id);

CREATE TABLE key_handovers (
  id            BIGSERIAL PRIMARY KEY,
  object_id     INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  shift_id      BIGINT REFERENCES shifts(id) ON DELETE SET NULL,
  from_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  from_label    TEXT NOT NULL,               -- Name bzw. „Tresor/Aufbewahrungsort“
  to_user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  to_label      TEXT NOT NULL,
  to_kind       TEXT NOT NULL CHECK (to_kind IN ('employee','external','storage')),
  signer_name   TEXT,
  strokes       JSONB,                       -- Unterschrift des Empfängers
  note          TEXT,
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX key_handovers_object_idx ON key_handovers(object_id, created_at);
CREATE TABLE key_handover_items (
  handover_id BIGINT NOT NULL REFERENCES key_handovers(id) ON DELETE CASCADE,
  key_id      INTEGER NOT NULL REFERENCES keys(id) ON DELETE CASCADE,
  key_label   TEXT NOT NULL,
  PRIMARY KEY (handover_id, key_id)
);

/* ---------- Veranstaltungen mit Positionen ---------- */
ALTER TABLE orders ADD COLUMN kind TEXT NOT NULL DEFAULT 'recurring' CHECK (kind IN ('recurring','event'));
CREATE TABLE order_positions (
  id          SERIAL PRIMARY KEY,
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  headcount   INTEGER NOT NULL DEFAULT 1 CHECK (headcount BETWEEN 1 AND 50),
  start_time  TIME NOT NULL,
  end_time    TIME NOT NULL,
  hourly_rate NUMERIC(10,2),
  sort        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX order_positions_order_idx ON order_positions(order_id);
ALTER TABLE planned_shifts ADD COLUMN position_id INTEGER REFERENCES order_positions(id) ON DELETE SET NULL;

/* ---------- Automatische Rechnungen, Mahnungen, DATEV ---------- */
ALTER TABLE customers
  ADD COLUMN invoice_mode      TEXT NOT NULL DEFAULT 'manual' CHECK (invoice_mode IN ('manual','monthly','per_event')),
  ADD COLUMN invoice_auto_send BOOLEAN NOT NULL DEFAULT FALSE,   -- FALSE = Entwurf zur Freigabe
  ADD COLUMN debitor_no        INTEGER;

ALTER TABLE invoices ALTER COLUMN number DROP NOT NULL;
ALTER TABLE invoices DROP CONSTRAINT invoices_status_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_status_check CHECK (status IN ('draft','open','paid','cancelled'));
ALTER TABLE invoices ADD CONSTRAINT invoices_number_check CHECK (status = 'draft' OR number IS NOT NULL);
ALTER TABLE invoices
  ADD COLUMN order_id         INTEGER REFERENCES orders(id) ON DELETE SET NULL,  -- gesetzt bei Rechnung je Veranstaltung
  ADD COLUMN period_label     TEXT,
  ADD COLUMN auto_created     BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN issued_at        TIMESTAMPTZ,
  ADD COLUMN sent_at          TIMESTAMPTZ,
  ADD COLUMN sent_to          TEXT,
  ADD COLUMN reminder_count   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN last_reminder_at TIMESTAMPTZ;
UPDATE invoices SET issued_at = created_at WHERE issued_at IS NULL;
DROP INDEX invoices_customer_month_uq;
CREATE UNIQUE INDEX invoices_customer_month_uq ON invoices(customer_id, month) WHERE status <> 'cancelled' AND order_id IS NULL;
CREATE UNIQUE INDEX invoices_order_uq ON invoices(order_id) WHERE status <> 'cancelled' AND order_id IS NOT NULL;

ALTER TABLE company
  ADD COLUMN reminders_enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN reminder_after_days   INTEGER NOT NULL DEFAULT 7 CHECK (reminder_after_days BETWEEN 1 AND 60),
  ADD COLUMN reminder_max          INTEGER NOT NULL DEFAULT 2 CHECK (reminder_max BETWEEN 0 AND 5),
  ADD COLUMN datev_consultant_no   TEXT,
  ADD COLUMN datev_client_no       TEXT,
  ADD COLUMN datev_revenue_account TEXT NOT NULL DEFAULT '8400',
  ADD COLUMN datev_debitor_start   INTEGER NOT NULL DEFAULT 10000,
  ADD COLUMN auto_invoice_day      INTEGER NOT NULL DEFAULT 1 CHECK (auto_invoice_day BETWEEN 1 AND 28);

/* ---------- GPS-Tracker ---------- */
CREATE TABLE tracker_devices (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  identifier    TEXT NOT NULL UNIQUE,         -- Geräte-ID/IMEI, wie sie der Tracker meldet
  token         TEXT NOT NULL UNIQUE,         -- geheimer Schlüssel in der Server-Adresse des Trackers
  user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at  TIMESTAMPTZ,
  last_battery  NUMERIC(5,1),
  last_in_shift BOOLEAN,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE tracker_positions (
  id          BIGSERIAL PRIMARY KEY,
  device_id   INTEGER NOT NULL REFERENCES tracker_devices(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shift_id    BIGINT NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  recorded_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  lat         DOUBLE PRECISION NOT NULL,
  lng         DOUBLE PRECISION NOT NULL,
  accuracy_m  DOUBLE PRECISION,
  speed_kmh   DOUBLE PRECISION,
  battery     NUMERIC(5,1)
);
CREATE INDEX tracker_positions_shift_idx ON tracker_positions(shift_id, recorded_at);
CREATE INDEX tracker_positions_recorded_idx ON tracker_positions(recorded_at);

ALTER TABLE company
  ADD COLUMN tracker_enabled        BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN tracker_webhook_token  TEXT,
  ADD COLUMN tracker_retention_days INTEGER NOT NULL DEFAULT 30 CHECK (tracker_retention_days BETWEEN 1 AND 365);

ALTER TABLE alerts DROP CONSTRAINT alerts_type_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_type_check CHECK (type IN
  ('outside_radius','missed_control','missing_checkout','blocked_scan','no_show','sos','incident','qualification','welfare','absence',
   'keys','manual_entry','tracker'));
