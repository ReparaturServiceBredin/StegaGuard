-- Stufe 2: Personal & §34a-Qualifikationen, Löhne, Zuschläge, Subunternehmer-Sätze, Kundenrechnungen

CREATE TABLE qualification_types (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,
  validity_months INTEGER CHECK (validity_months IS NULL OR validity_months BETWEEN 1 AND 240),
  is_basic        BOOLEAN NOT NULL DEFAULT FALSE,   -- erfüllt die Grundvoraussetzung nach §34a GewO
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  sort            INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE employee_qualifications (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type_id         INTEGER NOT NULL REFERENCES qualification_types(id) ON DELETE CASCADE,
  valid_from      DATE,
  valid_until     DATE,
  document_no     TEXT,
  notified        TEXT CHECK (notified IN ('soon','expired')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, type_id),
  CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until >= valid_from)
);
CREATE INDEX employee_qual_until_idx ON employee_qualifications(valid_until);

-- Pflicht-Qualifikationen je Objekt (z. B. Ersthelfer, Sachkunde)
CREATE TABLE object_required_qualifications (
  object_id INTEGER NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  type_id   INTEGER NOT NULL REFERENCES qualification_types(id) ON DELETE CASCADE,
  PRIMARY KEY (object_id, type_id)
);

ALTER TABLE users
  ADD COLUMN bewacher_id TEXT,                 -- Bewacher-ID aus dem Bewacherregister
  ADD COLUMN hourly_wage NUMERIC(8,2);         -- Stundenlohn brutto (nur eigenes Personal)

ALTER TABLE subcontractors ADD COLUMN hourly_rate NUMERIC(8,2);  -- vereinbarter Verrechnungssatz

ALTER TABLE company
  ADD COLUMN require_basic_qualification BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN night_start TIME NOT NULL DEFAULT '22:00',
  ADD COLUMN night_end   TIME NOT NULL DEFAULT '06:00',
  ADD COLUMN night_pct   NUMERIC(5,2) NOT NULL DEFAULT 25,
  ADD COLUMN sunday_pct  NUMERIC(5,2) NOT NULL DEFAULT 50,
  ADD COLUMN holiday_pct NUMERIC(5,2) NOT NULL DEFAULT 100,
  ADD COLUMN holiday_state TEXT NOT NULL DEFAULT 'BW',
  ADD COLUMN bill_sunday_holiday BOOLEAN NOT NULL DEFAULT TRUE,  -- Sonn-/Feiertagszuschlag auch dem Kunden berechnen
  ADD COLUMN vat_rate     NUMERIC(5,2) NOT NULL DEFAULT 19,
  ADD COLUMN payment_days INTEGER NOT NULL DEFAULT 14,
  ADD COLUMN tax_number   TEXT,
  ADD COLUMN vat_id       TEXT,
  ADD COLUMN iban         TEXT,
  ADD COLUMN bic          TEXT,
  ADD COLUMN bank_name    TEXT,
  ADD COLUMN invoice_prefix TEXT NOT NULL DEFAULT 'RE';

CREATE TABLE invoices (
  id                SERIAL PRIMARY KEY,
  number            TEXT NOT NULL UNIQUE,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  month             DATE NOT NULL,
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','cancelled')),
  net               NUMERIC(12,2) NOT NULL,
  vat_rate          NUMERIC(5,2) NOT NULL,
  vat               NUMERIC(12,2) NOT NULL,
  gross             NUMERIC(12,2) NOT NULL,
  lines             JSONB NOT NULL,
  customer_snapshot JSONB NOT NULL,
  company_snapshot  JSONB NOT NULL,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  due_date          DATE NOT NULL,
  paid_at           TIMESTAMPTZ,
  cancelled_at      TIMESTAMPTZ,
  cancel_reason     TEXT
);
CREATE UNIQUE INDEX invoices_customer_month_uq ON invoices(customer_id, month) WHERE status <> 'cancelled';

ALTER TABLE alerts DROP CONSTRAINT alerts_type_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_type_check CHECK (type IN
  ('outside_radius','missed_control','missing_checkout','blocked_scan','no_show','sos','incident','qualification'));
