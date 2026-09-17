CREATE TABLE IF NOT EXISTS transactions (
    id              INTEGER PRIMARY KEY,
    account_number  TEXT NOT NULL,
    booking_datetime TEXT NOT NULL,
    booking_day     TEXT NOT NULL,
    value_date      TEXT,
    amount_cents    INTEGER NOT NULL,
    booking_key     TEXT,
    booking_type    TEXT,
    recipient_raw   TEXT NOT NULL,
    recipient_iban  TEXT,
    recipient_bic   TEXT,
    creditor_id     TEXT,
    mandate_ref     TEXT,
    mandate_date    TEXT,
    purpose         TEXT NOT NULL DEFAULT '',
    recipient_clean TEXT,
    category_0      TEXT,
    category_1      TEXT,
    category_2      TEXT,
    is_fixed        INTEGER NOT NULL DEFAULT 0,
    flow_type       TEXT,
    direction       TEXT NOT NULL,
    dedup_hash      TEXT NOT NULL UNIQUE,
    category_source TEXT,
    source_file     TEXT NOT NULL,
    imported_at     TEXT NOT NULL,
    note            TEXT
);
CREATE INDEX IF NOT EXISTS idx_tx_booking_day ON transactions(booking_day);
CREATE INDEX IF NOT EXISTS idx_tx_category ON transactions(category_0, category_1, category_2);
CREATE INDEX IF NOT EXISTS idx_tx_recipient ON transactions(recipient_clean);

CREATE TABLE IF NOT EXISTS category_rules (
    id              INTEGER PRIMARY KEY,
    recipient_clean TEXT NOT NULL UNIQUE,
    category_0      TEXT NOT NULL,
    category_1      TEXT,
    category_2      TEXT,
    is_fixed        INTEGER NOT NULL DEFAULT 0,
    flow_type       TEXT
);

CREATE TABLE IF NOT EXISTS recipient_aliases (
    id              INTEGER PRIMARY KEY,
    raw_pattern     TEXT NOT NULL UNIQUE,
    recipient_clean TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS import_batches (
    id                  INTEGER PRIMARY KEY,
    filename            TEXT NOT NULL,
    imported_at         TEXT NOT NULL,
    row_count           INTEGER NOT NULL,
    new_count           INTEGER NOT NULL,
    duplicate_count     INTEGER NOT NULL,
    needs_review_count  INTEGER NOT NULL,
    skipped_count       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS app_metadata (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS match_rules (
    id                  INTEGER PRIMARY KEY,
    name                TEXT NOT NULL,
    priority            INTEGER NOT NULL DEFAULT 100,
    active              INTEGER NOT NULL DEFAULT 1,
    recipient_clean     TEXT NOT NULL,
    recipient_contains  TEXT,
    purpose_contains    TEXT,
    iban_equals         TEXT,
    booking_type_equals TEXT,
    amount_min_cents    INTEGER,
    amount_max_cents    INTEGER,
    created_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS budgets (
    id              INTEGER PRIMARY KEY,
    category_0      TEXT NOT NULL,
    category_1      TEXT,
    monthly_cents   INTEGER NOT NULL,
    active          INTEGER NOT NULL DEFAULT 1,
    UNIQUE(category_0, category_1)
);

CREATE TABLE IF NOT EXISTS filter_presets (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    filter_json TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
