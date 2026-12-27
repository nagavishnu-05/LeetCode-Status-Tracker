import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { monthlyDB } from "../config/db.js";

import {
  getISTDateParts,
  getPreviousMonthInfo,
  getWeekNumberForDay,
  getReportMonthForWeek,
  detectMissedSchedules,
} from "../utils/dateUtils.js";

import {
  getRomanYear,
  calculateMonthlyDelta,
  generateMonthlyExcel,
} from "../services/excelService.js";

import {
  parseRecipients,
  diagnoseEmailError,
  isTransientEmailError,
  verifyEmailTransport,
  sendMonthlyReportEmail,
  resolveEmailProvider,
  buildBrevoPayload,
} from "../services/emailService.js";

import {
  extractUsername,
  classifyMonthlyStatus,
  buildWeeklyUpsertOperation,
  fetchLeetCodeStats,
  cleanupMonthlyDatabase,
  evaluateWeek5Completeness,
} from "../services/reportService.js";

import { acquireJobLock, releaseJobLock, isJobLocked } from "../services/lockService.js";
import { verifyAdminSecret } from "../middleware/adminAuth.js";

describe("IST Date & Boundary Handling", () => {
  it("converts UTC evening to next IST day across month-end", () => {
    // 2026-12-31T20:00:00Z is 2027-01-01 01:30 IST
    const utcDate = new Date("2026-12-31T20:00:00.000Z");
    const ist = getISTDateParts(utcDate);
    assert.equal(ist.year, 2027);
    assert.equal(ist.monthIndex, 0);
    assert.equal(ist.day, 1);
    assert.equal(ist.monthLabel, "January 2027");
  });

  it("handles year-end rollover for Week 5 on Jan 2", () => {
    const jan2IST = new Date("2027-01-02T12:30:00.000Z"); // 18:00 IST on Jan 2, 2027
    assert.equal(getReportMonthForWeek(jan2IST, 5), "December 2026");
    assert.equal(getReportMonthForWeek(jan2IST, 1), "January 2027");
  });

  it("handles getPreviousMonthInfo for January", () => {
    const prev = getPreviousMonthInfo(0, 2027);
    assert.equal(prev.monthIndex, 11);
    assert.equal(prev.year, 2026);
    assert.equal(prev.monthLabel, "December 2026");
  });

  it("maps scheduled days to expected week numbers", () => {
    assert.equal(getWeekNumberForDay(4), 1);
    assert.equal(getWeekNumberForDay(11), 2);
    assert.equal(getWeekNumberForDay(18), 3);
    assert.equal(getWeekNumberForDay(25), 4);
    assert.equal(getWeekNumberForDay(2), 5);
    assert.equal(getWeekNumberForDay(15), null);
  });

  it("detects missed schedules accurately after 19:00 IST", () => {
    const dec12 = new Date("2026-12-12T10:00:00.000Z"); // Dec 12 15:30 IST
    const completed = [
      { jobType: "stats", targetMonth: "November 2026", weekNumber: 5, status: "completed" },
      { jobType: "stats", targetMonth: "December 2026", weekNumber: 1, status: "completed" },
    ];
    const missed = detectMissedSchedules(dec12, completed);
    assert.deepEqual(
      missed.map((m) => `${m.jobType}:${m.targetMonth}:${m.weekNumber ?? "email"}`),
      ["email:November 2026:email", "stats:December 2026:2"]
    );
  });
});

describe("Report Generation & Idempotency", () => {
  it("extracts LeetCode username from URLs and plain strings", () => {
    assert.equal(extractUsername("https://leetcode.com/u/alice_dev/"), "alice_dev");
    assert.equal(extractUsername("https://leetcode.com/bob123?tab=overview"), "bob123");
    assert.equal(extractUsername("charlie"), "charlie");
    assert.equal(extractUsername(""), "");
  });

  it("classifies monthly performance status using academic thresholds", () => {
    assert.equal(classifyMonthlyStatus(17), "Consistent");
    assert.equal(classifyMonthlyStatus(25), "Consistent");
    assert.equal(classifyMonthlyStatus(11), "Average");
    assert.equal(classifyMonthlyStatus(16), "Average");
    assert.equal(classifyMonthlyStatus(10), "Low");
    assert.equal(classifyMonthlyStatus(0), "Low");
  });

  it("uses idempotent updateOne upsert for Week 1 (no insertOne duplicates)", () => {
    const result = buildWeeklyUpsertOperation({
      student: { rollNo: "23CSE001", registerNo: "913123104001", name: "Test Student", className: "A" },
      batchYear: 2023,
      month: "December 2026",
      weekNumber: 1,
      statsResult: { ok: true, stats: { easy: 10, medium: 5, hard: 1, total: 16 } },
      existingReport: null,
      baselineTotal: 10,
    });

    assert.equal(result.skipped, false);
    assert.ok(result.operation.updateOne);
    assert.equal(result.operation.updateOne.upsert, true);
    assert.deepEqual(result.operation.updateOne.filter, { rollNo: "23CSE001", month: "December 2026" });
    assert.equal(result.operation.updateOne.update.$setOnInsert.month, "December 2026");
    assert.equal(result.operation.updateOne.update.$setOnInsert.startTotal, 10);
  });

  it("sets month explicitly on non-Week-1 upsert for new student", () => {
    const result = buildWeeklyUpsertOperation({
      student: { rollNo: "23CSE099", registerNo: "913123104099", name: "New Student", className: "A" },
      batchYear: 2023,
      month: "December 2026",
      weekNumber: 3,
      statsResult: { ok: true, stats: { easy: 5, medium: 5, hard: 0, total: 10 } },
      existingReport: null,
    });

    assert.equal(result.skipped, false);
    assert.equal(result.operation.updateOne.update.$setOnInsert.month, "December 2026");
  });

  it("preserves existing valid weekly stats when LeetCode API fails", () => {
    const result = buildWeeklyUpsertOperation({
      student: { rollNo: "23CSE001", registerNo: "913123104001", name: "Test Student", className: "A" },
      batchYear: 2023,
      month: "December 2026",
      weekNumber: 5,
      statsResult: { ok: false, error: "HTTP 503" },
      existingReport: {
        startTotal: 100,
        weeklyPerformance: [
          { weekNumber: 5, solved: { easy: 50, medium: 60, hard: 12, total: 122 }, statsUnavailable: false },
        ],
      },
    });

    assert.equal(result.skipped, true);
    assert.equal(result.reason, "preserved_existing_valid_stats");
  });

  it("marks statsUnavailable=true when no valid snapshot exists and API fails", () => {
    const result = buildWeeklyUpsertOperation({
      student: { rollNo: "23CSE002", registerNo: "913123104002", name: "Missing Stats", className: "A" },
      batchYear: 2023,
      month: "December 2026",
      weekNumber: 2,
      statsResult: { ok: false, error: "timeout" },
      existingReport: { startTotal: 50, weeklyPerformance: [] },
    });

    assert.equal(result.skipped, false);
    assert.equal(result.operation.updateOne.update.$push.weeklyPerformance.statsUnavailable, true);
  });

  it("retries LeetCode fetch on HTTP 429 and returns ok on subsequent success", async () => {
    let calls = 0;
    const mockFetch = async () => {
      calls++;
      if (calls === 1) return { ok: false, status: 429 };
      return {
        ok: true,
        json: async () => ({ status: "success", easySolved: 4, mediumSolved: 3, hardSolved: 1, totalSolved: 8 }),
      };
    };

    const res = await fetchLeetCodeStats("https://leetcode.com/test_user", {
      fetchImpl: mockFetch,
      maxRetries: 2,
      baseDelayMs: 1,
    });
    assert.equal(calls, 2);
    assert.equal(res.ok, true);
    assert.equal(res.stats.total, 8);
  });

  it("refuses destructive cleanup without explicit confirmation", async () => {
    const result = await cleanupMonthlyDatabase({ confirmDestructive: false });
    assert.equal(result.status, "skipped");
    assert.equal(result.reason, "confirmation_required");
  });
});

describe("Excel Generation", () => {
  it("computes monthly delta using highest valid week regardless of array order", () => {
    const student = {
      startTotal: 100,
      weeklyPerformance: [
        { weekNumber: 4, solved: { total: 120 }, statsUnavailable: false },
        { weekNumber: 1, solved: { total: 105 }, statsUnavailable: false },
        { weekNumber: 5, solved: { total: 0 }, statsUnavailable: true },
      ],
    };
    assert.equal(calculateMonthlyDelta(student), 20);
  });

  it("generates a readable Excel buffer with N/A for unavailable weeks", async () => {
    const buffer = await generateMonthlyExcel(
      [
        {
          rollNo: "23CSE001",
          name: "Alice",
          startTotal: 10,
          overallStatus: "Consistent",
          weeklyPerformance: [
            { weekNumber: 1, solved: { total: 15 }, statsUnavailable: false },
            { weekNumber: 2, solved: { total: 0 }, statsUnavailable: true },
            { weekNumber: 5, solved: { total: 30 }, statsUnavailable: false },
          ],
        },
      ],
      "A",
      2023,
      "December 2026"
    );

    assert.ok(buffer && buffer.byteLength > 0);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.getWorksheet("Monthly Report");
    assert.ok(sheet);
    const dataRow = sheet.getRow(3);
    assert.equal(dataRow.getCell(1).value, "23CSE001");
    assert.equal(dataRow.getCell(3).value, 15); // Week 1
    assert.equal(dataRow.getCell(4).value, "N/A"); // Week 2 unavailable
    assert.equal(dataRow.getCell(8).value, 20); // Total delta (30 - 10)
    assert.equal(dataRow.getCell(9).value, "Consistent");
  });

  it("computes Roman year in IST", () => {
    assert.equal(getRomanYear(2025, new Date("2026-01-15T10:00:00.000Z")), "I");
    assert.equal(getRomanYear(2025, new Date("2026-06-15T10:00:00.000Z")), "II");
  });
});

describe("Email Service Reliability", () => {
  it("parses comma-separated recipients", () => {
    assert.deepEqual(parseRecipients(" a@vcet.ac.in , b@vcet.ac.in ,, "), [
      "a@vcet.ac.in",
      "b@vcet.ac.in",
    ]);
  });

  it("diagnoses EAUTH and ETIMEDOUT properly", () => {
    assert.match(diagnoseEmailError({ code: "EAUTH", message: "535 BadCredentials" }, "smtp"), /App Password/i);
    assert.match(diagnoseEmailError({ code: "ETIMEDOUT", message: "timeout" }, "smtp"), /Render free tier/i);
    assert.equal(isTransientEmailError({ code: "EAUTH" }, "smtp"), false);
    assert.equal(isTransientEmailError({ code: "ETIMEDOUT" }, "smtp"), true);
  });

  it("rejects empty attachment buffer before sending", async () => {
    await assert.rejects(
      () =>
        sendMonthlyReportEmail(Buffer.alloc(0), "A", 2023, "December 2026", {
          provider: "smtp",
          recipient: "test@example.com",
        }),
      /buffer is empty/i
    );
  });

  it("retries transient failures and succeeds on next attempt", async () => {
    let attempts = 0;
    const mockTransporter = {
      sendMail: async () => {
        attempts++;
        if (attempts === 1) {
          const err = new Error("Connection timed out");
          err.code = "ETIMEDOUT";
          throw err;
        }
        return { response: "250 OK", messageId: "mock-id-1" };
      },
    };

    const res = await sendMonthlyReportEmail(Buffer.from("xlsx-bytes"), "A", 2023, "December 2026", {
      provider: "smtp",
      transporter: mockTransporter,
      recipient: "test@example.com",
      from: "bot@example.com",
      maxAttempts: 3,
      retryDelayMs: 1,
    });

    assert.equal(attempts, 2);
    assert.equal(res.success, true);
    assert.equal(res.messageId, "mock-id-1");
  });

  it("does NOT retry non-transient EAUTH errors", async () => {
    let attempts = 0;
    const mockTransporter = {
      sendMail: async () => {
        attempts++;
        const err = new Error("Invalid login: 535 BadCredentials");
        err.code = "EAUTH";
        throw err;
      },
    };

    await assert.rejects(
      () =>
        sendMonthlyReportEmail(Buffer.from("xlsx-bytes"), "A", 2023, "December 2026", {
          provider: "smtp",
          transporter: mockTransporter,
          recipient: "test@example.com",
          from: "bot@example.com",
          maxAttempts: 3,
          retryDelayMs: 1,
        }),
      /App Password/i
    );
    assert.equal(attempts, 1);
  });

  it("verifies transport cleanly with mocked transporter", async () => {
    const prevUser = process.env.EMAIL_USER;
    const prevPass = process.env.EMAIL_PASS;
    try {
      process.env.EMAIL_USER = "mock@example.com";
      process.env.EMAIL_PASS = "mock-pass";

      const okResult = await verifyEmailTransport({
        provider: "smtp",
        transporter: { verify: async () => true },
        recipient: "test@example.com",
      });
      assert.equal(okResult.ok, true);

      const badResult = await verifyEmailTransport({
        provider: "smtp",
        transporter: {
          verify: async () => {
            const e = new Error("535 Username and Password not accepted");
            e.code = "EAUTH";
            throw e;
          },
        },
        recipient: "test@example.com",
      });
      assert.equal(badResult.ok, false);
      assert.equal(badResult.code, "EAUTH");
      assert.match(badResult.hint, /App Password/i);
    } finally {
      if (prevUser === undefined) delete process.env.EMAIL_USER;
      else process.env.EMAIL_USER = prevUser;
      if (prevPass === undefined) delete process.env.EMAIL_PASS;
      else process.env.EMAIL_PASS = prevPass;
    }
  });
});

describe("Brevo HTTPS Email API", () => {
  it("resolves email provider selection cleanly", () => {
    assert.equal(resolveEmailProvider("brevo"), "brevo");
    assert.equal(resolveEmailProvider("smtp"), "smtp");
    assert.equal(resolveEmailProvider("gmail"), "smtp");
    assert.throws(() => resolveEmailProvider("unknown_provider"), /Unsupported EMAIL_PROVIDER/i);
  });

  it("builds valid Brevo payload with base64 Excel attachment", () => {
    const raw = Buffer.from("mock-xlsx-binary-content");
    const payload = buildBrevoPayload({
      fromEmail: "sender@vcet.ac.in",
      fromName: "LeetCode Tracker",
      recipients: ["a@vcet.ac.in", "b@vcet.ac.in"],
      subject: "Monthly Report",
      text: "Line 1\nLine 2",
      fileName: "2023_CSE_A_LeetCode_Status_December_2026.xlsx",
      excelBuffer: raw,
    });

    assert.equal(payload.sender.email, "sender@vcet.ac.in");
    assert.equal(payload.sender.name, "LeetCode Tracker");
    assert.deepEqual(payload.to, [{ email: "a@vcet.ac.in" }, { email: "b@vcet.ac.in" }]);
    assert.equal(payload.attachment.length, 1);
    assert.equal(payload.attachment[0].name, "2023_CSE_A_LeetCode_Status_December_2026.xlsx");
    assert.equal(payload.attachment[0].content, raw.toString("base64"));
    assert.equal(payload.textContent, "Line 1\nLine 2");
  });

  it("sends via Brevo API and distinguishes acceptance from confirmed delivery", async () => {
    let capturedUrl = "";
    let capturedHeaders = {};
    let capturedBody = null;
    const mockFetch = async (url, init) => {
      capturedUrl = url;
      capturedHeaders = init.headers;
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 201,
        json: async () => ({ messageId: "<brevo-msg-123@brevo.com>" }),
      };
    };

    const res = await sendMonthlyReportEmail(Buffer.from("xlsx"), "A", 2023, "December 2026", {
      provider: "brevo",
      apiKey: "test-brevo-key",
      from: "sender@vcet.ac.in",
      fromName: "VCET Bot",
      recipient: "coord@vcet.ac.in",
      fetchImpl: mockFetch,
    });

    assert.equal(capturedUrl, "https://api.brevo.com/v3/smtp/email");
    assert.equal(capturedHeaders["api-key"], "test-brevo-key");
    assert.equal(capturedBody.attachment[0].content, Buffer.from("xlsx").toString("base64"));
    assert.equal(res.provider, "brevo");
    assert.equal(res.status, "accepted");
    assert.equal(res.deliveryConfirmed, false);
    assert.equal(res.messageId, "<brevo-msg-123@brevo.com>");
  });

  it("does NOT retry Brevo 401 auth failure", async () => {
    let calls = 0;
    const mockFetch = async () => {
      calls++;
      return {
        ok: false,
        status: 401,
        json: async () => ({ message: "Key not found" }),
      };
    };

    await assert.rejects(
      () =>
        sendMonthlyReportEmail(Buffer.from("xlsx"), "A", 2023, "December 2026", {
          provider: "brevo",
          apiKey: "bad-key",
          from: "sender@vcet.ac.in",
          recipient: "coord@vcet.ac.in",
          fetchImpl: mockFetch,
          maxAttempts: 3,
          retryDelayMs: 1,
        }),
      /BREVO_API_KEY/i
    );
    assert.equal(calls, 1);
  });

  it("retries transient Brevo 503 failure and succeeds", async () => {
    let calls = 0;
    const mockFetch = async () => {
      calls++;
      if (calls === 1) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ message: "Service unavailable" }),
        };
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ messageId: "<retry-ok@brevo.com>" }),
      };
    };

    const res = await sendMonthlyReportEmail(Buffer.from("xlsx"), "A", 2023, "December 2026", {
      provider: "brevo",
      apiKey: "good-key",
      from: "sender@vcet.ac.in",
      recipient: "coord@vcet.ac.in",
      fetchImpl: mockFetch,
      maxAttempts: 3,
      retryDelayMs: 1,
    });

    assert.equal(calls, 2);
    assert.equal(res.success, true);
    assert.equal(res.messageId, "<retry-ok@brevo.com>");
  });
});

describe("Admin Auth, Atomic Job Locks & Week 5 Safeguard", () => {
  function createMockRes() {
    const res = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    return res;
  }

  it("fails closed in production when ADMIN_TRIGGER_SECRET is missing", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.ADMIN_TRIGGER_SECRET;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.ADMIN_TRIGGER_SECRET;
      const res = createMockRes();
      let nextCalled = false;
      verifyAdminSecret({ headers: {} }, res, () => { nextCalled = true; });
      assert.equal(nextCalled, false);
      assert.equal(res.statusCode, 503);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevSecret === undefined) delete process.env.ADMIN_TRIGGER_SECRET;
      else process.env.ADMIN_TRIGGER_SECRET = prevSecret;
    }
  });

  it("rejects wrong secret and accepts matching header or bearer token", () => {
    const prevSecret = process.env.ADMIN_TRIGGER_SECRET;
    try {
      process.env.ADMIN_TRIGGER_SECRET = "super-secret-value";

      const resBad = createMockRes();
      let nextBad = false;
      verifyAdminSecret({ headers: { "x-admin-secret": "wrong" } }, resBad, () => { nextBad = true; });
      assert.equal(nextBad, false);
      assert.equal(resBad.statusCode, 401);

      const resHeader = createMockRes();
      let nextHeader = false;
      verifyAdminSecret({ headers: { "x-admin-secret": "super-secret-value" } }, resHeader, () => { nextHeader = true; });
      assert.equal(nextHeader, true);

      const resBearer = createMockRes();
      let nextBearer = false;
      verifyAdminSecret({ headers: { authorization: "Bearer super-secret-value" } }, resBearer, () => { nextBearer = true; });
      assert.equal(nextBearer, true);
    } finally {
      if (prevSecret === undefined) delete process.env.ADMIN_TRIGGER_SECRET;
      else process.env.ADMIN_TRIGGER_SECRET = prevSecret;
    }
  });

  it("acquires atomic lock, rejects concurrent holder, recovers expired lock, and safely releases", async () => {
    const store = new Map();
    const mockLockModel = {
      async findOneAndUpdate(filter, update) {
        const existing = store.get(filter.lockKey);
        if (existing && existing.expiresAt > filter.expiresAt.$lte) {
          const dupErr = new Error("Duplicate key");
          dupErr.code = 11000;
          throw dupErr;
        }
        const doc = { ...update.$set };
        store.set(filter.lockKey, doc);
        return doc;
      },
      async deleteOne(filter) {
        const existing = store.get(filter.lockKey);
        if (existing && existing.ownerId === filter.ownerId) {
          store.delete(filter.lockKey);
          return { deletedCount: 1 };
        }
        return { deletedCount: 0 };
      },
      findOne(filter) {
        return {
          async lean() {
            const existing = store.get(filter.lockKey);
            if (existing && existing.expiresAt > filter.expiresAt.$gt) return existing;
            return null;
          },
        };
      },
    };

    const t0 = new Date("2026-12-26T10:00:00.000Z");
    const first = await acquireJobLock("stats:December 2026:5", {
      ownerId: "owner-1",
      now: t0,
      ttlMs: 60_000,
      JobLockModel: mockLockModel,
    });
    assert.equal(first.acquired, true);

    // Concurrent attempt before expiration must fail
    const second = await acquireJobLock("stats:December 2026:5", {
      ownerId: "owner-2",
      now: new Date(t0.getTime() + 10_000),
      ttlMs: 60_000,
      JobLockModel: mockLockModel,
    });
    assert.equal(second.acquired, false);
    assert.equal(second.reason, "already_locked");
    assert.equal(
      await isJobLocked("stats:December 2026:5", {
        now: new Date(t0.getTime() + 10_000),
        JobLockModel: mockLockModel,
      }),
      true
    );

    // Expired lock takeover succeeds
    const third = await acquireJobLock("stats:December 2026:5", {
      ownerId: "owner-3",
      now: new Date(t0.getTime() + 120_000),
      ttlMs: 60_000,
      JobLockModel: mockLockModel,
    });
    assert.equal(third.acquired, true);

    // Old owner CANNOT release new owner's lock
    assert.equal(await releaseJobLock("stats:December 2026:5", "owner-1", { JobLockModel: mockLockModel }), false);
    assert.equal(await releaseJobLock("stats:December 2026:5", "owner-3", { JobLockModel: mockLockModel }), true);
  });

  it("blocks email delivery when Week 5 report is incomplete or running", () => {
    assert.deepEqual(
      evaluateWeek5Completeness({ isWeek5Locked: true, week5DocCount: 50 }),
      { ready: false, reason: "week5_in_progress" }
    );
    assert.deepEqual(
      evaluateWeek5Completeness({ latestWeek5Run: { status: "running" }, week5DocCount: 50 }),
      { ready: false, reason: "week5_running" }
    );
    assert.deepEqual(
      evaluateWeek5Completeness({ latestWeek5Run: { status: "failed" }, week5DocCount: 50 }),
      { ready: false, reason: "week5_failed" }
    );
    assert.deepEqual(
      evaluateWeek5Completeness({ latestWeek5Run: { status: "completed" }, week5DocCount: 0 }),
      { ready: false, reason: "week5_missing" }
    );
    assert.deepEqual(
      evaluateWeek5Completeness({ latestWeek5Run: { status: "completed" }, week5DocCount: 120 }),
      { ready: true, reason: "ok" }
    );
  });
});

after(async () => {
  if (monthlyDB && monthlyDB.readyState !== 0) {
    await monthlyDB.close();
  }
});
