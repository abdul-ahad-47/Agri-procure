import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DATA_DIR = path.resolve(process.cwd(), "data");
export const UPLOADS_DIR = path.resolve(DATA_DIR, "uploads");
const DB_FILE = path.resolve(
  process.cwd(),
  process.env.DB_PATH || "./data/agriprocure.sqlite",
);

fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new DatabaseSync(DB_FILE);
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA journal_mode = WAL;");

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, keyHex] = storedHash.split(":");
  if (!salt || !keyHex) return false;
  const expected = Buffer.from(keyHex, "hex");
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function sha256Hex(input: string): string {
  return "0x" + crypto.createHash("sha256").update(input).digest("hex");
}

export function saveImageUpload(dataUrlOrPath: string | undefined, fallback = "/hero_farmer.jpg"): string {
  if (!dataUrlOrPath || typeof dataUrlOrPath !== "string") return fallback;
  if (dataUrlOrPath.startsWith("/uploads/") || dataUrlOrPath.startsWith("/hero_farmer")) {
    return dataUrlOrPath;
  }

  const match = dataUrlOrPath.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return fallback;

  const ext = match[1] === "jpeg" ? "jpg" : match[1];
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length > 5 * 1024 * 1024) {
    throw new Error("Image exceeds 5MB upload limit.");
  }

  const fileName = `${crypto.randomUUID()}.${ext}`;
  const targetPath = path.resolve(UPLOADS_DIR, fileName);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error("Invalid upload path.");
  }
  fs.writeFileSync(targetPath, buffer);
  return `/uploads/${fileName}`;
}

export function sanitizeProfile(row: Record<string, unknown>) {
  if (!row) return null;
  const address =
    (row.address as string) ||
    [row.village, row.district, row.state].filter(Boolean).join(", ");
  return {
    id: row.id as string,
    farmerId: (row.farmer_id as string) || "",
    farmer_id: (row.farmer_id as string) || "",
    name: row.name as string,
    mobile: row.mobile as string,
    email: (row.email as string) || "",
    aadhaar: (row.aadhaar as string) || "XXXX-XXXX-0000",
    village: (row.village as string) || "",
    district: (row.district as string) || "",
    state: (row.state as string) || "",
    address,
    role: row.role as string,
    faceImage: (row.face_image_url as string) || "/hero_farmer.jpg",
    face_image_url: (row.face_image_url as string) || "/hero_farmer.jpg",
    bankAccount:
      (row.bank_account as string) || "State Bank of India (Ending in 4092)",
    ifsc: (row.ifsc as string) || "DEMO0000000",
    designation: (row.designation as string) || undefined,
    zone: (row.zone as string) || undefined,
    mandiId: (row.mandi_id as string) || undefined,
    mandiName: (row.mandi_name as string) || undefined,
  };
}

export function initializeDatabase(): void {
  const schemaPath = path.resolve(process.cwd(), "server", "schema.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf-8");
  db.exec(schemaSql);

  // Seed procurement centres idempotently
  const centreCountRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM procurement_centres")
    .get() as { cnt: number };

  if (centreCountRow.cnt === 0) {
    const insertCentre = db.prepare(`
      INSERT INTO procurement_centres (id, centre_code, centre_name, state, district, village, daily_capacity, active_counters, historical_avg_mins)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertCentre.run(
      "186c9f3d-34bd-4413-9d95-77687b3fb49b",
      "P",
      "Karnal Central Grain Mandi (HR)",
      "Haryana",
      "Karnal",
      "Taraori",
      200,
      4,
      18,
    );
    insertCentre.run(
      "dfeb5f38-170c-462e-acfd-20c9a158b99c",
      "Q",
      "Ludhiana Main Grain Market (PB)",
      "Punjab",
      "Ludhiana",
      "Samana",
      250,
      3,
      28,
    );
    insertCentre.run(
      "fa417b40-e53f-41cf-ac5c-b4a462a3053e",
      "D",
      "Nalgonda Paddy Procurement Hub (TS)",
      "Telangana",
      "Nalgonda",
      "Miryalaguda",
      150,
      2,
      12,
    );
    insertCentre.run(
      "7157275c-57a9-4972-9386-2268c9079e2c",
      "F",
      "Kota Agricultural Mandi (RJ)",
      "Rajasthan",
      "Kota",
      "Borkheda",
      180,
      3,
      22,
    );
  }

  const demoPasswords = {
    farmer: process.env.DEMO_FARMER_PASSWORD,
    worker: process.env.DEMO_WORKER_PASSWORD,
    officer: process.env.DEMO_OFFICER_PASSWORD,
  };
  const configuredDemoPasswords = Object.values(demoPasswords).filter(Boolean);
  if (
    configuredDemoPasswords.length > 0 &&
    (configuredDemoPasswords.length !== 3 ||
      configuredDemoPasswords.some((password) => password!.length < 12))
  ) {
    throw new Error(
      "Configure all three DEMO_*_PASSWORD values with at least 12 characters, or leave them unset.",
    );
  }

  // Optional local demo profiles are only created when local credentials are configured.
  const profileCountRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM profiles")
    .get() as { cnt: number };

  if (profileCountRow.cnt === 0 && configuredDemoPasswords.length === 3) {
    const insertProfile = db.prepare(`
      INSERT INTO profiles (
        id, farmer_id, name, mobile, email, aadhaar, village, district, state, address,
        role, password_hash, face_image_url, bank_account, ifsc, designation, zone, mandi_id, mandi_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const farmerId = "demo-farmer-001";
    insertProfile.run(
      farmerId,
      "DEMO-FARMER-001",
      "Demo Farmer",
      "0000000001",
      "demo.farmer@example.invalid",
      "XXXX-XXXX-0001",
      "Demo Village",
      "Demo District",
      "Demo State",
      "Demo Village, Demo District",
      "farmer",
      hashPassword(demoPasswords.farmer!),
      "/hero_farmer.jpg",
      "Demo Bank Account",
      "DEMO0000000",
      null,
      null,
      null,
      null,
    );

    insertProfile.run(
      "demo-worker-001",
      "DEMO-WORKER-001",
      "Demo Worker",
      "0000000002",
      "demo.worker@example.invalid",
      "XXXX-XXXX-0002",
      "Demo Village",
      "Demo District",
      "Demo State",
      "Demo Procurement Centre",
      "worker",
      hashPassword(demoPasswords.worker!),
      "/hero_farmer.jpg",
      null,
      null,
      "Mandi Operations Staff",
      null,
      "186c9f3d-34bd-4413-9d95-77687b3fb49b",
      "Demo Procurement Centre",
    );

    insertProfile.run(
      "demo-officer-001",
      "DEMO-OFFICER-001",
      "Demo Officer",
      "0000000003",
      "demo.officer@example.invalid",
      "XXXX-XXXX-0003",
      "Demo City",
      "Demo District",
      "Demo State",
      "Demo Command Centre",
      "officer",
      hashPassword(demoPasswords.officer!),
      "/hero_farmer.jpg",
      null,
      null,
      "Demo Procurement Officer",
      "Demo Zone",
      null,
      null,
    );

    // Seed initial crop portfolio for default farmer
    const insertCrop = db.prepare(`
      INSERT INTO farmer_crops (id, profile_id, crop_name, area_acres, expected_yield_quintals, msp_per_qtl)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertCrop.run("c1", farmerId, "Paddy (Basmati 1121)", 4.5, 90, 2320);
    insertCrop.run("c2", farmerId, "Wheat (Sharbati HD-2967)", 6.0, 135, 2425);
    insertCrop.run("c3", farmerId, "Mustard (Pusa Mustard 30)", 2.0, 30, 5650);
    insertCrop.run("c4", farmerId, "Soya (JS-335)", 3.5, 45, 4892);
  }

  // Seed genesis audit block if empty
  const auditCountRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM audit_logs")
    .get() as { cnt: number };

  if (auditCountRow.cnt === 0) {
    db.prepare(`
      INSERT INTO audit_logs (id, block_index, booking_id, farmer_id, farmer_name, event_name, data_summary, hash, previous_hash, is_tampered, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "audit-genesis-1",
      1,
      "SYSTEM-INIT",
      "SYSTEM",
      "National Agri Ledger Node",
      "GENESIS_BLOCK",
      "Agri-Procure SQLite Cryptographic Ledger Initialized",
      "0x1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b",
      "0x0000000000000000000000000000000000000000000000000000000000000000",
      0,
      "2026-08-26 09:00:00",
    );
  }

  // Seed initial bottlenecks if empty
  const bottleneckCountRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM bottlenecks")
    .get() as { cnt: number };

  if (bottleneckCountRow.cnt === 0) {
    db.prepare(`
      INSERT INTO bottlenecks (id, centre_id, centre_name, stage, expected_mins, current_mins, severity, recommendation, resolved)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "bn-1",
      "186c9f3d-34bd-4413-9d95-77687b3fb49b",
      "Karnal Central Grain Mandi",
      "Weighing Bridge #2",
      5,
      11,
      "HIGH",
      "Add One More Weighing Operator at Counter #2",
      0,
    );
  }

  // Seed initial fraud alert if empty
  const fraudCountRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM fraud_alerts")
    .get() as { cnt: number };

  if (fraudCountRow.cnt === 0) {
    db.prepare(`
      INSERT INTO fraud_alerts (id, booking_id, farmer_id, farmer_name, aadhaar, issue_type, description, severity, status, timestamp_label)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "fa-1",
      null,
      "FRM-2026-000998",
      "Harpreet Singh (Anomaly Flag)",
      "XXXX-XXXX-4412",
      "Duplicate Booking Detected",
      "Attempted 2 concurrent slot reservations for same crop at 2 different Mandis on same day.",
      "CRITICAL",
      "Needs Review",
      "10:48 AM",
    );
  }

  // Seed initial anonymous feedback if empty
  const feedbackCountRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM feedback")
    .get() as { cnt: number };

  if (feedbackCountRow.cnt === 0) {
    const insertFeedback = db.prepare(`
      INSERT INTO feedback (id, booking_id, centre_name, date, rating, category, feedback_text, stage, anonymous_ref)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertFeedback.run(
      "FB-2026-00418",
      "BK-2026-000142",
      "Karnal Central Grain Mandi",
      "03 Sep 2026",
      2,
      "WEIGHING DELAY",
      "Waiting at the weighing stage was longer than expected.",
      "WEIGHING",
      "FB-2026-00418",
    );
    insertFeedback.run(
      "FB-2026-00419",
      "BK-2026-000144",
      "Karnal Central Grain Mandi",
      "03 Sep 2026",
      5,
      "PROCUREMENT",
      "Process was clear and easy. Very helpful staff.",
      "PROCUREMENT",
      "FB-2026-00419",
    );
  }

  // Seed initial notification if empty
  const notifCountRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM notifications")
    .get() as { cnt: number };

  if (notifCountRow.cnt === 0) {
    db.prepare(`
      INSERT INTO notifications (id, profile_id, title, message, type, is_read)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      "n1",
      null,
      "SQLite Database Ready",
      "Local SQLite procurement engine initialized and ready for slot bookings.",
      "success",
      0,
    );
  }
}
