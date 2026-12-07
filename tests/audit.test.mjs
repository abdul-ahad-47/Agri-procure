import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const BASE_URL = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const DB_PATH = path.resolve(process.cwd(), process.env.DB_PATH || "./data/agriprocure.sqlite");

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function request(urlPath, { method = "GET", token = null, body = undefined, rawBody = undefined, headers = {} } = {}) {
  const reqHeaders = {
    ...(method !== "GET" ? { "X-Requested-With": "XMLHttpRequest" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers,
  };
  if (body !== undefined) {
    reqHeaders["Content-Type"] = "application/json";
  }

  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers: reqHeaders,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

describe("AgriProcure SQLite + Express Complete Production Readiness Audit", () => {
  const createdState = {
    testMobile: `99${String(Date.now()).slice(-8)}`,
    testPassword: crypto.randomBytes(24).toString("hex"),
    fixtureFarmerMobile: null,
    farmerProfileId: null,
    farmerId: null,
    fixtureProfiles: [],
    workerFarmerId: null,
    officerFarmerId: null,
    workerPassword: crypto.randomBytes(24).toString("hex"),
    officerPassword: crypto.randomBytes(24).toString("hex"),
    uploadedFaceUrl: null,
    bookingIds: [],
    feedbackIds: [],
    contactTicketIds: [],
    maxAuditBlockBeforeTest: 0,
  };

  let db;

  before(() => {
    db = new DatabaseSync(DB_PATH);
    const makeMobile = () => {
      let mobile;
      do {
        mobile = String(crypto.randomInt(1000000000, 9999999999));
      } while (db.prepare("SELECT 1 FROM profiles WHERE mobile = ?").get(mobile));
      return mobile;
    };
    const createFixtureProfile = (role, label, password) => {
      const idSuffix = crypto.randomUUID();
      const profile = {
        id: `audit-${role}-${idSuffix}`,
        farmerId: `AUDIT-${role.toUpperCase()}-${idSuffix}`,
        mobile: makeMobile(),
      };
      const salt = crypto.randomBytes(16).toString("hex");
      const passwordHash = `${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
      db.prepare(
        `INSERT INTO profiles (id, farmer_id, name, mobile, email, role, password_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        profile.id,
        profile.farmerId,
        `Audit ${label}`,
        profile.mobile,
        `audit.${role}.${idSuffix}@example.invalid`,
        role,
        passwordHash,
      );
      createdState.fixtureProfiles.push(profile);
      return profile;
    };

    const farmerFixture = createFixtureProfile("farmer", "Farmer Fixture", crypto.randomBytes(24).toString("hex"));
    createdState.fixtureFarmerMobile = farmerFixture.mobile;
    const workerFixture = createFixtureProfile("worker", "Worker Fixture", createdState.workerPassword);
    createdState.workerFarmerId = workerFixture.farmerId;
    const officerFixture = createFixtureProfile("officer", "Officer Fixture", createdState.officerPassword);
    createdState.officerFarmerId = officerFixture.farmerId;

    const maxRow = db.prepare("SELECT COALESCE(MAX(block_index), 0) AS m FROM audit_logs").get();
    createdState.maxAuditBlockBeforeTest = Number(maxRow?.m || 0);
  });

  after(() => {
    if (!db) return;
    try {
      // Delete synthetic bookings (cascades tokens, workflow, payments)
      for (const bkId of createdState.bookingIds) {
        db.prepare("DELETE FROM audit_logs WHERE booking_id = ?").run(bkId);
        db.prepare("DELETE FROM bookings WHERE booking_id = ?").run(bkId);
      }

      // Delete synthetic farmer profile (cascades farmer_crops, sessions, bookings, notifications)
      if (createdState.farmerProfileId) {
        db.prepare("DELETE FROM audit_logs WHERE farmer_id = ?").run(createdState.farmerId);
        db.prepare("DELETE FROM notifications WHERE profile_id = ?").run(createdState.farmerProfileId);
        db.prepare("DELETE FROM profiles WHERE id = ?").run(createdState.farmerProfileId);
      }

      for (const profile of createdState.fixtureProfiles) {
        db.prepare("DELETE FROM audit_logs WHERE farmer_id = ?").run(profile.farmerId);
        db.prepare("DELETE FROM profiles WHERE id = ?").run(profile.id);
      }

      // Remove synthetic audit logs generated beyond initial baseline
      db.prepare("DELETE FROM audit_logs WHERE block_index > ?").run(createdState.maxAuditBlockBeforeTest);
      db.prepare("UPDATE audit_logs SET is_tampered = 0 WHERE block_index <= ?").run(createdState.maxAuditBlockBeforeTest);

      // Remove synthetic feedback & contact inquiries
      for (const fbId of createdState.feedbackIds) {
        db.prepare("DELETE FROM feedback WHERE id = ?").run(fbId);
      }
      for (const tktId of createdState.contactTicketIds) {
        db.prepare("DELETE FROM contact_inquiries WHERE ticket_id = ?").run(tktId);
      }

      // Restore seeded bottleneck & fraud alert cleanly
      db.prepare("UPDATE bottlenecks SET resolved = 0, current_mins = 11 WHERE id = 'bn-1'").run();
      db.prepare("UPDATE fraud_alerts SET status = 'Needs Review' WHERE id = 'fa-1'").run();

      // Remove uploaded synthetic test image
      if (createdState.uploadedFaceUrl && createdState.uploadedFaceUrl.startsWith("/uploads/")) {
        const diskPath = path.resolve(process.cwd(), "data", createdState.uploadedFaceUrl.replace(/^\//, ""));
        if (fs.existsSync(diskPath)) {
          fs.unlinkSync(diskPath);
        }
      }
    } finally {
      db.close();
    }
  });

  it("1. SQLite Schema, Foreign Keys, Indexes, and Hashed Seed Credentials", () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r) => r.name);

    const expectedTables = [
      "audit_logs",
      "bookings",
      "bottlenecks",
      "contact_inquiries",
      "farmer_crops",
      "feedback",
      "fraud_alerts",
      "notifications",
      "payments",
      "procurement_centres",
      "profiles",
      "sessions",
      "tokens",
      "workflow",
    ];
    for (const tbl of expectedTables) {
      assert.ok(tables.includes(tbl), `Missing required SQLite table: ${tbl}`);
    }

    const fkCheck = db.prepare("PRAGMA foreign_key_check").all();
    assert.equal(fkCheck.length, 0, "Foreign key integrity violations found");

    const seededProfiles = db.prepare("SELECT farmer_id, role, password_hash FROM profiles").all();
    assert.ok(seededProfiles.length >= 3, "Expected at least 3 seeded profiles");
    for (const p of seededProfiles) {
      assert.ok(String(p.password_hash).includes(":"), `Profile ${p.farmer_id} password must be salted scrypt hash`);
      assert.ok(String(p.password_hash).length > 64, `Profile ${p.farmer_id} hash too short`);
    }
  });

  it("2. Health, Unauthenticated Isolation, 404 JSON, and Malformed JSON Handling", async () => {
    const health = await request("/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.database, "sqlite");
    assert.ok(health.json.centres >= 4);

    const bootstrapAnon = await request("/api/bootstrap");
    assert.equal(bootstrapAnon.status, 200);
    assert.equal(bootstrapAnon.json.user, null);
    assert.equal(bootstrapAnon.json.auditChain.length, 0);
    assert.equal(bootstrapAnon.json.fraudAlerts.length, 0);
    assert.equal(bootstrapAnon.json.bottlenecks.length, 0);
    assert.equal(bootstrapAnon.json.bookings.length, 0);

    const unauthCrop = await request("/api/crops", { method: "POST", body: { name: "Wheat", areaAcres: 2, expectedYieldQuintals: 20 } });
    assert.equal(unauthCrop.status, 401);

    const api404 = await request("/api/nonexistent-endpoint");
    assert.equal(api404.status, 404);
    assert.ok(api404.json?.error);

    const malformed = await request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      rawBody: "{bad-json",
    });
    assert.equal(malformed.status, 400);
    assert.ok(malformed.json?.error);
  });

  it("3. Registration, Local Image Upload, Login, Session Cookie/Bearer, SQLi Protection, and Logout", async () => {
    // Reject bad registration inputs
    const badReg = await request("/api/auth/register", {
      method: "POST",
      body: { name: "A", mobile: "123", password: "12" },
    });
    assert.equal(badReg.status, 400);

    // Register valid new farmer with local base64 image upload
    const reg = await request("/api/auth/register", {
      method: "POST",
      body: {
        name: "Audit Test Kisan",
        mobile: createdState.testMobile,
        email: "audit.kisan@example.com",
        aadhaar: "123456789012",
        village: "Nilokheri",
        district: "Karnal",
        state: "Haryana",
        password: createdState.testPassword,
        faceImage: TINY_PNG_DATA_URL,
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.success, true);
    assert.ok(reg.json.farmerId.startsWith("FRM-2026-"));
    assert.ok(reg.json.farmer.faceImage.startsWith("/uploads/"));

    createdState.farmerProfileId = reg.json.farmer.id;
    createdState.farmerId = reg.json.farmerId;
    createdState.uploadedFaceUrl = reg.json.farmer.faceImage;

    // Verify local image is served by Express
    const imgRes = await fetch(`${BASE_URL}${reg.json.farmer.faceImage}`);
    assert.equal(imgRes.status, 200);

    // Duplicate mobile rejected with 409
    const dupReg = await request("/api/auth/register", {
      method: "POST",
      body: { name: "Duplicate User", mobile: createdState.testMobile, password: createdState.testPassword },
    });
    assert.equal(dupReg.status, 409);

    // SQLi attempt & wrong password rejected cleanly
    const sqliLogin = await request("/api/auth/login", {
      method: "POST",
      body: { identifier: "' OR '1'='1", password: "' OR '1'='1", role: "farmer" },
    });
    assert.equal(sqliLogin.status, 401);

    const wrongPass = await request("/api/auth/login", {
      method: "POST",
      body: { identifier: createdState.testMobile, password: "wrong", role: "farmer" },
    });
    assert.equal(wrongPass.status, 401);

    // Valid farmer login
    const loginRes = await request("/api/auth/login", {
      method: "POST",
      body: { identifier: createdState.farmerId, password: createdState.testPassword, role: "farmer" },
    });
    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.json.token);
    assert.ok((loginRes.headers.get("set-cookie") || "").includes("ap_session="));

    const me = await request("/api/auth/me", { token: loginRes.json.token });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.farmerId, createdState.farmerId);

    // Logout revokes token
    const logout = await request("/api/auth/logout", { method: "POST", token: loginRes.json.token });
    assert.equal(logout.status, 200);

    const meAfterLogout = await request("/api/auth/me", { token: loginRes.json.token });
    assert.equal(meAfterLogout.json.user, null);
  });

  it("4. Profile Update, Crop Portfolio CRUD, Slot Booking, Multi-Stage Workflow, DBT Payment, Rejection, RBAC & Audit Chain", async () => {
    // Login Farmer
    const farmerLogin = await request("/api/auth/login", {
      method: "POST",
      body: { identifier: createdState.testMobile, password: createdState.testPassword, role: "farmer" },
    });
    assert.equal(farmerLogin.status, 200);
    const farmerToken = farmerLogin.json.token;

    // Profile PATCH validation + success
    const badProfile = await request("/api/profile", {
      method: "PATCH",
      token: farmerToken,
      body: { name: "Audit Test Kisan", mobile: createdState.fixtureFarmerMobile, address: "New Village" },
    });
    assert.equal(badProfile.status, 409);

    const goodProfile = await request("/api/profile", {
      method: "PATCH",
      token: farmerToken,
      body: {
        name: "Audit Test Kisan Updated",
        mobile: createdState.testMobile,
        address: "Sector 5, Karnal, Haryana",
        email: "updated@example.com",
      },
    });
    assert.equal(goodProfile.status, 200);
    assert.equal(goodProfile.json.farmer.name, "Audit Test Kisan Updated");

    // Crops CRUD
    const addCrop = await request("/api/crops", {
      method: "POST",
      token: farmerToken,
      body: { name: "Mustard (Pusa 30)", areaAcres: 3.5, expectedYieldQuintals: 45 },
    });
    assert.equal(addCrop.status, 201);
    const cropId = addCrop.json.crop.id;
    assert.equal(addCrop.json.crop.mspPerQtl, 5650);

    const badPatchCrop = await request(`/api/crops/${cropId}`, {
      method: "PATCH",
      token: farmerToken,
      body: { name: "Wheat (Sharbati)", areaAcres: -2, expectedYieldQuintals: 50 },
    });
    assert.equal(badPatchCrop.status, 400);

    const patchCrop = await request(`/api/crops/${cropId}`, {
      method: "PATCH",
      token: farmerToken,
      body: { name: "Wheat (Sharbati)", areaAcres: 5, expectedYieldQuintals: 100 },
    });
    assert.equal(patchCrop.status, 200);
    assert.equal(patchCrop.json.crop.mspPerQtl, 2425);

    const delCrop = await request(`/api/crops/${cropId}`, { method: "DELETE", token: farmerToken });
    assert.equal(delCrop.status, 200);
    const delCropAgain = await request(`/api/crops/${cropId}`, { method: "DELETE", token: farmerToken });
    assert.equal(delCropAgain.status, 404);

    // Booking validation
    const todayStr = new Date().toISOString().split("T")[0];
    const badBookingQty = await request("/api/bookings", {
      method: "POST",
      token: farmerToken,
      body: { centreId: "186c9f3d-34bd-4413-9d95-77687b3fb49b", date: todayStr, timeSlot: "08:00 AM - 09:00 AM", crop: "Paddy (Basmati 1121)", quantity: -10 },
    });
    assert.equal(badBookingQty.status, 400);

    const unknownCentre = await request("/api/bookings", {
      method: "POST",
      token: farmerToken,
      body: { centreId: "non-existent-centre", date: todayStr, timeSlot: "08:00 AM - 09:00 AM", crop: "Paddy (Basmati 1121)", quantity: 20 },
    });
    assert.equal(unknownCentre.status, 404);

    // Create Booking #1 (happy lifecycle)
    const bk1Res = await request("/api/bookings", {
      method: "POST",
      token: farmerToken,
      body: {
        centreId: "186c9f3d-34bd-4413-9d95-77687b3fb49b",
        date: todayStr,
        timeSlot: "02:00 PM - 03:00 PM",
        crop: "Paddy (Basmati 1121)",
        quantity: 25,
      },
    });
    assert.equal(bk1Res.status, 201);
    const bk1 = bk1Res.json.booking;
    createdState.bookingIds.push(bk1.booking_id);
    assert.equal(bk1.stage, "BOOKED");
    assert.equal(bk1.weighedQuantity, undefined);

    // Verify public slotCounts updated in SQLite
    const anonAfterBook = await request("/api/bootstrap");
    const slotRow = anonAfterBook.json.slotCounts.find(
      (s) => s.centre_id === "186c9f3d-34bd-4413-9d95-77687b3fb49b" && s.slot_date === todayStr && s.slot_time === "02:00 PM - 03:00 PM",
    );
    assert.ok(slotRow && slotRow.booked_count >= 1);

    // RBAC checks on Farmer
    const farmerTryQuality = await request(`/api/bookings/${bk1.booking_id}/stage`, {
      method: "POST",
      token: farmerToken,
      body: { nextStage: "QUALITY_CHECK" },
    });
    assert.equal(farmerTryQuality.status, 403);

    const farmerTryPay = await request(`/api/bookings/${bk1.booking_id}/payment`, {
      method: "POST",
      token: farmerToken,
    });
    assert.equal(farmerTryPay.status, 403);

    const farmerTrySearch = await request(`/api/farmers/search?q=Rameshwar`, { token: farmerToken });
    assert.equal(farmerTrySearch.status, 403);

    // Farmer confirms arrival
    const arrivedRes = await request(`/api/bookings/${bk1.booking_id}/stage`, {
      method: "POST",
      token: farmerToken,
      body: { nextStage: "ARRIVED", remarks: "Gate QR check-in" },
    });
    assert.equal(arrivedRes.status, 200);
    assert.equal(arrivedRes.json.booking.stage, "ARRIVED");
    assert.equal(arrivedRes.json.booking.weighedQuantity, undefined);

    // Login Worker
    const workerLogin = await request("/api/auth/login", {
      method: "POST",
      body: { identifier: createdState.workerFarmerId, password: createdState.workerPassword, role: "worker" },
    });
    assert.equal(workerLogin.status, 200);
    const workerToken = workerLogin.json.token;

    // Worker sees bottlenecks, NOT auditChain/fraudAlerts
    const workerBoot = await request("/api/bootstrap", { token: workerToken });
    assert.equal(workerBoot.json.auditChain.length, 0);
    assert.equal(workerBoot.json.fraudAlerts.length, 0);
    assert.ok(workerBoot.json.bottlenecks.length >= 1);

    // Worker cannot disburse payment or tamper audit
    const workerTryPay = await request(`/api/bookings/${bk1.booking_id}/payment`, {
      method: "POST",
      token: workerToken,
    });
    assert.equal(workerTryPay.status, 403);

    const workerTryTamper = await request("/api/audit/tamper", {
      method: "POST",
      token: workerToken,
    });
    assert.equal(workerTryTamper.status, 403);

    // Worker advances QUALITY_CHECK -> WEIGHING -> PROCUREMENT -> PAYMENT
    const qcRes = await request(`/api/bookings/${bk1.booking_id}/stage`, {
      method: "POST",
      token: workerToken,
      body: { nextStage: "QUALITY_CHECK", remarks: "Moisture 13.8%" },
    });
    assert.equal(qcRes.status, 200);
    assert.equal(qcRes.json.booking.weighedQuantity, undefined);

    const weighRes = await request(`/api/bookings/${bk1.booking_id}/stage`, {
      method: "POST",
      token: workerToken,
      body: { nextStage: "WEIGHING", extraData: { weighedQuantity: 25.4 } },
    });
    assert.equal(weighRes.status, 200);
    assert.equal(weighRes.json.booking.weighedQuantity, 25.4);

    const procRes = await request(`/api/bookings/${bk1.booking_id}/stage`, {
      method: "POST",
      token: workerToken,
      body: { nextStage: "PROCUREMENT" },
    });
    assert.equal(procRes.status, 200);

    const payStageRes = await request(`/api/bookings/${bk1.booking_id}/stage`, {
      method: "POST",
      token: workerToken,
      body: { nextStage: "PAYMENT" },
    });
    assert.equal(payStageRes.status, 200);

    // Worker searches farmer & tests SQLi payload in search
    const searchRes = await request(`/api/farmers/search?q=${createdState.farmerId}`, {
      token: workerToken,
    });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.json.farmer.name, "Audit Test Kisan Updated");

    const sqliSearch = await request(`/api/farmers/search?q=${encodeURIComponent("' OR 1=1--")}`, {
      token: workerToken,
    });
    assert.equal(sqliSearch.status, 200);
    assert.equal(sqliSearch.json.farmer, null);

    // Farmer submits anonymous feedback
    const fbRes = await request("/api/feedback", {
      method: "POST",
      token: farmerToken,
      body: {
        bookingId: bk1.booking_id,
        centreName: bk1.centreName,
        rating: 5,
        category: "GENERAL",
        feedbackText: "Fast automated audit check",
        stage: "PAYMENT",
      },
    });
    assert.equal(fbRes.status, 201);
    createdState.feedbackIds.push(fbRes.json.feedback.id);

    // Login Officer
    const officerLogin = await request("/api/auth/login", {
      method: "POST",
      body: { identifier: createdState.officerFarmerId, password: createdState.officerPassword, role: "officer" },
    });
    assert.equal(officerLogin.status, 200);
    const officerToken = officerLogin.json.token;

    // Officer approves final DBT payout -> COMPLETED
    const dbtRes = await request(`/api/bookings/${bk1.booking_id}/payment`, {
      method: "POST",
      token: officerToken,
    });
    assert.equal(dbtRes.status, 200);
    assert.equal(dbtRes.json.success, true);
    assert.ok(dbtRes.json.dbtTxnId.startsWith("DBT-SBI-2026-"));

    // Duplicate DBT payment blocked with 409
    const dupDbt = await request(`/api/bookings/${bk1.booking_id}/payment`, {
      method: "POST",
      token: officerToken,
    });
    assert.equal(dupDbt.status, 409);

    // Create Booking #2 & test full Rejection guardrails
    const bk2Res = await request("/api/bookings", {
      method: "POST",
      token: farmerToken,
      body: {
        centreId: "186c9f3d-34bd-4413-9d95-77687b3fb49b",
        date: todayStr,
        timeSlot: "03:00 PM - 04:00 PM",
        crop: "Wheat (Sharbati HD-2967)",
        quantity: 15,
      },
    });
    assert.equal(bk2Res.status, 201);
    const bk2 = bk2Res.json.booking;
    createdState.bookingIds.push(bk2.booking_id);

    const rejectRes = await request(`/api/bookings/${bk2.booking_id}/reject`, {
      method: "POST",
      token: workerToken,
      body: { reason: "High moisture (>19%)", remarks: "Dry grain & rebook" },
    });
    assert.equal(rejectRes.status, 200);

    const advanceRejected = await request(`/api/bookings/${bk2.booking_id}/stage`, {
      method: "POST",
      token: workerToken,
      body: { nextStage: "ARRIVED" },
    });
    assert.equal(advanceRejected.status, 409);

    const payRejected = await request(`/api/bookings/${bk2.booking_id}/payment`, {
      method: "POST",
      token: officerToken,
    });
    assert.equal(payRejected.status, 409);

    // Bottleneck & Fraud resolution + 404 checks
    const bn404 = await request("/api/bottlenecks/nonexistent/resolve", {
      method: "POST",
      token: officerToken,
    });
    assert.equal(bn404.status, 404);

    const bnOk = await request("/api/bottlenecks/bn-1/resolve", {
      method: "POST",
      token: officerToken,
    });
    assert.equal(bnOk.status, 200);

    const fa404 = await request("/api/fraud-alerts/nonexistent/resolve", {
      method: "POST",
      token: officerToken,
      body: { resolution: "dismiss" },
    });
    assert.equal(fa404.status, 404);

    const faOk = await request("/api/fraud-alerts/fa-1/resolve", {
      method: "POST",
      token: officerToken,
      body: { resolution: "dismiss" },
    });
    assert.equal(faOk.status, 200);

    const officerBoot = await request("/api/bootstrap", { token: officerToken });
    const resolvedFa = officerBoot.json.fraudAlerts.find((a) => a.id === "fa-1");
    assert.equal(resolvedFa.resolved, true);
    assert.equal(resolvedFa.resolution, "dismiss");

    // Audit Tamper Simulation & Consensus Repair
    const tamperRes = await request("/api/audit/tamper", {
      method: "POST",
      token: officerToken,
    });
    assert.equal(tamperRes.status, 200);
    assert.ok(tamperRes.json.auditChain.some((b) => b.isTampered === true));

    const repairRes = await request("/api/audit/repair", {
      method: "POST",
      token: officerToken,
    });
    assert.equal(repairRes.status, 200);
    assert.ok(repairRes.json.auditChain.every((b) => b.isTampered === false));
    for (let i = 1; i < repairRes.json.auditChain.length; i++) {
      assert.equal(repairRes.json.auditChain[i].prevHash, repairRes.json.auditChain[i - 1].currentHash);
    }

    // Contact inquiry form persistence
    const badContact = await request("/api/contact", {
      method: "POST",
      body: { name: "Test", contact: "", message: "" },
    });
    assert.equal(badContact.status, 400);

    const goodContact = await request("/api/contact", {
      method: "POST",
      body: { name: "Audit Contact", contact: "9876500000", message: "Audit ticket check" },
    });
    assert.equal(goodContact.status, 201);
    assert.ok(goodContact.json.ticketId.startsWith("TKT-"));
    createdState.contactTicketIds.push(goodContact.json.ticketId);

    const contactRow = db
      .prepare("SELECT * FROM contact_inquiries WHERE ticket_id = ?")
      .get(goodContact.json.ticketId);
    assert.ok(contactRow, "Contact inquiry must persist in SQLite");
  });
});
