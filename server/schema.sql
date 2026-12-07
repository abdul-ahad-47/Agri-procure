-- ==============================================================================
-- AGRI-PROCURE: LOCAL SQLITE DATABASE SCHEMA
-- Persistent relational schema with primary keys, foreign keys & indexes
-- ==============================================================================

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    farmer_id TEXT UNIQUE,
    name TEXT NOT NULL,
    mobile TEXT UNIQUE NOT NULL,
    email TEXT,
    aadhaar TEXT,
    village TEXT DEFAULT '',
    district TEXT DEFAULT '',
    state TEXT DEFAULT '',
    address TEXT DEFAULT '',
    role TEXT NOT NULL DEFAULT 'farmer' CHECK (role IN ('farmer', 'worker', 'officer')),
    password_hash TEXT NOT NULL,
    face_image_url TEXT DEFAULT '/hero_farmer.jpg',
    bank_account TEXT DEFAULT 'State Bank of India (Ending in 4092)',
    ifsc TEXT DEFAULT 'SBIN0001234',
    designation TEXT,
    zone TEXT,
    mandi_id TEXT,
    mandi_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS farmer_crops (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    crop_name TEXT NOT NULL,
    area_acres REAL NOT NULL DEFAULT 1.0,
    expected_yield_quintals REAL NOT NULL DEFAULT 10.0,
    msp_per_qtl REAL NOT NULL DEFAULT 2320.0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS procurement_centres (
    id TEXT PRIMARY KEY,
    centre_code TEXT UNIQUE NOT NULL,
    centre_name TEXT NOT NULL,
    state TEXT,
    district TEXT,
    village TEXT,
    daily_capacity INTEGER NOT NULL DEFAULT 200,
    active_counters INTEGER NOT NULL DEFAULT 3,
    historical_avg_mins INTEGER NOT NULL DEFAULT 20,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    booking_id TEXT UNIQUE NOT NULL,
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    crop_id TEXT REFERENCES farmer_crops(id) ON DELETE SET NULL,
    crop_name TEXT NOT NULL,
    centre_id TEXT NOT NULL REFERENCES procurement_centres(id) ON DELETE RESTRICT,
    slot_date TEXT NOT NULL,
    slot_time TEXT NOT NULL,
    expected_quantity REAL NOT NULL DEFAULT 10.0,
    weighed_quantity REAL,
    estimated_processing_time INTEGER NOT NULL DEFAULT 30,
    status TEXT NOT NULL DEFAULT 'BOOKED' CHECK (status IN ('BOOKED', 'ARRIVED', 'QUALITY_CHECK', 'WEIGHING', 'PROCUREMENT', 'PAYMENT', 'COMPLETED', 'REJECTED', 'CANCELLED')),
    stage_status TEXT NOT NULL DEFAULT 'CONFIRMED',
    face_verified INTEGER NOT NULL DEFAULT 0,
    rejection_reason TEXT,
    rejected_by TEXT,
    rejected_at TEXT,
    rejection_details_json TEXT,
    stage_history_json TEXT,
    qr_data TEXT,
    created_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tokens (
    id TEXT PRIMARY KEY,
    booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    centre_code TEXT NOT NULL,
    token_number TEXT NOT NULL,
    queue_position INTEGER NOT NULL DEFAULT 1,
    date TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (centre_code, date, queue_position)
);

CREATE TABLE IF NOT EXISTS workflow (
    id TEXT PRIMARY KEY,
    booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    stage TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    worker_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
    remarks TEXT,
    proof_url TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    amount REAL NOT NULL DEFAULT 0.0,
    msp_per_qtl REAL NOT NULL DEFAULT 2320.0,
    dbt_txn_id TEXT,
    receipt_url TEXT,
    payment_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (payment_status IN ('PENDING', 'DISBURSED', 'FAILED')),
    payment_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    profile_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'info',
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS feedback (
    id TEXT PRIMARY KEY,
    booking_id TEXT,
    centre_name TEXT NOT NULL,
    date TEXT NOT NULL,
    rating INTEGER NOT NULL DEFAULT 4 CHECK (rating >= 1 AND rating <= 5),
    category TEXT NOT NULL,
    feedback_text TEXT NOT NULL DEFAULT '',
    stage TEXT NOT NULL,
    anonymous_ref TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bottlenecks (
    id TEXT PRIMARY KEY,
    centre_id TEXT,
    centre_name TEXT NOT NULL,
    stage TEXT NOT NULL,
    expected_mins INTEGER NOT NULL,
    current_mins INTEGER NOT NULL,
    severity TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS fraud_alerts (
    id TEXT PRIMARY KEY,
    booking_id TEXT,
    farmer_id TEXT,
    farmer_name TEXT,
    aadhaar TEXT,
    issue_type TEXT NOT NULL,
    description TEXT NOT NULL,
    severity TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Needs Review',
    timestamp_label TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    block_index INTEGER NOT NULL,
    booking_id TEXT,
    farmer_id TEXT,
    farmer_name TEXT,
    event_name TEXT NOT NULL,
    data_summary TEXT NOT NULL,
    hash TEXT NOT NULL,
    previous_hash TEXT NOT NULL,
    is_tampered INTEGER NOT NULL DEFAULT 0,
    timestamp TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS contact_inquiries (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    contact TEXT NOT NULL,
    message TEXT NOT NULL,
    ticket_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_profiles_farmer_id ON profiles(farmer_id);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON profiles(role);
CREATE INDEX IF NOT EXISTS idx_sessions_profile_id ON sessions(profile_id);
CREATE INDEX IF NOT EXISTS idx_farmer_crops_profile_id ON farmer_crops(profile_id);
CREATE INDEX IF NOT EXISTS idx_bookings_booking_id ON bookings(booking_id);
CREATE INDEX IF NOT EXISTS idx_bookings_profile_id ON bookings(profile_id);
CREATE INDEX IF NOT EXISTS idx_bookings_centre_slot ON bookings(centre_id, slot_date, slot_time);
CREATE INDEX IF NOT EXISTS idx_tokens_centre_date ON tokens(centre_code, date);
CREATE INDEX IF NOT EXISTS idx_workflow_booking_id ON workflow(booking_id);
CREATE INDEX IF NOT EXISTS idx_payments_booking_id ON payments(booking_id);
CREATE INDEX IF NOT EXISTS idx_notifications_profile_id ON notifications(profile_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_block_index ON audit_logs(block_index);
