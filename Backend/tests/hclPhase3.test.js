import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { monthlyDB } from "../config/db.js";

import {
  buildCohortSummary,
  buildLeaderboard,
  buildCohortAnalytics,
  filterSnapshotsByDateRange,
} from "../services/groupTrackingService.js";
import { generateGroupExcelReport } from "../services/groupExcelService.js";
import {
  resolveGroupRecipients,
  buildGroupEmailPayload,
  sendGroupReportEmail,
} from "../services/groupEmailService.js";
import { verifyAdminSecret, verifyGroupReadToken } from "../middleware/adminAuth.js";

describe("Phase 3 — HCL Analytics, Excel Reports & Email", () => {
  const sampleMembers = [
    { _id: "m-1", displayName: "Alice", leetcodeUsername: "alice", leetcodeLink: "https://leetcode.com/u/alice/", source: "existing", membershipStatus: "active" },
    { _id: "m-2", displayName: "Bob", leetcodeUsername: "bob", leetcodeLink: "https://leetcode.com/u/bob/", source: "external", membershipStatus: "active" },
    { _id: "m-3", displayName: "Charlie", leetcodeUsername: "charlie", leetcodeLink: "https://leetcode.com/u/charlie/", source: "external", membershipStatus: "active" },
    { _id: "m-4", displayName: "Diana", leetcodeUsername: "diana", leetcodeLink: "https://leetcode.com/u/diana/", source: "existing", membershipStatus: "active" },
  ];

  const sampleBaselines = [
    { memberId: "m-1", easy: 100, medium: 40, hard: 10, total: 150, availabilityStatus: "available", capturedAt: new Date("2026-12-01T12:00:00Z") },
    { memberId: "m-2", easy: 80, medium: 30, hard: 5, total: 115, availabilityStatus: "available", capturedAt: new Date("2026-12-01T12:00:00Z") },
    { memberId: "m-3", easy: 60, medium: 20, hard: 0, total: 80, availabilityStatus: "available", capturedAt: new Date("2026-12-01T12:00:00Z") },
  ];

  const sampleSnapshots = [
    { memberId: "m-1", easy: 110, medium: 50, hard: 12, total: 172, deltaFromBaseline: { easy: 10, medium: 10, hard: 2, total: 22 }, hasNegativeDelta: false, availabilityStatus: "available", capturedAt: new Date("2026-12-10T12:00:00Z") },
    { memberId: "m-2", easy: 92, medium: 40, hard: 5, total: 137, deltaFromBaseline: { easy: 12, medium: 10, hard: 0, total: 22 }, hasNegativeDelta: false, availabilityStatus: "available", capturedAt: new Date("2026-12-10T12:00:00Z") },
    { memberId: "m-3", easy: 58, medium: 20, hard: 0, total: 78, deltaFromBaseline: { easy: -2, medium: 0, hard: 0, total: -2 }, hasNegativeDelta: true, availabilityStatus: "available", capturedAt: new Date("2026-12-10T12:00:00Z") },
    { memberId: "m-4", easy: null, medium: null, hard: null, total: null, deltaFromBaseline: { easy: null, medium: null, hard: null, total: null }, hasNegativeDelta: false, availabilityStatus: "unavailable", capturedAt: new Date("2026-12-10T12:00:00Z") },
  ];

  it("handles competition ranking ties (1, 1, 3) and hides internal source field", () => {
    const board = buildLeaderboard(sampleMembers, sampleBaselines, sampleSnapshots);
    assert.equal(board[0].rank, 1);
    assert.equal(board[0].displayName, "Alice");
    assert.equal(board[1].rank, 1); // tied with Alice (+22)
    assert.equal(board[1].displayName, "Bob");
    assert.equal(board[2].rank, 3); // competition rank skips 2
    assert.equal(board[2].displayName, "Charlie");
    assert.equal(board[2].hasNegativeDelta, true);
    assert.equal(board[3].rank, null); // unavailable stats
    assert.equal("source" in board[0], false);
  });

  it("computes lifetime totals, baseline pending count, and average improvement", () => {
    const summary = buildCohortSummary(sampleMembers, sampleBaselines, sampleSnapshots);
    assert.equal(summary.totalMembers, 4);
    assert.equal(summary.membersWithBaseline, 3);
    assert.equal(summary.membersPendingBaseline, 1);
    assert.equal(summary.membersUnavailable, 1);
    assert.equal(summary.negativeDeltaCount, 1);
    assert.equal(summary.totalLifetime.total, 387); // 172 + 137 + 78
    assert.equal(summary.totalImprovement.total, 42); // 22 + 22 - 2
    assert.equal(summary.averageImprovement.total, 14); // 42 / 3
  });

  it("builds cohort analytics trend series only from real snapshots", () => {
    const oneDay = buildCohortAnalytics(sampleMembers, sampleBaselines, sampleSnapshots);
    assert.equal(oneDay.hasHistoricalTrend, false);
    assert.equal(oneDay.trendSeries.length, 1);
    assert.equal(oneDay.topPerformers.length, 3);

    const twoDays = buildCohortAnalytics(sampleMembers, sampleBaselines, [
      ...sampleSnapshots,
      { memberId: "m-1", easy: 115, medium: 52, hard: 13, total: 180, deltaFromBaseline: { easy: 15, medium: 12, hard: 3, total: 30 }, availabilityStatus: "available", capturedAt: new Date("2026-12-12T12:00:00Z") },
    ]);
    assert.equal(twoDays.hasHistoricalTrend, true);
    assert.equal(twoDays.trendSeries.length, 2);
  });

  it("filters snapshots accurately by custom date range", () => {
    const snaps = [
      { capturedAt: new Date("2026-12-01T10:00:00Z") },
      { capturedAt: new Date("2026-12-10T10:00:00Z") },
      { capturedAt: new Date("2026-12-20T10:00:00Z") },
    ];
    const filtered = filterSnapshotsByDateRange(snaps, "2026-12-05", "2026-12-15");
    assert.equal(filtered.length, 1);
  });

  it("generates a professional HCL Excel report with N/A and totals/average rows", async () => {
    const summary = buildCohortSummary(sampleMembers, sampleBaselines, sampleSnapshots);
    const board = buildLeaderboard(sampleMembers, sampleBaselines, sampleSnapshots);
    const buffer = await generateGroupExcelReport({
      group: { name: "HCL Performance Tracker", slug: "hcl-2026", company: "HCL" },
      leaderboard: board,
      summary,
      reportType: "weekly",
      periodLabel: "2026-12-W2",
      generatedAt: new Date("2026-12-12T12:30:00Z"),
    });

    assert.ok(buffer && buffer.byteLength > 0);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.getWorksheet("HCL Report");
    assert.ok(ws);
    assert.match(String(ws.getCell("A1").value), /HCL PERFORMANCE TRACKER — WEEKLY PROGRESS REPORT/);
    assert.equal(ws.getRow(4).getCell(2).value, "Alice");
    assert.equal(ws.getRow(4).getCell(15).value, 22);
    assert.equal(ws.getRow(7).getCell(15).value, "N/A"); // Diana unavailable
    assert.equal(ws.getRow(8).getCell(2).value, "COHORT TOTAL");
    assert.equal(ws.getRow(8).getCell(15).value, 42);
    assert.equal(ws.getRow(9).getCell(2).value, "AVERAGE IMPROVEMENT");
    assert.equal(ws.getRow(9).getCell(15).value, 14);
  });

  it("never falls back to academic REPORT_RECIPIENT for HCL cohort emails", () => {
    const prevAcad = process.env.REPORT_RECIPIENT;
    const prevHcl = process.env.HCL_REPORT_RECIPIENT;
    try {
      process.env.REPORT_RECIPIENT = "academic@vcet.ac.in";
      delete process.env.HCL_REPORT_RECIPIENT;
      assert.deepEqual(resolveGroupRecipients("hcl-2026"), []);

      process.env.HCL_REPORT_RECIPIENT = "hcl-lead@vcet.ac.in, hcl-coord@vcet.ac.in";
      assert.deepEqual(resolveGroupRecipients("hcl-2026"), [
        "hcl-lead@vcet.ac.in",
        "hcl-coord@vcet.ac.in",
      ]);
    } finally {
      if (prevAcad === undefined) delete process.env.REPORT_RECIPIENT;
      else process.env.REPORT_RECIPIENT = prevAcad;
      if (prevHcl === undefined) delete process.env.HCL_REPORT_RECIPIENT;
      else process.env.HCL_REPORT_RECIPIENT = prevHcl;
    }
  });

  it("builds independent HCL Brevo payload and blocks incomplete reports", async () => {
    const { payload, fileName, subject } = buildGroupEmailPayload({
      group: { name: "HCL Performance Tracker", slug: "hcl-2026" },
      excelBuffer: Buffer.from("hcl-xlsx"),
      reportType: "monthly",
      periodLabel: "2026-12",
      recipients: ["hcl@vcet.ac.in"],
      fromEmail: "sender@vcet.ac.in",
    });

    assert.equal(fileName, "hcl-2026_monthly_report_2026-12.xlsx");
    assert.match(subject, /HCL Performance Tracker — MONTHLY Report/);
    assert.equal(payload.attachment[0].content, Buffer.from("hcl-xlsx").toString("base64"));

    const skipped = await sendGroupReportEmail({
      group: { name: "HCL Performance Tracker", slug: "hcl-2026" },
      excelBuffer: Buffer.from("hcl-xlsx"),
      summary: { membersWithBaseline: 0, membersWithAvailableStats: 0 },
      recipientOverride: "hcl@vcet.ac.in",
    });
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.reason, "incomplete_report");
  });

  it("sends HCL email via mocked Brevo API and tracks acceptance vs confirmed delivery", async () => {
    const prevFrom = process.env.EMAIL_FROM;
    try {
      process.env.EMAIL_FROM = "sender@vcet.ac.in";
      const res = await sendGroupReportEmail({
        group: { name: "HCL Performance Tracker", slug: "hcl-2026" },
        excelBuffer: Buffer.from("hcl-xlsx"),
        reportType: "weekly",
        periodLabel: "2026-12-W2",
        summary: { membersWithBaseline: 15, membersWithAvailableStats: 15 },
        recipientOverride: "hcl@vcet.ac.in",
        apiKey: "mock-key",
        fetchImpl: async () => ({
          ok: true,
          status: 201,
          json: async () => ({ messageId: "<hcl-msg-1@brevo.com>" }),
        }),
      });
      assert.equal(res.status, "accepted");
      assert.equal(res.deliveryConfirmed, false);
      assert.equal(res.messageId, "<hcl-msg-1@brevo.com>");
    } finally {
      if (prevFrom === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = prevFrom;
    }
  });

  it("separates read-only GROUPS_READ_TOKEN from admin ADMIN_TRIGGER_SECRET", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevRead = process.env.GROUPS_READ_TOKEN;
    const prevAdmin = process.env.ADMIN_TRIGGER_SECRET;
    const prevPub = process.env.GROUPS_PUBLIC_READ;
    try {
      process.env.NODE_ENV = "production";
      process.env.GROUPS_PUBLIC_READ = "false";
      process.env.GROUPS_READ_TOKEN = "viewer-read-token";
      process.env.ADMIN_TRIGGER_SECRET = "automation-admin-secret";

      // Read-only token succeeds on GET middleware
      let readAllowed = false;
      verifyGroupReadToken(
        { headers: { "x-read-token": "viewer-read-token" } },
        { status() { return this; }, json() { return this; } },
        () => { readAllowed = true; }
      );
      assert.equal(readAllowed, true);

      // Read-only token MUST be rejected on admin mutation middleware
      let adminStatus = 200;
      let adminAllowed = false;
      verifyAdminSecret(
        { headers: { "x-admin-secret": "viewer-read-token" } },
        { status(c) { adminStatus = c; return this; }, json() { return this; } },
        () => { adminAllowed = true; }
      );
      assert.equal(adminAllowed, false);
      assert.equal(adminStatus, 401);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevRead === undefined) delete process.env.GROUPS_READ_TOKEN;
      else process.env.GROUPS_READ_TOKEN = prevRead;
      if (prevAdmin === undefined) delete process.env.ADMIN_TRIGGER_SECRET;
      else process.env.ADMIN_TRIGGER_SECRET = prevAdmin;
      if (prevPub === undefined) delete process.env.GROUPS_PUBLIC_READ;
      else process.env.GROUPS_PUBLIC_READ = prevPub;
    }
  });
});

after(async () => {
  if (monthlyDB && monthlyDB.readyState !== 0) {
    await monthlyDB.close();
  }
});
