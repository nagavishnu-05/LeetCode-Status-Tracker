import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { monthlyDB } from "../config/db.js";
import {
  getPreviousISTDateKey,
  getDateKeyGapDays,
  buildDailyComparisonReport,
} from "../services/groupTrackingService.js";
import { generateDailyComparisonExcel } from "../services/groupExcelService.js";
import { buildGroupEmailPayload } from "../services/groupEmailService.js";
import { runDailyCohortPipeline } from "../services/groupDailyPipeline.js";

describe("HCL Daily Previous-vs-Current Comparison", () => {
  it("computes previous IST date accurately across month-end, leap year, and year-end", () => {
    assert.equal(getPreviousISTDateKey("2027-01-01"), "2026-12-31");
    assert.equal(getPreviousISTDateKey("2026-03-01"), "2026-02-28");
    assert.equal(getPreviousISTDateKey("2024-03-01"), "2024-02-29");
    assert.equal(getDateKeyGapDays("2026-12-26", "2026-12-29"), 3);
  });

  it("computes exact difficulty-wise daily differences (125/100/14/239 -> 126/102/14/242)", () => {
    const members = [
      { _id: "m-1", displayName: "Alice", leetcodeUsername: "alice", leetcodeLink: "https://leetcode.com/u/alice/" },
    ];
    const baselines = [
      { memberId: "m-1", easy: 50, medium: 50, hard: 5, total: 105, availabilityStatus: "available" },
    ];
    const snapshots = [
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-26", capturedAt: new Date("2026-12-26T12:30:00Z"), easy: 125, medium: 100, hard: 14, total: 239, availabilityStatus: "available" },
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-27", capturedAt: new Date("2026-12-27T12:30:00Z"), easy: 126, medium: 102, hard: 14, total: 242, availabilityStatus: "available" },
    ];

    const report = buildDailyComparisonReport({
      members,
      snapshots,
      baselines,
      targetDateKey: "2026-12-27",
    });

    assert.equal(report.previousDate, "2026-12-26");
    assert.equal(report.reportingDate, "2026-12-27");
    assert.deepEqual(report.rows[0].improvement, { easy: 1, medium: 2, hard: 0, total: 3 });
    assert.equal(report.rows[0].cumulativeGain, 137);
    assert.equal(report.totals.comparableCount, 1);
    assert.deepEqual(report.totals.improvement, { easy: 1, medium: 2, hard: 0, total: 3 });
  });

  it("returns N/A (null) when previous day is missing and NEVER substitutes baseline silently", () => {
    const members = [
      { _id: "m-1", displayName: "Bob", leetcodeUsername: "bob", leetcodeLink: "https://leetcode.com/u/bob/" },
    ];
    const baselines = [
      { memberId: "m-1", easy: 100, medium: 50, hard: 10, total: 160, availabilityStatus: "available" },
    ];
    const snapshots = [
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-26", capturedAt: new Date("2026-12-26T12:30:00Z"), easy: 120, medium: 60, hard: 12, total: 192, availabilityStatus: "available" },
    ];

    const report = buildDailyComparisonReport({
      members,
      snapshots,
      baselines,
      targetDateKey: "2026-12-26",
      fallbackToLastAvailable: false,
    });

    assert.equal(report.rows[0].previous, null);
    assert.equal(report.rows[0].improvement.total, null);
    assert.equal(report.rows[0].comparisonBasis, "missing_previous");
    assert.equal(report.rows[0].missingPreviousDate, "2026-12-25");
    assert.equal(report.totals.missingPreviousCount, 1);
    assert.equal(report.totals.comparableCount, 0);
  });

  it("supports explicit last-available fallback with gapDays", () => {
    const members = [
      { _id: "m-1", displayName: "Charlie", leetcodeUsername: "charlie", leetcodeLink: "https://leetcode.com/u/charlie/" },
    ];
    const snapshots = [
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-26", capturedAt: new Date("2026-12-26T12:30:00Z"), easy: 10, medium: 5, hard: 1, total: 16, availabilityStatus: "available" },
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-29", capturedAt: new Date("2026-12-29T12:30:00Z"), easy: 14, medium: 7, hard: 1, total: 22, availabilityStatus: "available" },
    ];

    const report = buildDailyComparisonReport({
      members,
      snapshots,
      targetDateKey: "2026-12-29",
      fallbackToLastAvailable: true,
    });

    assert.equal(report.rows[0].comparisonBasis, "last_available");
    assert.equal(report.rows[0].gapDays, 3);
    assert.equal(report.rows[0].previous.date, "2026-12-26");
    assert.equal(report.rows[0].improvement.total, 6);
  });

  it("supports read-only live preview without mutating historical snapshots", () => {
    const members = [
      { _id: "m-1", displayName: "Diana", leetcodeUsername: "diana", leetcodeLink: "https://leetcode.com/u/diana/" },
    ];
    const snapshots = [
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-26", capturedAt: new Date("2026-12-26T12:30:00Z"), easy: 50, medium: 30, hard: 5, total: 85, availabilityStatus: "available" },
    ];
    const liveStatsByMember = new Map([
      ["m-1", { ok: true, stats: { easy: 52, medium: 31, hard: 5, total: 88 }, capturedAt: "2026-12-27T10:00:00Z" }],
    ]);

    const report = buildDailyComparisonReport({
      members,
      snapshots,
      targetDateKey: "2026-12-27",
      liveStatsByMember,
    });

    assert.equal(report.isLive, true);
    assert.equal(report.rows[0].improvement.total, 3);
    assert.equal(snapshots.length, 1); // original snapshot untouched
    assert.equal(snapshots[0].total, 85);
  });

  it("handles ties in daily improvement ranking and flags negative deltas", () => {
    const members = [
      { _id: "m-1", displayName: "A", leetcodeUsername: "a", leetcodeLink: "https://leetcode.com/u/a/" },
      { _id: "m-2", displayName: "B", leetcodeUsername: "b", leetcodeLink: "https://leetcode.com/u/b/" },
      { _id: "m-3", displayName: "C", leetcodeUsername: "c", leetcodeLink: "https://leetcode.com/u/c/" },
    ];
    const snapshots = [
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-26", capturedAt: new Date("2026-12-26T12:00:00Z"), easy: 10, medium: 0, hard: 0, total: 10, availabilityStatus: "available" },
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-27", capturedAt: new Date("2026-12-27T12:00:00Z"), easy: 15, medium: 0, hard: 0, total: 15, availabilityStatus: "available" },
      { memberId: "m-2", periodType: "daily", periodKey: "2026-12-26", capturedAt: new Date("2026-12-26T12:00:00Z"), easy: 20, medium: 0, hard: 0, total: 20, availabilityStatus: "available" },
      { memberId: "m-2", periodType: "daily", periodKey: "2026-12-27", capturedAt: new Date("2026-12-27T12:00:00Z"), easy: 25, medium: 0, hard: 0, total: 25, availabilityStatus: "available" },
      { memberId: "m-3", periodType: "daily", periodKey: "2026-12-26", capturedAt: new Date("2026-12-26T12:00:00Z"), easy: 30, medium: 0, hard: 0, total: 30, availabilityStatus: "available" },
      { memberId: "m-3", periodType: "daily", periodKey: "2026-12-27", capturedAt: new Date("2026-12-27T12:00:00Z"), easy: 28, medium: 0, hard: 0, total: 28, availabilityStatus: "available" },
    ];

    const report = buildDailyComparisonReport({ members, snapshots, targetDateKey: "2026-12-27" });
    assert.equal(report.rows[0].rank, 1);
    assert.equal(report.rows[1].rank, 1);
    assert.equal(report.rows[2].rank, 3);
    assert.equal(report.rows[2].hasNegativeDelta, true);
  });

  it("generates simplified HCL LeetCode Report Excel with college header and Total row", async () => {
    const members = [
      { _id: "m-1", displayName: "Alice", leetcodeUsername: "alice", leetcodeLink: "https://leetcode.com/u/alice/" },
    ];
    const snapshots = [
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-26", capturedAt: new Date("2026-12-26T12:30:00Z"), easy: 125, medium: 100, hard: 14, total: 239, availabilityStatus: "available" },
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-27", capturedAt: new Date("2026-12-27T12:30:00Z"), easy: 126, medium: 102, hard: 14, total: 242, availabilityStatus: "available" },
    ];
    const comparison = buildDailyComparisonReport({ members, snapshots, targetDateKey: "2026-12-27" });
    const buf = await generateDailyComparisonExcel({
      group: { name: "HCL Performance Tracker", company: "HCL", slug: "hcl-2026" },
      comparison,
    });

    assert.ok(buf && buf.byteLength > 0);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.getWorksheet("HCL LeetCode Report");
    assert.ok(ws);
    assert.equal(ws.getCell("A1").value, "Velammal College of Engineering and Technology");
    assert.equal(ws.getCell("A2").value, "Department of Computer Science & Engineering");
    assert.equal(ws.getCell("A3").value, "HCL LeetCode Report");
    assert.match(String(ws.getCell("C5").value), /Previous Report \(26-12-2026\)/);
    assert.match(String(ws.getCell("G5").value), /Current Report \(27-12-2026\)/);
    assert.equal(ws.getRow(7).getCell(1).value, 1); // S.No.
    assert.equal(ws.getRow(7).getCell(2).value, "Alice");
    assert.equal(ws.getRow(7).getCell(6).value, 239);
    assert.equal(ws.getRow(7).getCell(10).value, 242);
    assert.equal(ws.getRow(7).getCell(11).value, 3);
    assert.equal(ws.getRow(8).getCell(2).value, "Total"); // ONLY "Total"
  });

  it("formats daily HCL email subject, body, and attachment filename for bmk@vcet.ac.in", () => {
    const { payload, fileName, subject } = buildGroupEmailPayload({
      group: { name: "HCL Performance Tracker", company: "HCL", slug: "hcl-2026" },
      excelBuffer: Buffer.from("xlsx"),
      reportType: "daily",
      periodLabel: "2026-12-26",
      recipients: ["bmk@vcet.ac.in"],
      fromEmail: "sender@vcet.ac.in",
    });

    assert.equal(subject, "HCL Daily LeetCode Performance Report — 26-12-2026");
    assert.equal(fileName, "HCL_LeetCode_Report_26-12-2026.xlsx");
    assert.deepEqual(payload.to, [{ email: "bmk@vcet.ac.in" }]);
    assert.match(payload.textContent, /Velammal College of Engineering and Technology/);
  });

  it("runs daily pipeline end-to-end with mocked email, refuses incomplete reports, and supports email-only retry", async () => {
    const group = { _id: "g-1", slug: "hcl-2026", company: "HCL", name: "HCL Performance Tracker" };
    const members = [
      { _id: "m-1", displayName: "Alice", leetcodeUsername: "alice", membershipStatus: "active" },
    ];
    const baselines = [{ memberId: "m-1", easy: 100, medium: 50, hard: 10, total: 160, availabilityStatus: "available" }];
    const snapshots = [
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-26", capturedAt: new Date("2026-12-26T12:30:00Z"), easy: 125, medium: 100, hard: 14, total: 239, availabilityStatus: "available" },
      { memberId: "m-1", periodType: "daily", periodKey: "2026-12-27", capturedAt: new Date("2026-12-27T12:30:00Z"), easy: 126, medium: 102, hard: 14, total: 242, availabilityStatus: "available" },
    ];

    const mockModels = {
      GroupModel: { findOne: () => ({ lean: async () => group }) },
      MembershipModel: { find: () => ({ sort: () => ({ lean: async () => members }) }) },
      BaselineModel: { find: () => ({ lean: async () => baselines }) },
      SnapshotModel: { find: () => ({ sort: () => ({ lean: async () => snapshots }) }) },
    };

    let refreshCalls = 0;
    let emailCalls = 0;
    const res = await runDailyCohortPipeline("hcl-2026", {
      ...mockModels,
      periodKey: "2026-12-27",
      useDbLock: false,
      refreshFn: async () => { refreshCalls++; return { status: "completed" }; },
      excelFn: async () => Buffer.from("xlsx"),
      emailFn: async () => { emailCalls++; return { status: "accepted", deliveryConfirmed: false, messageId: "m-1" }; },
    });
    assert.equal(res.status, "completed");
    assert.equal(refreshCalls, 1);
    assert.equal(emailCalls, 1);

    // Email-only retry skips stats refresh
    const retryRes = await runDailyCohortPipeline("hcl-2026", {
      ...mockModels,
      periodKey: "2026-12-27",
      emailOnlyRetry: true,
      useDbLock: false,
      refreshFn: async () => { refreshCalls++; return { status: "completed" }; },
      excelFn: async () => Buffer.from("xlsx"),
      emailFn: async () => { emailCalls++; return { status: "accepted", deliveryConfirmed: false, messageId: "m-2" }; },
    });
    assert.equal(retryRes.status, "completed");
    assert.equal(refreshCalls, 1); // NOT called again!
    assert.equal(emailCalls, 2);

    // Incomplete report refuses to email
    const incompleteRes = await runDailyCohortPipeline("hcl-2026", {
      ...mockModels,
      periodKey: "2026-12-28", // no snapshot for m-1
      useDbLock: false,
      refreshFn: async () => ({ status: "partial" }),
      excelFn: async () => Buffer.from("xlsx"),
      emailFn: async () => { emailCalls++; return { status: "accepted" }; },
    });
    assert.equal(incompleteRes.status, "partial");
    assert.equal(incompleteRes.emailResult.reason, "incomplete_report");
    assert.equal(emailCalls, 2); // email NOT sent!
  });
});

after(async () => {
  if (monthlyDB && monthlyDB.readyState !== 0) {
    await monthlyDB.close();
  }
});
