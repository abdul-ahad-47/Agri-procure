import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { createServer as createViteServer } from "vite";
import {
  db,
  hashPassword,
  hashSessionToken,
  initializeDatabase,
  sanitizeProfile,
  saveImageUpload,
  sha256Hex,
  UPLOADS_DIR,
  verifyPassword,
} from "./server/db.ts";

initializeDatabase();

interface AuthUser {
  id: string;
  farmerId: string;
  farmer_id: string;
  name: string;
  mobile: string;
  email: string;
  aadhaar: string;
  village: string;
  district: string;
  state: string;
  address: string;
  role: string;
  faceImage: string;
  face_image_url: string;
  bankAccount: string;
  ifsc: string;
  designation?: string;
  zone?: string;
  mandiId?: string;
  mandiName?: string;
}

interface AuthedRequest extends Request {
  authUser?: AuthUser | null;
  authTokenHash?: string | null;
}

const sseClients = new Set<Response>();

function broadcastEvent(event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function extractSessionToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies.ap_session || null;
}

function attachAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  req.authUser = null;
  req.authTokenHash = null;
  const rawToken = extractSessionToken(req);
  if (!rawToken) return next();

  const tokenHash = hashSessionToken(rawToken);
  const row = db
    .prepare(
      `SELECT p.* FROM sessions s
       JOIN profiles p ON p.id = s.profile_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now')`,
    )
    .get(tokenHash) as Record<string, unknown> | undefined;

  if (row) {
    req.authUser = sanitizeProfile(row) as AuthUser;
    req.authTokenHash = tokenHash;
  }
  next();
}

function verifyMutationOrigin(req: Request): boolean {
  // Enforce custom header or same-host Origin when authenticating via cookie
  if (req.headers.authorization?.startsWith("Bearer ")) return true;
  if (req.headers["x-requested-with"] === "XMLHttpRequest") return true;
  const origin = req.headers.origin;
  const host = (req.headers["x-forwarded-host"] || req.headers.host || "") as string;
  if (!origin || !host) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: "Authentication required. Please sign in." });
    return;
  }
  if (req.method !== "GET" && !verifyMutationOrigin(req)) {
    res.status(403).json({ error: "Invalid request origin." });
    return;
  }
  next();
}

function requireRoles(...roles: string[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    if (!verifyMutationOrigin(req)) {
      res.status(403).json({ error: "Invalid request origin." });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({ error: "Insufficient permissions for this action." });
      return;
    }
    next();
  };
}

function setSessionCookie(res: Response, token: string): void {
  const maxAge = 7 * 24 * 60 * 60;
  res.setHeader(
    "Set-Cookie",
    `ap_session=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function clearSessionCookie(res: Response): void {
  res.setHeader(
    "Set-Cookie",
    "ap_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned",
  );
}

function appendAuditBlock(params: {
  bookingId?: string | null;
  farmerId?: string | null;
  farmerName?: string | null;
  eventName: string;
  dataSummary: string;
  rawPayload: string;
}) {
  const lastBlock = db
    .prepare("SELECT block_index, hash FROM audit_logs ORDER BY block_index DESC LIMIT 1")
    .get() as { block_index: number; hash: string } | undefined;

  const prevHash =
    lastBlock?.hash ||
    "0x0000000000000000000000000000000000000000000000000000000000000000";
  const blockIndex = (lastBlock?.block_index || 0) + 1;
  const newHash = sha256Hex(prevHash + params.rawPayload);
  const timestamp = new Date().toISOString().replace("T", " ").slice(0, 19);
  const id = `audit-${crypto.randomUUID()}`;

  db.prepare(
    `INSERT INTO audit_logs (id, block_index, booking_id, farmer_id, farmer_name, event_name, data_summary, hash, previous_hash, is_tampered, timestamp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
  ).run(
    id,
    blockIndex,
    params.bookingId || null,
    params.farmerId || "SYSTEM",
    params.farmerName || "System",
    params.eventName,
    params.dataSummary,
    newHash,
    prevHash,
    timestamp,
  );

  return {
    id,
    blockIndex,
    timestamp,
    stage: params.eventName,
    bookingId: params.bookingId || "BK-INIT",
    farmerId: params.farmerId || "SYSTEM",
    farmerName: params.farmerName || "System",
    dataSummary: params.dataSummary,
    prevHash,
    currentHash: newHash,
    isTampered: false,
  };
}

function formatBookingRow(row: Record<string, unknown>) {
  const mspPerQtl = Number(row.msp_per_qtl || 2320);
  const expectedQty = Number(row.expected_quantity || 25);
  const weighedQty =
    row.weighed_quantity !== null && row.weighed_quantity !== undefined
      ? Number(row.weighed_quantity)
      : undefined;
  const grossAmount = Number(
    row.payment_amount || Math.round((weighedQty || expectedQty) * mspPerQtl),
  );

  let stageHistory = null;
  if (typeof row.stage_history_json === "string" && row.stage_history_json) {
    try {
      stageHistory = JSON.parse(row.stage_history_json);
    } catch {
      stageHistory = null;
    }
  }

  let rejectionDetails = null;
  if (typeof row.rejection_details_json === "string" && row.rejection_details_json) {
    try {
      rejectionDetails = JSON.parse(row.rejection_details_json);
    } catch {
      rejectionDetails = null;
    }
  }

  const createdRaw = String(row.created_at || new Date().toISOString());
  const normalizedCreated = createdRaw.includes("T")
    ? createdRaw
    : createdRaw.replace(" ", "T") + "Z";
  const createdDisplay = new Date(normalizedCreated).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });

  return {
    id: row.booking_id as string,
    booking_id: row.booking_id as string,
    db_id: row.id as string,
    profileId: row.profile_id as string,
    farmerId: (row.farmer_id as string) || "FRM-2026-UNKNOWN",
    farmerName: (row.farmer_name as string) || "Farmer",
    farmerMobile: (row.farmer_mobile as string) || "",
    centreId: row.centre_id as string,
    centreCode: (row.centre_code as string) || "P",
    centreName: (row.centre_name as string) || "Karnal Central Grain Mandi",
    tokenDisplay: (row.token_number as string) || "PS-001",
    tokenSeq: Number(row.queue_position || 1),
    crop: (row.crop_name as string) || "Paddy (Basmati 1121)",
    quantity: expectedQty,
    weighedQuantity: weighedQty,
    date: row.slot_date as string,
    slot_date: row.slot_date as string,
    timeSlot: row.slot_time as string,
    slot_time: row.slot_time as string,
    stage: (row.status as string) || "BOOKED",
    status: (row.status as string) || "BOOKED",
    stageStatus: (row.stage_status as string) || "CONFIRMED",
    faceVerified: Boolean(row.face_verified),
    rejection_reason: (row.rejection_reason as string) || undefined,
    rejected_by: (row.rejected_by as string) || undefined,
    rejected_at: (row.rejected_at as string) || undefined,
    rejectionDetails,
    stageHistory: stageHistory || [
      { stage: "BOOKED", label: "Booked", time: createdDisplay },
    ],
    paymentDetails: {
      mspPerQtl,
      grossAmount,
      dbtTxnId: (row.dbt_txn_id as string) || "DBT-PENDING",
      disbursed: row.payment_status === "DISBURSED" || row.status === "COMPLETED",
      disbursedAt: (row.payment_date as string) || undefined,
    },
    qrData: (row.qr_data as string) || `AGRI-PROCURE-${row.booking_id}-${row.token_number}`,
    createdHash: (row.created_hash as string) || undefined,
    createdAt: createdDisplay,
  };
}

function getHydratedBookings(user: AuthUser | null) {
  const baseSql = `
    SELECT
      b.*,
      p.farmer_id,
      p.name AS farmer_name,
      p.mobile AS farmer_mobile,
      c.centre_code,
      c.centre_name,
      t.token_number,
      t.queue_position,
      pay.amount AS payment_amount,
      pay.msp_per_qtl,
      pay.dbt_txn_id,
      pay.payment_status,
      pay.payment_date
    FROM bookings b
    JOIN profiles p ON p.id = b.profile_id
    JOIN procurement_centres c ON c.id = b.centre_id
    LEFT JOIN tokens t ON t.booking_id = b.id
    LEFT JOIN payments pay ON pay.booking_id = b.id
  `;

  if (!user) return [];
  if (user.role === "worker" || user.role === "officer") {
    const rows = db
      .prepare(`${baseSql} ORDER BY b.created_at DESC`)
      .all() as Record<string, unknown>[];
    return rows.map(formatBookingRow);
  }
  const rows = db
    .prepare(`${baseSql} WHERE b.profile_id = ? ORDER BY b.created_at DESC`)
    .all(user.id) as Record<string, unknown>[];
  return rows.map(formatBookingRow);
}

function getAuditChainRows() {
  const rows = db
    .prepare("SELECT * FROM audit_logs ORDER BY block_index ASC")
    .all() as Record<string, unknown>[];
  return rows.map((a) => ({
    id: a.id as string,
    blockIndex: Number(a.block_index),
    timestamp: a.timestamp as string,
    stage: a.event_name as string,
    bookingId: (a.booking_id as string) || "BK-INIT",
    farmerId: (a.farmer_id as string) || "SYSTEM",
    farmerName: (a.farmer_name as string) || "System Audit Log",
    dataSummary: a.data_summary as string,
    prevHash: a.previous_hash as string,
    currentHash: a.hash as string,
    isTampered: Boolean(a.is_tampered),
  }));
}

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "8mb" }));
  app.use(attachAuth);
  app.use("/uploads", express.static(UPLOADS_DIR));

  // Health Check
  app.get("/api/health", (_req, res) => {
    const counts = db.prepare("SELECT COUNT(*) AS cnt FROM procurement_centres").get() as {
      cnt: number;
    };
    res.json({ ok: true, database: "sqlite", centres: counts.cnt });
  });

  // SSE Realtime Event Stream
  app.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    sseClients.add(res);

    const keepAlive = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25000);

    req.on("close", () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // Bootstrap State
  app.get("/api/bootstrap", (req: AuthedRequest, res) => {
    const centres = db
      .prepare("SELECT * FROM procurement_centres ORDER BY centre_code ASC")
      .all() as Record<string, unknown>[];

    const slotCounts = db
      .prepare(
        `SELECT centre_id, slot_date, slot_time, COUNT(*) AS booked_count
         FROM bookings
         WHERE status NOT IN ('CANCELLED', 'REJECTED', 'COMPLETED')
         GROUP BY centre_id, slot_date, slot_time`,
      )
      .all();

    const user = req.authUser || null;
    const bookings = getHydratedBookings(user);
    const auditChain =
      user && user.role === "officer" ? getAuditChainRows() : [];

    let crops: Record<string, unknown>[] = [];
    let farmersList: AuthUser[] = [];
    let notifications: Record<string, unknown>[] = [];
    let feedbackList: Record<string, unknown>[] = [];
    let bottlenecks: Record<string, unknown>[] = [];
    let fraudAlerts: Record<string, unknown>[] = [];

    if (user) {
      const cropProfileId =
        user.role === "farmer" ? user.id : "0a6cd0a0-3745-4252-a72f-094332f5e5a4";
      crops = db
        .prepare("SELECT * FROM farmer_crops WHERE profile_id = ? ORDER BY created_at ASC")
        .all(cropProfileId)
        .map((c: Record<string, unknown>) => ({
          id: c.id,
          name: c.crop_name,
          areaAcres: Number(c.area_acres),
          expectedYieldQuintals: Number(c.expected_yield_quintals),
          mspPerQtl: Number(c.msp_per_qtl),
        }));

      if (user.role === "worker" || user.role === "officer") {
        const profRows = db
          .prepare("SELECT * FROM profiles WHERE role = 'farmer' ORDER BY created_at DESC")
          .all() as Record<string, unknown>[];
        farmersList = profRows.map((p) => sanitizeProfile(p) as AuthUser);
      } else {
        farmersList = [user];
      }

      notifications = db
        .prepare(
          `SELECT * FROM notifications
           WHERE profile_id IS NULL OR profile_id = ?
           ORDER BY created_at DESC LIMIT 40`,
        )
        .all(user.id)
        .map((n: Record<string, unknown>) => {
          const nRaw = String(n.created_at || new Date().toISOString());
          const nIso = nRaw.includes("T") ? nRaw : nRaw.replace(" ", "T") + "Z";
          return {
            id: n.id,
            title: n.title,
            message: n.message,
            type: n.type,
            read: Boolean(n.is_read),
            timestamp: new Date(nIso).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            }),
          };
        });

      feedbackList = db
        .prepare("SELECT * FROM feedback ORDER BY created_at DESC")
        .all()
        .map((f: Record<string, unknown>) => ({
          id: f.id,
          bookingId: f.booking_id,
          centreName: f.centre_name,
          date: f.date,
          rating: Number(f.rating),
          category: f.category,
          feedbackText: f.feedback_text,
          stage: f.stage,
          anonymousRef: f.anonymous_ref,
        }));

      if (user.role === "worker" || user.role === "officer") {
        bottlenecks = db
          .prepare("SELECT * FROM bottlenecks ORDER BY created_at DESC")
          .all()
          .map((b: Record<string, unknown>) => ({
            id: b.id,
            centreId: b.centre_id,
            centreName: b.centre_name,
            stage: b.stage,
            expectedMins: Number(b.expected_mins),
            currentMins: Number(b.current_mins),
            severity: b.severity,
            recommendation: b.recommendation,
            resolved: Boolean(b.resolved),
          }));
      }

      if (user.role === "officer") {
        fraudAlerts = db
          .prepare("SELECT * FROM fraud_alerts ORDER BY created_at DESC")
          .all()
          .map((fa: Record<string, unknown>) => ({
            id: fa.id,
            bookingId: fa.booking_id,
            farmerId: fa.farmer_id,
            farmerName: fa.farmer_name,
            aadhaar: fa.aadhaar,
            issueType: fa.issue_type,
            description: fa.description,
            reason: fa.description || fa.issue_type,
            severity: fa.severity,
            status: fa.status,
            resolved: fa.status !== "Needs Review",
            resolution: fa.status !== "Needs Review" ? fa.status : null,
            timestamp: fa.timestamp_label,
            detectedAt: fa.timestamp_label,
          }));
      }
    }

    res.json({
      user,
      centres: centres.map((c) => ({
        ...c,
        name: c.centre_name,
        code: c.centre_code,
        activeCounters: Number(c.active_counters || 3),
        historicalAvgMins: Number(c.historical_avg_mins || 20),
        todayCapacity: Number(c.daily_capacity),
        todayBooked: 0,
      })),
      slotCounts,
      crops,
      farmersList,
      bookings,
      auditChain,
      notifications,
      feedbackList,
      bottlenecks,
      fraudAlerts,
    });
  });

  // Auth: Current Session
  app.get("/api/auth/me", (req: AuthedRequest, res) => {
    res.json({ user: req.authUser || null });
  });

  // Auth: Register Farmer
  app.post("/api/auth/register", (req, res) => {
    const {
      name,
      mobile,
      email,
      aadhaar,
      village,
      district,
      state,
      address,
      password,
      faceImage,
    } = req.body || {};

    const cleanName = String(name || "").trim();
    const cleanMobile = String(mobile || "").trim();
    const cleanPassword = String(password || "").trim();

    if (!cleanName || cleanMobile.length < 10) {
      res.status(400).json({
        success: false,
        error: "Please enter a valid full name and 10-digit mobile number.",
      });
      return;
    }

    if (cleanPassword.length < 4) {
      res.status(400).json({
        success: false,
        error: "Password/PIN must be at least 4 characters.",
      });
      return;
    }

    const existing = db
      .prepare("SELECT id FROM profiles WHERE mobile = ?")
      .get(cleanMobile);
    if (existing) {
      res.status(409).json({
        success: false,
        error: "An account with this mobile number already exists. Please sign in.",
      });
      return;
    }

    const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM profiles").get() as {
      cnt: number;
    };
    let seqNum = 1000 + countRow.cnt + Math.floor(Math.random() * 900);
    let newFarmerId = `FRM-2026-${String(seqNum).padStart(6, "0")}`;
    while (db.prepare("SELECT 1 FROM profiles WHERE farmer_id = ?").get(newFarmerId)) {
      seqNum += 1;
      newFarmerId = `FRM-2026-${String(seqNum).padStart(6, "0")}`;
    }
    const newId = crypto.randomUUID();
    const maskedAadhaar = `XXXX-XXXX-${String(aadhaar || "1234").slice(-4)}`;
    const resolvedAddress =
      String(address || "").trim() ||
      [village, district, state].filter(Boolean).join(", ");

    let savedFaceUrl = "/hero_farmer.jpg";
    try {
      savedFaceUrl = saveImageUpload(faceImage, "/hero_farmer.jpg");
    } catch (err: unknown) {
      res.status(400).json({
        success: false,
        error: err instanceof Error ? err.message : "Invalid face image upload.",
      });
      return;
    }

    const passwordHash = hashPassword(cleanPassword);

    db.prepare(
      `INSERT INTO profiles (
        id, farmer_id, name, mobile, email, aadhaar, village, district, state, address,
        role, password_hash, face_image_url, bank_account, ifsc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'farmer', ?, ?, ?, ?)`,
    ).run(
      newId,
      newFarmerId,
      cleanName,
      cleanMobile,
      String(email || "").trim(),
      maskedAadhaar,
      String(village || "").trim(),
      String(district || "").trim(),
      String(state || "").trim(),
      resolvedAddress,
      passwordHash,
      savedFaceUrl,
      "State Bank of India (Ending in 7712)",
      "SBIN0005432",
    );

    // Seed default crop options for the newly registered farmer
    const insertCrop = db.prepare(
      `INSERT INTO farmer_crops (id, profile_id, crop_name, area_acres, expected_yield_quintals, msp_per_qtl)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    insertCrop.run(`crop-${crypto.randomUUID().slice(0, 8)}`, newId, "Paddy (Basmati 1121)", 4.0, 80, 2320);
    insertCrop.run(`crop-${crypto.randomUUID().slice(0, 8)}`, newId, "Wheat (Sharbati HD-2967)", 5.0, 110, 2425);

    const auditBlock = appendAuditBlock({
      bookingId: "REG-INIT",
      farmerId: newFarmerId,
      farmerName: cleanName,
      eventName: "FARMER_REGISTRATION",
      dataSummary: `New Farmer Registered • Permanent ID ${newFarmerId} • Biometric Face Enrolled`,
      rawPayload: `${newFarmerId}|${cleanName}|${maskedAadhaar}|${Date.now()}`,
    });

    db.prepare(
      `INSERT INTO notifications (id, profile_id, title, message, type, is_read)
       VALUES (?, ?, ?, ?, 'success', 0)`,
    ).run(
      `n-${crypto.randomUUID()}`,
      newId,
      "Farmer Registration Successful!",
      `Your permanent identity ${newFarmerId} has been created.`,
    );

    const profileRow = db
      .prepare("SELECT * FROM profiles WHERE id = ?")
      .get(newId) as Record<string, unknown>;

    broadcastEvent("data-updated", { type: "farmer-registered", farmerId: newFarmerId });

    res.status(201).json({
      success: true,
      farmerId: newFarmerId,
      farmer: sanitizeProfile(profileRow),
      auditBlock,
    });
  });

  // Auth: Login
  app.post("/api/auth/login", (req, res) => {
    const { identifier, password, role } = req.body || {};
    const rawId = String(identifier || "").trim();
    const cleanId = rawId.toUpperCase();
    const cleanPass = String(password || "").trim();

    if (!rawId || !cleanPass) {
      res.status(400).json({
        success: false,
        error: "Please provide both identifier and password.",
      });
      return;
    }

    let targetRole = role;
    let lookupId = rawId;

    if (
      cleanId === "STAFF" ||
      cleanId === "STAFF1" ||
      rawId.toLowerCase() === "staff@agriprocure.in" ||
      cleanId.startsWith("WRK")
    ) {
      targetRole = "worker";
      lookupId = "DEMO-WORKER-001";
    } else if (
      cleanId === "OFFICER" ||
      cleanId === "OFFICER1" ||
      cleanId.startsWith("OFFICER")
    ) {
      targetRole = "officer";
      lookupId = "DEMO-OFFICER-001";
    }

    let profileRow: Record<string, unknown> | undefined;

    if (targetRole === "worker" || targetRole === "officer") {
      profileRow = db
        .prepare(
          `SELECT * FROM profiles
           WHERE role = ? AND (UPPER(farmer_id) = ? OR LOWER(email) = ? OR mobile = ?)
           LIMIT 1`,
        )
        .get(targetRole, lookupId.toUpperCase(), rawId.toLowerCase(), rawId) as
        | Record<string, unknown>
        | undefined;
    } else {
      profileRow = db
        .prepare(
          `SELECT * FROM profiles
           WHERE mobile = ? OR UPPER(farmer_id) = ? OR LOWER(email) = ?
           LIMIT 1`,
        )
        .get(rawId, cleanId, rawId.toLowerCase()) as
        | Record<string, unknown>
        | undefined;
    }

    if (!profileRow) {
      res.status(401).json({
        success: false,
        error: "Account not found. Please check your ID or mobile number, or register.",
      });
      return;
    }

    if (!verifyPassword(cleanPass, String(profileRow.password_hash || ""))) {
      res.status(401).json({
        success: false,
        error: "Incorrect password. Please try again.",
      });
      return;
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      .toISOString()
      .replace("T", " ")
      .slice(0, 19);

    db.prepare(
      "INSERT INTO sessions (token_hash, profile_id, expires_at) VALUES (?, ?, ?)",
    ).run(tokenHash, profileRow.id as string, expiresAt);

    setSessionCookie(res, rawToken);

    const sanitized = sanitizeProfile(profileRow);
    res.json({
      success: true,
      user: sanitized,
      token: rawToken,
    });
  });

  // Auth: Logout
  app.post("/api/auth/logout", (req: AuthedRequest, res) => {
    if (req.authTokenHash) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(req.authTokenHash);
    }
    clearSessionCookie(res);
    res.json({ success: true });
  });

  // Profile Update
  app.patch("/api/profile", requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const cleanName = String(req.body?.name || "").trim();
    const cleanMobile = String(req.body?.mobile || "").trim();
    const cleanAddress = String(req.body?.address || "").trim();
    const cleanEmail = String(req.body?.email || "").trim();

    if (!cleanName) {
      res.status(400).json({ success: false, error: "Full name cannot be empty." });
      return;
    }
    if (!/^\d{10}$/.test(cleanMobile)) {
      res.status(400).json({
        success: false,
        error: "Please enter a valid 10-digit mobile number.",
      });
      return;
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      res.status(400).json({
        success: false,
        error: "Please enter a valid email address.",
      });
      return;
    }

    const dupMobile = db
      .prepare("SELECT id FROM profiles WHERE mobile = ? AND id != ?")
      .get(cleanMobile, user.id);
    if (dupMobile) {
      res.status(409).json({
        success: false,
        error: "This mobile number is already associated with another Farmer account.",
      });
      return;
    }

    db.prepare(
      `UPDATE profiles
       SET name = ?, mobile = ?, address = ?, email = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(cleanName, cleanMobile, cleanAddress, cleanEmail, user.id);

    const updated = db
      .prepare("SELECT * FROM profiles WHERE id = ?")
      .get(user.id) as Record<string, unknown>;

    broadcastEvent("data-updated", { type: "profile-updated", profileId: user.id });
    res.json({ success: true, farmer: sanitizeProfile(updated) });
  });

  // Crops CRUD
  app.get("/api/crops", requireAuth, (req: AuthedRequest, res) => {
    const rows = db
      .prepare("SELECT * FROM farmer_crops WHERE profile_id = ? ORDER BY created_at ASC")
      .all(req.authUser!.id);
    res.json({
      crops: rows.map((c: Record<string, unknown>) => ({
        id: c.id,
        name: c.crop_name,
        areaAcres: Number(c.area_acres),
        expectedYieldQuintals: Number(c.expected_yield_quintals),
        mspPerQtl: Number(c.msp_per_qtl),
      })),
    });
  });

  app.post("/api/crops", requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const name = String(req.body?.name || "").trim();
    const areaAcres = Number(req.body?.areaAcres || 0);
    const expectedYieldQuintals = Number(req.body?.expectedYieldQuintals || 0);
    if (!name || areaAcres <= 0 || expectedYieldQuintals <= 0) {
      res.status(400).json({ error: "Valid crop name, acreage, and yield are required." });
      return;
    }

    const mspPerQtl = name.toLowerCase().includes("paddy")
      ? 2320
      : name.toLowerCase().includes("wheat")
        ? 2425
        : name.toLowerCase().includes("mustard")
          ? 5650
          : 4892;

    const id = `crop-${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(
      `INSERT INTO farmer_crops (id, profile_id, crop_name, area_acres, expected_yield_quintals, msp_per_qtl)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, user.id, name, areaAcres, expectedYieldQuintals, mspPerQtl);

    db.prepare(
      `INSERT INTO notifications (id, profile_id, title, message, type, is_read)
       VALUES (?, ?, ?, ?, 'success', 0)`,
    ).run(
      `n-${crypto.randomUUID()}`,
      user.id,
      "Crop Portfolio Updated",
      `Registered ${name} (${areaAcres} Acres) for procurement in Database.`,
    );

    res.status(201).json({
      crop: { id, name, areaAcres, expectedYieldQuintals, mspPerQtl },
    });
  });

  app.patch("/api/crops/:id", requireAuth, (req: AuthedRequest, res) => {
    const cropId = req.params.id;
    const name = String(req.body?.name || "").trim();
    const areaAcres = Number(req.body?.areaAcres || 0);
    const expectedYieldQuintals = Number(req.body?.expectedYieldQuintals || 0);

    if (
      !name ||
      !Number.isFinite(areaAcres) ||
      areaAcres <= 0 ||
      !Number.isFinite(expectedYieldQuintals) ||
      expectedYieldQuintals <= 0
    ) {
      res.status(400).json({ error: "Valid crop name, acreage, and yield are required." });
      return;
    }

    const existing = db
      .prepare("SELECT id FROM farmer_crops WHERE id = ? AND profile_id = ?")
      .get(cropId, req.authUser!.id);
    if (!existing) {
      res.status(404).json({ error: "Crop not found." });
      return;
    }

    const mspPerQtl = name.toLowerCase().includes("paddy")
      ? 2320
      : name.toLowerCase().includes("wheat")
        ? 2425
        : name.toLowerCase().includes("mustard")
          ? 5650
          : 4892;

    db.prepare(
      `UPDATE farmer_crops
       SET crop_name = ?, area_acres = ?, expected_yield_quintals = ?, msp_per_qtl = ?, updated_at = datetime('now')
       WHERE id = ? AND profile_id = ?`,
    ).run(name, areaAcres, expectedYieldQuintals, mspPerQtl, cropId, req.authUser!.id);

    res.json({
      crop: { id: cropId, name, areaAcres, expectedYieldQuintals, mspPerQtl },
    });
  });

  app.delete("/api/crops/:id", requireAuth, (req: AuthedRequest, res) => {
    const info = db
      .prepare("DELETE FROM farmer_crops WHERE id = ? AND profile_id = ?")
      .run(req.params.id, req.authUser!.id);
    if (info.changes === 0) {
      res.status(404).json({ error: "Crop not found." });
      return;
    }
    res.json({ success: true });
  });

  // Bookings: Create Slot Booking (with atomic SQLite transaction & monotonic token)
  app.post("/api/bookings", requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const { centreId, date, timeSlot, crop, quantity } = req.body || {};

    const cleanDate = String(date || "").trim();
    const cleanSlot = String(timeSlot || "").trim();
    const cleanCrop = String(crop || "").trim();
    const qtyNum = Number(quantity);

    if (!cleanDate || !cleanSlot || !cleanCrop) {
      res.status(400).json({ error: "Centre, date, time slot, and crop are required." });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      res.status(400).json({ error: "Date must be in YYYY-MM-DD format." });
      return;
    }
    if (!Number.isFinite(qtyNum) || qtyNum <= 0 || qtyNum > 5000) {
      res.status(400).json({ error: "Please enter a valid positive crop quantity (1–5000 Qtl)." });
      return;
    }

    const centre = (centreId
      ? db
          .prepare("SELECT * FROM procurement_centres WHERE id = ? OR centre_code = ? LIMIT 1")
          .get(String(centreId), String(centreId))
      : db.prepare("SELECT * FROM procurement_centres LIMIT 1").get()) as
      | Record<string, unknown>
      | undefined;

    if (!centre) {
      res.status(404).json({ error: "Procurement centre not found." });
      return;
    }

    const code = String(centre.centre_code || "P");
    const prefix = code === "P" ? "PS" : `${code}S`;
    const slotCapacity = 20;

    let createdBookingId = "";
    let dbBookingUuid = "";
    let tokenDisplay = "";
    let nextSeq = 1;
    let auditBlock: Record<string, unknown> | null = null;

    try {
      db.exec("BEGIN IMMEDIATE");

      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM bookings
           WHERE centre_id = ? AND slot_date = ? AND slot_time = ?
           AND status NOT IN ('CANCELLED', 'REJECTED', 'COMPLETED')`,
        )
        .get(centre.id as string, cleanDate, cleanSlot) as { cnt: number };

      if (countRow.cnt >= slotCapacity) {
        db.exec("ROLLBACK");
        res.status(409).json({ error: "Slot full. Please choose another slot." });
        return;
      }

      const maxSeqRow = db
        .prepare(
          "SELECT COALESCE(MAX(queue_position), 0) AS max_seq FROM tokens WHERE centre_code = ? AND date = ?",
        )
        .get(code, cleanDate) as { max_seq: number };
      nextSeq = Number(maxSeqRow.max_seq || 0) + 1;
      tokenDisplay = `${prefix}-${String(nextSeq).padStart(3, "0")}`;
      do {
        createdBookingId = `BK-2026-${String(Math.floor(100000 + Math.random() * 900000))}`;
      } while (db.prepare("SELECT 1 FROM bookings WHERE booking_id = ?").get(createdBookingId));
      dbBookingUuid = crypto.randomUUID();
      const qrData = `AGRI-PROCURE-${user.farmerId}-${tokenDisplay}-${cleanCrop.replace(/\s+/g, "")}`;

      const matchedCrop = db
        .prepare(
          "SELECT id, msp_per_qtl FROM farmer_crops WHERE profile_id = ? AND crop_name = ? LIMIT 1",
        )
        .get(user.id, cleanCrop) as { id: string; msp_per_qtl: number } | undefined;

      const mspRate =
        matchedCrop?.msp_per_qtl ||
        (cleanCrop.toLowerCase().includes("paddy")
          ? 2320
          : cleanCrop.toLowerCase().includes("wheat")
            ? 2425
            : cleanCrop.toLowerCase().includes("mustard")
              ? 5650
              : 4892);
      const grossAmount = Math.round(mspRate * qtyNum);

      const stageHistory = JSON.stringify([
        {
          stage: "BOOKED",
          label: "Booked",
          time: new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      ]);

      const lastBlock = db
        .prepare("SELECT hash FROM audit_logs ORDER BY block_index DESC LIMIT 1")
        .get() as { hash: string } | undefined;
      const createdHash = sha256Hex(
        (lastBlock?.hash || "") +
          `${createdBookingId}|${user.farmerId}|${centre.centre_name}|${cleanCrop}|${qtyNum}|${tokenDisplay}`,
      );

      db.prepare(
        `INSERT INTO bookings (
          id, booking_id, profile_id, crop_id, crop_name, centre_id, slot_date, slot_time,
          expected_quantity, estimated_processing_time, status, stage_status, stage_history_json, qr_data, created_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 30, 'BOOKED', 'CONFIRMED', ?, ?, ?)`,
      ).run(
        dbBookingUuid,
        createdBookingId,
        user.id,
        matchedCrop?.id || null,
        cleanCrop,
        centre.id as string,
        cleanDate,
        cleanSlot,
        qtyNum,
        stageHistory,
        qrData,
        createdHash,
      );

      db.prepare(
        `INSERT INTO tokens (id, booking_id, centre_code, token_number, queue_position, date)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(crypto.randomUUID(), dbBookingUuid, code, tokenDisplay, nextSeq, cleanDate);

      db.prepare(
        `INSERT INTO payments (id, booking_id, amount, msp_per_qtl, dbt_txn_id, payment_status)
         VALUES (?, ?, ?, ?, 'DBT-PENDING', 'PENDING')`,
      ).run(crypto.randomUUID(), dbBookingUuid, grossAmount, mspRate);

      auditBlock = appendAuditBlock({
        bookingId: createdBookingId,
        farmerId: user.farmerId,
        farmerName: user.name,
        eventName: "SLOT_BOOKED",
        dataSummary: `${cleanCrop} • ${qtyNum} Qtl • Token #${tokenDisplay} @ ${centre.centre_name}`,
        rawPayload: `${createdBookingId}|${user.farmerId}|${centre.centre_name}|${cleanCrop}|${qtyNum}|${tokenDisplay}`,
      });

      db.prepare(
        `INSERT INTO notifications (id, profile_id, title, message, type, is_read)
         VALUES (?, ?, ?, ?, 'success', 0)`,
      ).run(
        `n-${crypto.randomUUID()}`,
        user.id,
        "Slot Reserved!",
        `Token #${tokenDisplay} generated for ${cleanCrop} at ${centre.centre_name}.`,
      );

      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    const createdRow = db
      .prepare(
        `SELECT b.*, p.farmer_id, p.name AS farmer_name, p.mobile AS farmer_mobile,
                c.centre_code, c.centre_name, t.token_number, t.queue_position,
                pay.amount AS payment_amount, pay.msp_per_qtl, pay.dbt_txn_id, pay.payment_status, pay.payment_date
         FROM bookings b
         JOIN profiles p ON p.id = b.profile_id
         JOIN procurement_centres c ON c.id = b.centre_id
         LEFT JOIN tokens t ON t.booking_id = b.id
         LEFT JOIN payments pay ON pay.booking_id = b.id
         WHERE b.id = ?`,
      )
      .get(dbBookingUuid) as Record<string, unknown>;

    const formatted = formatBookingRow(createdRow);
    broadcastEvent("new-booking", { bookingId: formatted.booking_id, stage: formatted.stage });
    res.status(201).json({ booking: formatted, auditBlock });
  });

  // Bookings: Advance Stage
  const ALLOWED_NEXT_STAGES = new Set([
    "BOOKED",
    "ARRIVED",
    "QUALITY_CHECK",
    "WEIGHING",
    "PROCUREMENT",
    "PAYMENT",
    "COMPLETED",
  ]);

  app.post("/api/bookings/:id/stage", requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const bookingIdParam = req.params.id;
    const { nextStage, remarks, extraData } = req.body || {};
    const cleanNextStage = String(nextStage || "").trim();

    if (!cleanNextStage || !ALLOWED_NEXT_STAGES.has(cleanNextStage)) {
      res.status(400).json({ error: "Invalid or missing nextStage." });
      return;
    }

    const row = db
      .prepare(
        `SELECT b.*, p.farmer_id, p.name AS farmer_name, p.mobile AS farmer_mobile,
                c.centre_code, c.centre_name, t.token_number, t.queue_position,
                pay.amount AS payment_amount, pay.msp_per_qtl, pay.dbt_txn_id, pay.payment_status, pay.payment_date
         FROM bookings b
         JOIN profiles p ON p.id = b.profile_id
         JOIN procurement_centres c ON c.id = b.centre_id
         LEFT JOIN tokens t ON t.booking_id = b.id
         LEFT JOIN payments pay ON pay.booking_id = b.id
         WHERE b.booking_id = ? OR b.id = ?`,
      )
      .get(bookingIdParam, bookingIdParam) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: "Booking not found." });
      return;
    }

    if (row.status === "REJECTED" || row.status === "CANCELLED") {
      res.status(409).json({
        error: `Cannot advance a booking that is already ${row.status}.`,
      });
      return;
    }

    if (user.role === "farmer") {
      if (row.profile_id !== user.id || cleanNextStage !== "ARRIVED") {
        res.status(403).json({
          error: "Farmers can only confirm gate arrival for their own bookings.",
        });
        return;
      }
    }

    let weighedQuantity: number | null =
      row.weighed_quantity !== null && row.weighed_quantity !== undefined
        ? Number(row.weighed_quantity)
        : null;

    if (extraData?.weighedQuantity !== undefined && extraData?.weighedQuantity !== null) {
      const parsedW = Number(extraData.weighedQuantity);
      if (!Number.isFinite(parsedW) || parsedW <= 0 || parsedW > 5000) {
        res.status(400).json({ error: "Invalid weighed quantity." });
        return;
      }
      weighedQuantity = parsedW;
    } else if (cleanNextStage === "WEIGHING" && weighedQuantity === null) {
      weighedQuantity = Number(row.expected_quantity || 25) + 0.18;
    }

    const mspRate = Number(row.msp_per_qtl || 2320);
    const effectiveQty = weighedQuantity ?? Number(row.expected_quantity || 25);
    const grossAmount = Number(
      extraData?.grossAmount || Math.round(effectiveQty * mspRate),
    );

    let history: Array<{ stage: string; label: string; time: string }> = [];
    try {
      history = JSON.parse(String(row.stage_history_json || "[]"));
    } catch {
      history = [];
    }
    const timeStr = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    history.push({ stage: cleanNextStage, label: cleanNextStage, time: timeStr });

    const faceVerified = cleanNextStage === "ARRIVED" ? 1 : Number(row.face_verified || 0);
    const nextStageStatus = cleanNextStage === "COMPLETED" ? "COMPLETED" : "IN_PROGRESS";

    db.prepare(
      `UPDATE bookings
       SET status = ?, stage_status = ?, weighed_quantity = ?, face_verified = ?, stage_history_json = ?
       WHERE id = ?`,
    ).run(
      cleanNextStage,
      nextStageStatus,
      weighedQuantity,
      faceVerified,
      JSON.stringify(history),
      row.id as string,
    );

    if (cleanNextStage === "COMPLETED" && extraData?.receiptFileName) {
      db.prepare("UPDATE payments SET amount = ?, receipt_url = ? WHERE booking_id = ?").run(
        grossAmount,
        String(extraData.receiptFileName),
        row.id as string,
      );
    } else {
      db.prepare("UPDATE payments SET amount = ? WHERE booking_id = ?").run(
        grossAmount,
        row.id as string,
      );
    }

    db.prepare(
      `INSERT INTO workflow (id, booking_id, stage, status, worker_id, remarks)
       VALUES (?, ?, ?, 'APPROVED', ?, ?)`,
    ).run(
      crypto.randomUUID(),
      row.id as string,
      cleanNextStage,
      user.role === "farmer" ? null : user.id,
      String(remarks || `Advanced to ${cleanNextStage}`),
    );

    const auditBlock = appendAuditBlock({
      bookingId: row.booking_id as string,
      farmerId: row.farmer_id as string,
      farmerName: row.farmer_name as string,
      eventName: cleanNextStage,
      dataSummary: `Stage transitioned to ${cleanNextStage} for Token #${row.token_number} ${remarks ? `(${remarks})` : ""}`,
      rawPayload: `${row.booking_id}|${cleanNextStage}|${row.farmer_name}|${Date.now()}`,
    });

    const updatedRow = db
      .prepare(
        `SELECT b.*, p.farmer_id, p.name AS farmer_name, p.mobile AS farmer_mobile,
                c.centre_code, c.centre_name, t.token_number, t.queue_position,
                pay.amount AS payment_amount, pay.msp_per_qtl, pay.dbt_txn_id, pay.payment_status, pay.payment_date
         FROM bookings b
         JOIN profiles p ON p.id = b.profile_id
         JOIN procurement_centres c ON c.id = b.centre_id
         LEFT JOIN tokens t ON t.booking_id = b.id
         LEFT JOIN payments pay ON pay.booking_id = b.id
         WHERE b.id = ?`,
      )
      .get(row.id as string) as Record<string, unknown>;

    const formatted = formatBookingRow(updatedRow);
    broadcastEvent("stage-updated", { bookingId: formatted.booking_id, stage: formatted.stage });
    res.json({ booking: formatted, auditBlock });
  });

  // Bookings: Reject Stage (with optional proof image saved locally)
  app.post(
    "/api/bookings/:id/reject-stage",
    requireRoles("worker", "officer"),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const bookingIdParam = req.params.id;
      const { stageKey, reason, remarks, proofImage } = req.body || {};

      const row = db
        .prepare(
          `SELECT b.*, p.farmer_id, p.name AS farmer_name, t.token_number
           FROM bookings b
           JOIN profiles p ON p.id = b.profile_id
           LEFT JOIN tokens t ON t.booking_id = b.id
           WHERE b.booking_id = ? OR b.id = ?`,
        )
        .get(bookingIdParam, bookingIdParam) as Record<string, unknown> | undefined;

      if (!row) {
        res.status(404).json({ error: "Booking not found." });
        return;
      }

      let storedProofUrl = "Proof attached (Moisture meter log)";
      try {
        storedProofUrl = saveImageUpload(proofImage, storedProofUrl);
      } catch (err: unknown) {
        res.status(400).json({
          error: err instanceof Error ? err.message : "Invalid proof image.",
        });
        return;
      }

      const rejectionDetails = {
        rejectedAtStage: stageKey,
        reason: String(reason || "Quality check failed"),
        remarks: String(remarks || ""),
        proofImage: storedProofUrl,
        rejectedBy: user.name,
        rejectedAt: new Date().toLocaleTimeString(),
      };

      db.prepare(
        "UPDATE bookings SET stage_status = 'REJECTED', rejection_details_json = ? WHERE id = ?",
      ).run(JSON.stringify(rejectionDetails), row.id as string);

      db.prepare(
        `INSERT INTO workflow (id, booking_id, stage, status, worker_id, remarks, proof_url)
         VALUES (?, ?, ?, 'REJECTED', ?, ?, ?)`,
      ).run(
        crypto.randomUUID(),
        row.id as string,
        String(stageKey),
        user.id,
        `${reason}: ${remarks || ""}`,
        storedProofUrl,
      );

      const auditBlock = appendAuditBlock({
        bookingId: row.booking_id as string,
        farmerId: row.farmer_id as string,
        farmerName: row.farmer_name as string,
        eventName: `${stageKey}_REJECTED`,
        dataSummary: `Stage ${stageKey} REJECTED: ${reason} (Proof saved locally)`,
        rawPayload: `${row.booking_id}|REJECTED|${stageKey}|${reason}|${Date.now()}`,
      });

      db.prepare(
        `INSERT INTO notifications (id, profile_id, title, message, type, is_read)
         VALUES (?, ?, ?, ?, 'warning', 0)`,
      ).run(
        `n-${crypto.randomUUID()}`,
        row.profile_id as string,
        `Stage ${stageKey} Rejected`,
        `Token #${row.token_number} was rejected during ${stageKey}: ${reason}`,
      );

      broadcastEvent("data-updated", { type: "stage-rejected", bookingId: row.booking_id });
      res.json({ success: true, rejectionDetails, auditBlock });
    },
  );

  // Bookings: Full Rejection
  app.post(
    "/api/bookings/:id/reject",
    requireRoles("worker", "officer"),
    (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const bookingIdParam = req.params.id;
      const reason = String(req.body?.reason || "").trim();
      const remarks = String(req.body?.remarks || "").trim();

      if (!reason) {
        res.status(400).json({ error: "Please provide a reason for rejection." });
        return;
      }

      const row = db
        .prepare(
          `SELECT b.*, p.farmer_id, p.name AS farmer_name, t.token_number
           FROM bookings b
           JOIN profiles p ON p.id = b.profile_id
           LEFT JOIN tokens t ON t.booking_id = b.id
           WHERE b.booking_id = ? OR b.id = ?`,
        )
        .get(bookingIdParam, bookingIdParam) as Record<string, unknown> | undefined;

      if (!row) {
        res.status(404).json({ error: "Booking not found." });
        return;
      }
      if (row.status === "REJECTED") {
        res.json({ success: true, alreadyRejected: true });
        return;
      }

      const timeStr = new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
      const timestampStr = `${new Date().toLocaleDateString()} ${timeStr}`;
      const rejectionDetails = {
        reason,
        remarks: remarks || reason,
        rejectedBy: user.name,
        rejectedAt: timestampStr,
      };

      db.prepare(
        `UPDATE bookings
         SET status = 'REJECTED', stage_status = 'REJECTED',
             rejection_reason = ?, rejected_by = ?, rejected_at = ?, rejection_details_json = ?
         WHERE id = ?`,
      ).run(
        reason,
        user.name,
        timestampStr,
        JSON.stringify(rejectionDetails),
        row.id as string,
      );

      const auditBlock = appendAuditBlock({
        bookingId: row.booking_id as string,
        farmerId: row.farmer_id as string,
        farmerName: row.farmer_name as string,
        eventName: "BOOKING_REJECTED",
        dataSummary: `Booking #${row.token_number} REJECTED by Staff. Reason: ${reason}`,
        rawPayload: `${row.booking_id}|REJECTED|reason:${reason}|by:${user.name}|${Date.now()}`,
      });

      db.prepare(
        `INSERT INTO notifications (id, profile_id, title, message, type, is_read)
         VALUES (?, ?, ?, ?, 'warning', 0)`,
      ).run(
        `n-${crypto.randomUUID()}`,
        row.profile_id as string,
        "Booking Rejected",
        `Token #${row.token_number} (${row.farmer_name}) rejected. Reason: ${reason}`,
      );

      broadcastEvent("booking-rejected", { bookingId: row.booking_id, reason });
      res.json({ success: true, rejectionDetails, auditBlock });
    },
  );

  // Bookings: Officer Final Payment Disbursement
  app.post(
    "/api/bookings/:id/payment",
    requireRoles("officer"),
    (req: AuthedRequest, res) => {
      const bookingIdParam = req.params.id;
      const row = db
        .prepare(
          `SELECT b.*, p.farmer_id, p.name AS farmer_name,
                  pay.amount AS payment_amount, pay.msp_per_qtl
           FROM bookings b
           JOIN profiles p ON p.id = b.profile_id
           LEFT JOIN payments pay ON pay.booking_id = b.id
           WHERE b.booking_id = ? OR b.id = ?`,
        )
        .get(bookingIdParam, bookingIdParam) as Record<string, unknown> | undefined;

      if (!row) {
        res.status(404).json({ error: "Booking not found." });
        return;
      }

      if (row.status === "REJECTED" || row.status === "CANCELLED") {
        res.status(409).json({
          error: `Cannot disburse payment for a ${row.status} booking.`,
        });
        return;
      }
      if (row.status === "COMPLETED") {
        res.status(409).json({ error: "Payment already disbursed for this booking." });
        return;
      }

      const dbtTxnId = `DBT-SBI-2026-${Math.floor(100000 + Math.random() * 900000)}`;
      const disbursedAt = `${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString()}`;
      const amount = Number(
        row.payment_amount ||
          Math.round(
            Number(row.weighed_quantity || row.expected_quantity || 25) *
              Number(row.msp_per_qtl || 2320),
          ),
      );

      let history: Array<{ stage: string; label: string; time: string }> = [];
      try {
        history = JSON.parse(String(row.stage_history_json || "[]"));
      } catch {
        history = [];
      }
      history.push({
        stage: "COMPLETED",
        label: "COMPLETED",
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      });

      db.prepare(
        "UPDATE bookings SET status = 'COMPLETED', stage_status = 'COMPLETED', stage_history_json = ? WHERE id = ?",
      ).run(JSON.stringify(history), row.id as string);

      const existingPay = db
        .prepare("SELECT id FROM payments WHERE booking_id = ?")
        .get(row.id as string);

      if (existingPay) {
        db.prepare(
          `UPDATE payments
           SET amount = ?, dbt_txn_id = ?, payment_status = 'DISBURSED', payment_date = ?
           WHERE booking_id = ?`,
        ).run(amount, dbtTxnId, disbursedAt, row.id as string);
      } else {
        db.prepare(
          `INSERT INTO payments (id, booking_id, amount, msp_per_qtl, dbt_txn_id, payment_status, payment_date)
           VALUES (?, ?, ?, 2320, ?, 'DISBURSED', ?)`,
        ).run(crypto.randomUUID(), row.id as string, amount, dbtTxnId, disbursedAt);
      }

      const auditBlock = appendAuditBlock({
        bookingId: row.booking_id as string,
        farmerId: row.farmer_id as string,
        farmerName: row.farmer_name as string,
        eventName: "PAYMENT_COMPLETED",
        dataSummary: `MSP DBT Payout Disbursed: ₹${amount.toLocaleString()} • Txn #${dbtTxnId}`,
        rawPayload: `${row.booking_id}|COMPLETED|${dbtTxnId}|${amount}`,
      });

      db.prepare(
        `INSERT INTO notifications (id, profile_id, title, message, type, is_read)
         VALUES (?, ?, ?, ?, 'success', 0)`,
      ).run(
        `n-${crypto.randomUUID()}`,
        row.profile_id as string,
        "DBT Payment Disbursed!",
        `₹${amount.toLocaleString()} transferred to ${row.farmer_name}'s account (${dbtTxnId}).`,
      );

      broadcastEvent("data-updated", { type: "payment-disbursed", bookingId: row.booking_id });
      res.json({ success: true, dbtTxnId, disbursedAt, amount, auditBlock });
    },
  );

  // Farmer Search (Worker / Officer)
  app.get(
    "/api/farmers/search",
    requireRoles("worker", "officer"),
    (req, res) => {
      const q = String(req.query.q || "").trim();
      if (!q) {
        res.json({ farmer: null });
        return;
      }

      const row = db
        .prepare(
          `SELECT * FROM profiles
           WHERE role = 'farmer'
             AND (UPPER(farmer_id) = ? OR mobile = ? OR LOWER(name) LIKE ?)
           LIMIT 1`,
        )
        .get(q.toUpperCase(), q, `%${q.toLowerCase()}%`) as
        | Record<string, unknown>
        | undefined;

      if (!row) {
        res.json({ farmer: null });
        return;
      }

      const crops = db
        .prepare("SELECT * FROM farmer_crops WHERE profile_id = ?")
        .all(row.id as string)
        .map((c: Record<string, unknown>) => ({
          id: c.id,
          name: c.crop_name,
          areaAcres: Number(c.area_acres),
          expectedYieldQuintals: Number(c.expected_yield_quintals),
          mspPerQtl: Number(c.msp_per_qtl),
        }));

      res.json({
        farmer: {
          ...sanitizeProfile(row),
          crops,
        },
      });
    },
  );

  // Anonymous Feedback
  app.post("/api/feedback", requireAuth, (req: AuthedRequest, res) => {
    const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM feedback").get() as {
      cnt: number;
    };
    let seq = 420 + countRow.cnt;
    let anonId = `FB-2026-${String(seq).padStart(5, "0")}`;
    while (db.prepare("SELECT 1 FROM feedback WHERE id = ?").get(anonId)) {
      seq += 1;
      anonId = `FB-2026-${String(seq).padStart(5, "0")}`;
    }

    const dateStr = new Date().toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });

    const newFb = {
      id: anonId,
      bookingId: String(req.body?.bookingId || "BK-2026-000147"),
      centreName: String(req.body?.centreName || "Karnal Central Grain Mandi"),
      date: dateStr,
      rating: Math.min(5, Math.max(1, Number(req.body?.rating) || 4)),
      category: String(req.body?.category || "GENERAL"),
      feedbackText: String(req.body?.feedbackText || ""),
      stage: String(req.body?.stage || "PROCUREMENT"),
      anonymousRef: anonId,
    };

    db.prepare(
      `INSERT INTO feedback (id, booking_id, centre_name, date, rating, category, feedback_text, stage, anonymous_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      newFb.id,
      newFb.bookingId,
      newFb.centreName,
      newFb.date,
      newFb.rating,
      newFb.category,
      newFb.feedbackText,
      newFb.stage,
      newFb.anonymousRef,
    );

    broadcastEvent("new-feedback", { id: newFb.id, category: newFb.category, rating: newFb.rating });
    res.status(201).json({ feedback: newFb });
  });

  // Notifications: Mark All Read
  app.post("/api/notifications/read-all", requireAuth, (req: AuthedRequest, res) => {
    db.prepare(
      "UPDATE notifications SET is_read = 1 WHERE profile_id IS NULL OR profile_id = ?",
    ).run(req.authUser!.id);
    res.json({ success: true });
  });

  // Bottlenecks & Fraud Alerts
  app.post(
    "/api/bottlenecks/:id/resolve",
    requireRoles("worker", "officer"),
    (req, res) => {
      const info = db
        .prepare(
          "UPDATE bottlenecks SET resolved = 1, current_mins = expected_mins WHERE id = ?",
        )
        .run(req.params.id);
      if (info.changes === 0) {
        res.status(404).json({ error: "Bottleneck record not found." });
        return;
      }
      broadcastEvent("data-updated", { type: "bottleneck-resolved", id: req.params.id });
      res.json({ success: true });
    },
  );

  app.post(
    "/api/fraud-alerts/:id/resolve",
    requireRoles("officer"),
    (req, res) => {
      const resolution = String(req.body?.resolution || "Reviewed");
      const info = db
        .prepare("UPDATE fraud_alerts SET status = ? WHERE id = ?")
        .run(resolution, req.params.id);
      if (info.changes === 0) {
        res.status(404).json({ error: "Fraud alert record not found." });
        return;
      }
      broadcastEvent("data-updated", { type: "fraud-resolved", id: req.params.id });
      res.json({ success: true });
    },
  );

  // Audit Chain Tamper Simulation & Consensus Repair
  app.post("/api/audit/tamper", requireRoles("officer"), (_req, res) => {
    const secondBlock = db
      .prepare("SELECT id FROM audit_logs ORDER BY block_index ASC LIMIT 1 OFFSET 1")
      .get() as { id: string } | undefined;

    if (secondBlock) {
      db.prepare(
        `UPDATE audit_logs
         SET hash = '0xDEADBEEF000000000000000000000000000000000000000000000000DEADBEEF',
             is_tampered = 1
         WHERE id = ?`,
      ).run(secondBlock.id);
    }

    res.json({ auditChain: getAuditChainRows() });
  });

  app.post("/api/audit/repair", requireRoles("officer"), (_req, res) => {
    const blocks = db
      .prepare("SELECT * FROM audit_logs ORDER BY block_index ASC")
      .all() as Record<string, unknown>[];

    let prevHash = "0x0000000000000000000000000000000000000000000000000000000000000000";
    const updateStmt = db.prepare(
      "UPDATE audit_logs SET previous_hash = ?, hash = ?, is_tampered = 0 WHERE id = ?",
    );

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (i === 0) {
        prevHash = String(b.hash);
        db.prepare("UPDATE audit_logs SET is_tampered = 0 WHERE id = ?").run(
          b.id as string,
        );
      } else {
        const validHash = sha256Hex(
          prevHash + String(b.booking_id || "") + String(b.event_name) + String(b.data_summary),
        );
        updateStmt.run(prevHash, validHash, b.id as string);
        prevHash = validHash;
      }
    }

    res.json({ auditChain: getAuditChainRows() });
  });

  // Public Contact Inquiry
  app.post("/api/contact", (req, res) => {
    const name = String(req.body?.name || "").trim();
    const contact = String(req.body?.contact || "").trim();
    const message = String(req.body?.message || "").trim();
    if (!name || !contact || !message) {
      res.status(400).json({ error: "Name, contact, and message are required." });
      return;
    }
    const ticketId = `TKT-${Math.floor(1000 + Math.random() * 9000)}`;
    db.prepare(
      "INSERT INTO contact_inquiries (id, name, contact, message, ticket_id) VALUES (?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), name, contact, message, ticketId);
    res.status(201).json({ success: true, ticketId });
  });

  // API 404 & Error Handlers
  app.use("/api/*", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof (err as { status?: unknown })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    const message =
      err instanceof Error ? err.message : "Internal server error.";
    res.status(status).json({ error: status === 500 ? "Internal server error." : message });
  });

  // Frontend Serving (Vite middleware in dev, static dist/ in prod)
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      const indexFile = path.join(distDir, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build output not found. Run npm run build first.");
      }
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, "0.0.0.0", () => {
    console.log(`Agri-Procure server running on http://0.0.0.0:${port} (SQLite persistence enabled)`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
