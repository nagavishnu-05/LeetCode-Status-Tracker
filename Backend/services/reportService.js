import mongoose from "mongoose";
import fetch from "node-fetch";
import { monthlyDB } from "../config/db.js";
import { getMonthlyReportModel } from "../models/MonthlyReport.js";
import { getStudentModel } from "../models/Student.js";
import { getAutomationRunModel, getEmailDeliveryModel } from "../models/AutomationLog.js";
import { generateMonthlyExcel } from "./excelService.js";
import { sendMonthlyReportEmail, parseRecipients, resolveEmailProvider } from "./emailService.js";
import { acquireJobLock, releaseJobLock, isJobLocked } from "./lockService.js";
import {
  getISTDateParts,
  getPreviousMonthInfo,
  getWeekNumberForDay,
  getReportMonthForWeek,
  detectMissedSchedules,
} from "../utils/dateUtils.js";
import { sortStudentsNaturally } from "../utils/sortUtils.js";

// In-process lock to prevent overlapping executions (e.g. node-cron + GitHub Actions race)
const activeJobs = new Set();

export function getActiveJobs() {
  return Array.from(activeJobs);
}

/**
 * Helper to extract LeetCode username from a URL or plain username string.
 */
export function extractUsername(input) {
  if (!input || typeof input !== "string") return "";
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (trimmed.includes("leetcode.com")) {
    const clean = trimmed.split("?")[0].replace(/\/+$/, "");
    return clean.split("/").pop() || "";
  }
  return trimmed;
}

/**
 * Fetches LeetCode stats for a username with bounded retries and exponential backoff.
 * Returns { ok: true, stats } or { ok: false, error }.
 */
export async function fetchLeetCodeStats(
  leetcodeLink,
  { fetchImpl = fetch, maxRetries = 3, timeoutMs = 8000, baseDelayMs = 800 } = {}
) {
  const username = extractUsername(leetcodeLink);
  if (!username) {
    return { ok: false, error: "Missing or invalid LeetCode username" };
  }

  let lastError = "Unknown error";
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const apiRes = await fetchImpl(`https://leetcode-stats-api.vercel.app/${encodeURIComponent(username)}`, {
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!apiRes.ok) {
        lastError = `HTTP ${apiRes.status}`;
        if (attempt < maxRetries && (apiRes.status === 429 || apiRes.status >= 500)) {
          await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
          continue;
        }
        return { ok: false, error: lastError };
      }

      const data = await apiRes.json();
      if (data && (data.status === "success" || data.totalSolved !== undefined)) {
        return {
          ok: true,
          stats: {
            easy: data.easySolved ?? 0,
            medium: data.mediumSolved ?? 0,
            hard: data.hardSolved ?? 0,
            total: data.totalSolved ?? 0,
          },
        };
      }

      lastError = data?.message || "Invalid API payload";
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
      }
    } catch (err) {
      lastError = err.message || "Request failed";
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
      }
    }
  }

  return { ok: false, error: lastError };
}

/**
 * Classifies monthly solved count according to existing academic thresholds.
 */
export function classifyMonthlyStatus(totalMonthlySolved) {
  if (totalMonthlySolved >= 17) return "Consistent";
  if (totalMonthlySolved <= 10) return "Low";
  return "Average";
}

/**
 * Builds an idempotent bulkWrite operation for a student's weekly snapshot.
 * Never duplicates Week 1 documents and never overwrites valid stats with zeros on API failure.
 */
export function buildWeeklyUpsertOperation({
  student,
  batchYear,
  month,
  weekNumber,
  statsResult,
  existingReport,
  baselineTotal = 0,
  now = new Date(),
}) {
  const wkNum = Number(weekNumber);
  const existingWeekIndex = existingReport?.weeklyPerformance
    ? existingReport.weeklyPerformance.findIndex((w) => w.weekNumber === wkNum)
    : -1;

  // If API fetch failed and we already have a valid snapshot for this week, preserve it!
  if (!statsResult.ok && existingWeekIndex !== -1) {
    const existingWeek = existingReport.weeklyPerformance[existingWeekIndex];
    if (!existingWeek.statsUnavailable) {
      return { skipped: true, reason: "preserved_existing_valid_stats" };
    }
  }

  const weekEntry = statsResult.ok
    ? {
        weekNumber: wkNum,
        date: now,
        solved: statsResult.stats,
        statsUnavailable: false,
        performanceCategory: "Average",
      }
    : {
        weekNumber: wkNum,
        date: now,
        solved: { easy: 0, medium: 0, hard: 0, total: 0 },
        statsUnavailable: true,
        performanceCategory: "Average",
      };

  const baseDoc = {
    rollNo: student.rollNo,
    registerNo: student.registerNo,
    name: student.name,
    leetcodeLink: student.leetcodeLink || null,
    className: student.className,
    batchYear: Number(batchYear),
    month,
    reportDate: now,
    startTotal: wkNum === 1 ? baselineTotal : statsResult.ok ? statsResult.stats.total : baselineTotal,
  };

  let update;
  if (!existingReport) {
    update = {
      $setOnInsert: baseDoc,
      $push: { weeklyPerformance: weekEntry },
    };
  } else if (existingWeekIndex !== -1) {
    update = {
      $set: {
        [`weeklyPerformance.${existingWeekIndex}`]: weekEntry,
        reportDate: now,
      },
    };
  } else {
    update = {
      $set: { reportDate: now },
      $push: { weeklyPerformance: weekEntry },
    };
  }

  // Compute overallStatus on Week 5 ONLY when we have valid stats
  if (wkNum === 5 && statsResult.ok) {
    const effectiveStart = existingReport ? existingReport.startTotal || 0 : baseDoc.startTotal;
    const totalMonthlySolved = statsResult.stats.total - effectiveStart;
    update.$set = {
      ...update.$set,
      overallStatus: classifyMonthlyStatus(totalMonthlySolved),
    };
  }

  return {
    skipped: false,
    operation: {
      updateOne: {
        filter: { rollNo: student.rollNo, month },
        update,
        upsert: true,
      },
    },
  };
}

/**
 * Discovers active batch collections from main VCET DB first, falling back to Monthly DB.
 * Prevents empty Monthly DB collections from halting scheduled report generation.
 */
async function discoverActiveBatches() {
  const batchMap = new Map();
  const excludedYears = new Set();

  // Check AcademicBatch registry for archived / pending-deletion batches
  if (mongoose.connection?.readyState === 1) {
    try {
      const { AcademicBatch } = await import("../models/Batch.js");
      const meta = await AcademicBatch.find(
        { $or: [{ archived: true }, { deletionStatus: "pending_deletion" }] },
        { batchYear: 1 }
      ).lean();
      meta.forEach((b) => excludedYears.add(b.batchYear));
    } catch {
      // Non-fatal if metadata collection unavailable
    }
  }

  // Primary source: Main VCET database collections (source of truth for current roster)
  if (mongoose.connection?.readyState === 1 && mongoose.connection.db) {
    const mainCollections = await mongoose.connection.db.listCollections().toArray();
    for (const col of mainCollections) {
      if (/^\d{4}-\d{4}$/.test(col.name)) {
        const startYear = parseInt(col.name.split("-")[0], 10);
        if (excludedYears.has(startYear)) continue;
        const count = await mongoose.connection.db.collection(col.name).countDocuments();
        if (count > 0) {
          batchMap.set(col.name, { name: col.name, startYear });
        }
      }
    }
  }

  // Fallback/supplement: Monthly DB collections
  if (monthlyDB?.readyState === 1 && monthlyDB.db) {
    const monthlyCollections = await monthlyDB.db.listCollections().toArray();
    for (const col of monthlyCollections) {
      if (/^\d{4}-\d{4}$/.test(col.name) && !batchMap.has(col.name)) {
        const startYear = parseInt(col.name.split("-")[0], 10);
        if (excludedYears.has(startYear)) continue;
        const count = await monthlyDB.db.collection(col.name).countDocuments();
        if (count > 0) {
          batchMap.set(col.name, { name: col.name, startYear });
        }
      }
    }
  }

  return Array.from(batchMap.values()).sort((a, b) => a.startYear - b.startYear);
}

/**
 * Resolves the authoritative student roster for a batch/class.
 * Main VCET DB is queried first so newly added students are always included.
 */
async function getAuthoritativeStudents(batchYear, className, MonthlyReport) {
  let students = [];

  if (mongoose.connection?.readyState === 1) {
    const MainStudent = getStudentModel(Number(batchYear));
    students = sortStudentsNaturally(await MainStudent.find({ className }).lean());
  }

  if (students.length === 0) {
    const allDocs = await MonthlyReport.find({ className }).sort({ reportDate: -1 }).lean();
    const uniqueMap = new Map();
    for (const d of allDocs) {
      if (!uniqueMap.has(d.rollNo)) uniqueMap.set(d.rollNo, d);
    }
    students = sortStudentsNaturally(Array.from(uniqueMap.values()));
  }

  return students;
}

/**
 * Safely creates a persistent AutomationRun record without failing the job if logging errors.
 */
async function startRunLog({ jobType, triggerSource, targetMonth, weekNumber }) {
  try {
    if (monthlyDB?.readyState !== 1) return null;
    const AutomationRun = getAutomationRunModel();
    return await AutomationRun.create({
      jobType,
      triggerSource,
      targetMonth: targetMonth || null,
      weekNumber: weekNumber ? Number(weekNumber) : null,
      status: "running",
      startedAt: new Date(),
    });
  } catch (err) {
    console.warn(`⚠️ Could not create automation run log: ${err.message}`);
    return null;
  }
}

async function finishRunLog(runLog, { status, summary = {}, errorMessage = null }) {
  if (!runLog) return;
  try {
    const finishedAt = new Date();
    runLog.status = status;
    runLog.finishedAt = finishedAt;
    runLog.durationMs = finishedAt.getTime() - new Date(runLog.startedAt).getTime();
    runLog.summary = summary;
    runLog.errorMessage = errorMessage;
    await runLog.save();
  } catch (err) {
    console.warn(`⚠️ Could not update automation run log: ${err.message}`);
  }
}

/**
 * Core function for generating/updating monthly report records for a specific class.
 */
export async function generateMonthlyReport(batchYear, className, month, weekNumber) {
  const MonthlyReport = getMonthlyReportModel(Number(batchYear));
  const students = await getAuthoritativeStudents(batchYear, className, MonthlyReport);

  if (students.length === 0) {
    console.log(`⚠️ No students found for Batch ${batchYear} Class ${className} in either DB.`);
    return { success: true, count: 0, updated: 0, failedStudents: 0, preserved: 0 };
  }

  const batchSize = 8;
  let updated = 0;
  let failedStudents = 0;
  let preserved = 0;
  const wkNum = Number(weekNumber);

  for (let i = 0; i < students.length; i += batchSize) {
    const batch = students.slice(i, i + batchSize);
    const ops = [];

    console.log(`   - [${className}] Processing students ${i + 1} to ${Math.min(i + batchSize, students.length)} of ${students.length}...`);

    await Promise.all(
      batch.map(async (student) => {
        const statsResult = student.leetcodeLink
          ? await fetchLeetCodeStats(student.leetcodeLink)
          : { ok: false, error: "No LeetCode link" };

        if (!statsResult.ok) {
          failedStudents++;
          console.log(`      ⚠️ Stats unavailable for ${student.rollNo}: ${statsResult.error}`);
        }

        const existingReport = await MonthlyReport.findOne({ rollNo: student.rollNo, month }).lean();

        let baselineTotal = 0;
        if (!existingReport && wkNum === 1) {
          const lastMonthReport = await MonthlyReport.findOne({
            rollNo: student.rollNo,
            month: { $ne: month },
          })
            .sort({ reportDate: -1 })
            .select("weeklyPerformance")
            .lean();

          if (lastMonthReport?.weeklyPerformance?.length > 0) {
            const validWeeks = lastMonthReport.weeklyPerformance
              .filter((w) => !w.statsUnavailable && w.solved && typeof w.solved.total === "number")
              .sort((a, b) => a.weekNumber - b.weekNumber);
            if (validWeeks.length > 0) {
              baselineTotal = validWeeks[validWeeks.length - 1].solved.total;
            }
          }
        }

        const result = buildWeeklyUpsertOperation({
          student,
          batchYear,
          month,
          weekNumber: wkNum,
          statsResult,
          existingReport,
          baselineTotal,
        });

        if (result.skipped) {
          preserved++;
        } else {
          ops.push(result.operation);
          updated++;
        }
      })
    );

    if (ops.length > 0) {
      await MonthlyReport.bulkWrite(ops);
    }

    if (i + batchSize < students.length) {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  return {
    success: true,
    count: students.length,
    updated,
    failedStudents,
    preserved,
  };
}

/**
 * Generates an Excel report for a specific class and emails it with duplicate prevention.
 */
export async function generateAndEmailMonthlySummary(
  batchYear,
  className,
  month,
  { force = false, emailSender = sendMonthlyReportEmail, recipientOverride = null } = {}
) {
  const MonthlyReport = getMonthlyReportModel(Number(batchYear));
  const reports = sortStudentsNaturally(
    await MonthlyReport.find({ className, month }).lean()
  );

  if (reports.length === 0) {
    console.log(`⚠️ [Email] No reports found for Batch ${batchYear} Class ${className} in ${month}. Skipping.`);
    return { status: "skipped", reason: "no_reports" };
  }

  const recipients = parseRecipients(recipientOverride);
  const recipientKey = recipients.join(", ");
  const EmailDelivery = monthlyDB?.readyState === 1 ? getEmailDeliveryModel() : null;

  if (!force && EmailDelivery && recipientKey) {
    const alreadySent = await EmailDelivery.findOne({
      month,
      batchYear: Number(batchYear),
      className,
      recipient: recipientKey,
      status: { $in: ["accepted", "sent", "delivered"] },
    }).lean();

    if (alreadySent) {
      console.log(`ℹ️ [Email] Duplicate prevented for Batch ${batchYear} Class ${className} (${month}). Already ${alreadySent.status} at ${alreadySent.sentAt?.toISOString()}.`);
      return { status: "skipped", reason: "already_sent", sentAt: alreadySent.sentAt };
    }
  }

  console.log(`📊 [Email] Generating Excel for Batch ${batchYear} Class ${className} (${month})...`);
  const excelBuffer = await generateMonthlyExcel(reports, className, batchYear, month);

  try {
    const sendResult = await emailSender(excelBuffer, className, batchYear, month, {
      recipient: recipientOverride,
    });

    if (EmailDelivery && sendResult?.recipient) {
      await EmailDelivery.findOneAndUpdate(
        {
          month,
          batchYear: Number(batchYear),
          className,
          recipient: sendResult.recipient,
        },
        {
          $set: {
            provider: sendResult.provider || resolveEmailProvider(),
            fileName: sendResult.fileName || null,
            status: sendResult.status || "accepted",
            deliveryConfirmed: Boolean(sendResult.deliveryConfirmed),
            messageId: sendResult.messageId || null,
            lastError: null,
            sentAt: new Date(),
            updatedAt: new Date(),
          },
          $inc: { attempts: sendResult.attempts || 1 },
        },
        { upsert: true }
      );
    }

    return {
      status: sendResult?.status || "accepted",
      provider: sendResult?.provider,
      deliveryConfirmed: Boolean(sendResult?.deliveryConfirmed),
      fileName: sendResult?.fileName,
      messageId: sendResult?.messageId,
    };
  } catch (err) {
    if (EmailDelivery && recipientKey) {
      await EmailDelivery.findOneAndUpdate(
        {
          month,
          batchYear: Number(batchYear),
          className,
          recipient: recipientKey,
        },
        {
          $set: {
            provider: resolveEmailProvider(),
            status: "failed",
            deliveryConfirmed: false,
            lastError: err.message,
            updatedAt: new Date(),
          },
          $inc: { attempts: err.attempts || 1 },
        },
        { upsert: true }
      );
    }
    throw err;
  }
}

/**
 * Verifies that Week 5 stats collection for targetMonth is complete
 * and not actively running before sending monthly emails.
 */
export function evaluateWeek5Completeness({
  isWeek5Locked = false,
  latestWeek5Run = null,
  week5DocCount = 0,
} = {}) {
  if (isWeek5Locked) {
    return { ready: false, reason: "week5_in_progress" };
  }
  if (latestWeek5Run && latestWeek5Run.status === "running") {
    return { ready: false, reason: "week5_running" };
  }
  if (latestWeek5Run && latestWeek5Run.status === "failed") {
    return { ready: false, reason: "week5_failed" };
  }
  if (week5DocCount === 0) {
    return { ready: false, reason: "week5_missing" };
  }
  return { ready: true, reason: "ok" };
}

async function checkWeek5ReadyForEmail(targetMonth) {
  const week5LockKey = `stats:${targetMonth}:5`;
  const locked = await isJobLocked(week5LockKey);

  let latestWeek5Run = null;
  if (monthlyDB?.readyState === 1) {
    const AutomationRun = getAutomationRunModel();
    latestWeek5Run = await AutomationRun.findOne({
      jobType: "stats",
      targetMonth,
      weekNumber: 5,
    })
      .sort({ startedAt: -1 })
      .lean();
  }

  let week5DocCount = 0;
  const batches = await discoverActiveBatches();
  for (const batchInfo of batches) {
    const MonthlyReport = getMonthlyReportModel(batchInfo.startYear);
    const count = await MonthlyReport.countDocuments({
      month: targetMonth,
      "weeklyPerformance.weekNumber": 5,
    });
    week5DocCount += count;
  }

  return evaluateWeek5Completeness({
    isWeek5Locked: locked,
    latestWeek5Run,
    week5DocCount,
  });
}

/**
 * Orchestrates sending monthly reports for all classes.
 */
export async function sendAllMonthlyReports(
  dayOverride = null,
  monthOverride = null,
  { triggerSource = "manual", force = false } = {}
) {
  const ist = getISTDateParts();
  const day = dayOverride ? Number(dayOverride) : ist.day;

  if (!(day === 2 || monthOverride || dayOverride)) {
    console.log(`ℹ️ [Email] IST day ${day} is not a scheduled email delivery day.`);
    return { status: "skipped", reason: "not_scheduled_day", day };
  }

  const targetMonth = monthOverride || getPreviousMonthInfo(ist.monthIndex, ist.year).monthLabel;
  const lockKey = `email:${targetMonth}`;

  if (activeJobs.has(lockKey)) {
    console.warn(`⚠️ [Email] Skipping overlapping in-process email execution for ${targetMonth}.`);
    return { status: "skipped", reason: "already_running", targetMonth };
  }

  const dbLock = await acquireJobLock(lockKey);
  if (!dbLock.acquired && dbLock.reason === "already_locked") {
    console.warn(`⚠️ [Email] Skipping overlapping cross-process email execution for ${targetMonth}.`);
    return { status: "skipped", reason: "already_locked", targetMonth };
  }

  activeJobs.add(lockKey);
  const runLog = await startRunLog({
    jobType: "email",
    triggerSource,
    targetMonth,
    weekNumber: null,
  });

  const summary = { sent: 0, skipped: 0, failed: 0, errors: [], deliveryConfirmed: false };

  try {
    if (!monthlyDB.db) {
      throw new Error("Monthly database connection not ready.");
    }

    if (!force) {
      const readiness = await checkWeek5ReadyForEmail(targetMonth);
      if (!readiness.ready) {
        console.warn(`⚠️ [Email] Holding email delivery for ${targetMonth}: ${readiness.reason}`);
        await finishRunLog(runLog, {
          status: "skipped",
          summary: { ...summary, reason: readiness.reason },
          errorMessage: `Week 5 report not ready for ${targetMonth} (${readiness.reason}).`,
        });
        return { status: "skipped", reason: readiness.reason, targetMonth };
      }
    }

    console.log(`\n📧 [Email] Starting ${triggerSource} Monthly Report Delivery for ${targetMonth}...`);
    const batches = await discoverActiveBatches();

    for (const batchInfo of batches) {
      const batchYear = batchInfo.startYear;
      const MonthlyReport = getMonthlyReportModel(batchYear);
      let distinctClasses = await MonthlyReport.distinct("className", { month: targetMonth });

      if (distinctClasses.length === 0) {
        continue;
      }

      if (batchYear < 2025) {
        distinctClasses = distinctClasses.filter((c) => c !== "D");
      }

      for (const className of distinctClasses.sort()) {
        try {
          const result = await generateAndEmailMonthlySummary(batchYear, className, targetMonth, { force });
          if (result.status === "accepted" || result.status === "sent") summary.sent++;
          else summary.skipped++;
        } catch (err) {
          summary.failed++;
          summary.errors.push(`${batchYear}-${className}: ${err.message}`);
          console.error(`❌ [Email] Failed for Batch ${batchYear} Class ${className}:`, err.message);
        }
      }
    }

    const finalStatus =
      summary.failed === 0
        ? summary.sent === 0 && summary.skipped === 0
          ? "failed"
          : "completed"
        : summary.sent > 0
          ? "partial"
          : "failed";

    await finishRunLog(runLog, {
      status: finalStatus,
      summary,
      errorMessage: summary.errors.length > 0 ? summary.errors.join(" | ") : null,
    });

    console.log(`✅ [Email] Delivery finished (${finalStatus}):`, summary);
    return { status: finalStatus, targetMonth, ...summary };
  } catch (err) {
    await finishRunLog(runLog, { status: "failed", summary, errorMessage: err.message });
    console.error("❌ [Email] Error in batch email process:", err);
    throw err;
  } finally {
    activeJobs.delete(lockKey);
    if (dbLock.acquired) {
      await releaseJobLock(lockKey, dbLock.ownerId);
    }
  }
}

/**
 * Cleans up the monthly database ONLY when explicitly confirmed.
 * Automatic destructive cleanup on Day 3 is disabled to preserve historical reports.
 */
export async function cleanupMonthlyDatabase({ confirmDestructive = false, triggerSource = "manual" } = {}) {
  if (!confirmDestructive) {
    console.log("🛡️ [Cleanup] Destructive cleanup refused because confirmDestructive=true was not provided.");
    return {
      status: "skipped",
      reason: "confirmation_required",
      message: "Automatic/unconfirmed monthly database cleanup is disabled to preserve historical reports.",
    };
  }

  const lockKey = "cleanup:monthly";
  if (activeJobs.has(lockKey)) {
    return { status: "skipped", reason: "already_running" };
  }

  activeJobs.add(lockKey);
  const runLog = await startRunLog({
    jobType: "cleanup",
    triggerSource,
    targetMonth: getISTDateParts().monthLabel,
    weekNumber: null,
  });

  try {
    if (!monthlyDB.db) {
      throw new Error("Monthly database connection not ready.");
    }
    const collections = await monthlyDB.db.listCollections().toArray();
    let deletedCount = 0;

    for (const col of collections) {
      if (/^\d{4}-\d{4}$/.test(col.name)) {
        const result = await monthlyDB.db.collection(col.name).deleteMany({});
        deletedCount += result.deletedCount;
        console.log(`   - Cleared ${result.deletedCount} records from collection ${col.name}`);
      }
    }
    await finishRunLog(runLog, { status: "completed", summary: { deletedCount } });
    return { status: "completed", deletedCount };
  } catch (err) {
    await finishRunLog(runLog, { status: "failed", errorMessage: err.message });
    throw err;
  } finally {
    activeJobs.delete(lockKey);
  }
}

/**
 * Orchestrates the weekly/monthly report generation process across all active batches and classes.
 */
export async function runReportProcess(
  dayOverride = null,
  weekNumberOverride = null,
  { triggerSource = "manual", monthOverride = null } = {}
) {
  const ist = getISTDateParts();
  const day = dayOverride ? Number(dayOverride) : ist.day;
  const weekNumber = weekNumberOverride ? Number(weekNumberOverride) : getWeekNumberForDay(day);

  if (!weekNumber || weekNumber < 1 || weekNumber > 5) {
    console.log(`ℹ️ [Service] IST day ${day} is not a scheduled report day.`);
    return { status: "skipped", reason: "not_scheduled_day", day };
  }

  const targetMonth = monthOverride || getReportMonthForWeek(new Date(), weekNumber);
  const lockKey = `stats:${targetMonth}:${weekNumber}`;

  if (activeJobs.has(lockKey)) {
    console.warn(`⚠️ [Service] Skipping overlapping in-process report run for ${targetMonth} Week ${weekNumber}.`);
    return { status: "skipped", reason: "already_running", targetMonth, weekNumber };
  }

  const dbLock = await acquireJobLock(lockKey);
  if (!dbLock.acquired && dbLock.reason === "already_locked") {
    console.warn(`⚠️ [Service] Skipping overlapping cross-process report run for ${targetMonth} Week ${weekNumber}.`);
    return { status: "skipped", reason: "already_locked", targetMonth, weekNumber };
  }

  activeJobs.add(lockKey);
  const runLog = await startRunLog({
    jobType: "stats",
    triggerSource,
    targetMonth,
    weekNumber,
  });

  const summary = {
    batchesProcessed: 0,
    classesProcessed: 0,
    classesFailed: 0,
    totalStudents: 0,
    updated: 0,
    failedStudents: 0,
    preserved: 0,
    errors: [],
  };

  try {
    if (!monthlyDB.db) {
      throw new Error("Monthly database connection not ready. Aborting report process.");
    }

    console.log(`\n📅 [Service] Triggering Report (${targetMonth} | Week ${weekNumber} | Source: ${triggerSource})`);
    const batches = await discoverActiveBatches();

    if (batches.length === 0) {
      throw new Error("No active student batch collections found in either VCET or Monthly database.");
    }

    for (const batchInfo of batches) {
      const batchYear = batchInfo.startYear;
      let distinctClasses = [];

      if (mongoose.connection?.readyState === 1) {
        const MainStudent = getStudentModel(batchYear);
        distinctClasses = await MainStudent.distinct("className");
      }
      if (distinctClasses.length === 0) {
        const MonthlyStudent = getStudentModel(batchYear, monthlyDB);
        distinctClasses = await MonthlyStudent.distinct("className");
      }

      if (batchYear < 2025) {
        distinctClasses = distinctClasses.filter((c) => c !== "D");
      }

      summary.batchesProcessed++;
      console.log(`📊 [Service] Processing Batch ${batchYear} Class(es): ${distinctClasses.sort().join(", ")}`);

      for (const className of distinctClasses.sort()) {
        try {
          console.log(`   - Processing Class ${className}...`);
          const classResult = await generateMonthlyReport(batchYear, className, targetMonth, weekNumber);
          summary.classesProcessed++;
          summary.totalStudents += classResult.count;
          summary.updated += classResult.updated;
          summary.failedStudents += classResult.failedStudents;
          summary.preserved += classResult.preserved;
        } catch (err) {
          summary.classesFailed++;
          summary.errors.push(`${batchYear}-${className}: ${err.message}`);
          console.error(`❌ [Service] Failed for Batch ${batchYear} Class ${className}:`, err.message);
        }
      }
    }

    const finalStatus =
      summary.classesFailed === 0
        ? summary.failedStudents > 0
          ? "partial"
          : "completed"
        : summary.classesProcessed > 0
          ? "partial"
          : "failed";

    await finishRunLog(runLog, {
      status: finalStatus,
      summary,
      errorMessage: summary.errors.length > 0 ? summary.errors.join(" | ") : null,
    });

    console.log(`✅ [Service] Report run finished (${finalStatus}):`, summary);
    return { status: finalStatus, targetMonth, weekNumber, ...summary };
  } catch (err) {
    await finishRunLog(runLog, { status: "failed", summary, errorMessage: err.message });
    console.error("❌ [Service] Error in report process:", err);
    throw err;
  } finally {
    activeJobs.delete(lockKey);
    if (dbLock.acquired) {
      await releaseJobLock(lockKey, dbLock.ownerId);
    }
  }
}

/**
 * Returns recent automation logs, email deliveries, active locks, and missed schedules.
 */
export async function getAutomationStatus() {
  const ist = getISTDateParts();
  let recentRuns = [];
  let recentEmails = [];
  let missedSchedules = [];

  if (monthlyDB?.readyState === 1) {
    const AutomationRun = getAutomationRunModel();
    const EmailDelivery = getEmailDeliveryModel();
    recentRuns = await AutomationRun.find().sort({ startedAt: -1 }).limit(25).lean();
    recentEmails = await EmailDelivery.find().sort({ updatedAt: -1 }).limit(30).lean();
    missedSchedules = detectMissedSchedules(new Date(), recentRuns);
  }

  let emailProvider = "brevo";
  try {
    emailProvider = resolveEmailProvider();
  } catch {
    emailProvider = "invalid";
  }

  return {
    istTime: ist,
    activeJobs: getActiveJobs(),
    scheduler: {
      primary: "github_actions",
      internalCronEnabled: process.env.ENABLE_INTERNAL_CRON === "true",
    },
    dbStatus: {
      vcetConnected: mongoose.connection?.readyState === 1,
      monthlyConnected: monthlyDB?.readyState === 1,
    },
    emailConfig: {
      provider: emailProvider,
      hasBrevoApiKey: Boolean(process.env.BREVO_API_KEY),
      hasEmailFrom: Boolean(process.env.EMAIL_FROM || process.env.EMAIL_USER),
      hasEmailUser: Boolean(process.env.EMAIL_USER),
      hasEmailPass: Boolean(process.env.EMAIL_PASS),
      hasReportRecipient: Boolean(process.env.REPORT_RECIPIENT),
      hasSmtpHost: Boolean(process.env.SMTP_HOST),
    },
    missedSchedules,
    recentRuns,
    recentEmails,
  };
}
