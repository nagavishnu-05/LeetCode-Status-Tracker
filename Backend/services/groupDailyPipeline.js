import {
  TrackingGroup,
  GroupMembership,
  GroupBaseline,
  GroupSnapshot,
} from "../models/TrackingGroup.js";
import {
  refreshGroupStats,
  buildDailyComparisonReport,
  buildPeriodKey,
} from "./groupTrackingService.js";
import { generateDailyComparisonExcel } from "./groupExcelService.js";
import { sendGroupReportEmail } from "./groupEmailService.js";
import { acquireJobLock, releaseJobLock } from "./lockService.js";

/**
 * End-to-end daily HCL report-to-email pipeline:
 * 1. Acquire atomic MongoDB execution lock.
 * 2. Capture today's canonical daily snapshot (skipping refresh if email-only retry).
 * 3. Refuse to email incomplete reports.
 * 4. Build Previous-Day vs Current-Day comparison report.
 * 5. Generate simplified Excel report (HCL_LeetCode_Report_DD-MM-YYYY.xlsx).
 * 6. Deliver automatically via Brevo HTTPS API to HCL_REPORT_RECIPIENT (duplicate-safe).
 * 7. Release execution lock.
 */
export async function runDailyCohortPipeline(
  slug = "hcl-2026",
  {
    periodKey = null,
    sendEmail = true,
    emailOnlyRetry = false,
    forceEmail = false,
    useDbLock = true,
    GroupModel = TrackingGroup,
    MembershipModel = GroupMembership,
    BaselineModel = GroupBaseline,
    SnapshotModel = GroupSnapshot,
    refreshFn = refreshGroupStats,
    excelFn = generateDailyComparisonExcel,
    emailFn = sendGroupReportEmail,
    now = new Date(),
  } = {}
) {
  const effectiveKey = periodKey || buildPeriodKey("daily", now);
  const lockKey = `daily_pipeline:${String(slug).toLowerCase()}:${effectiveKey}`;
  const dbLock = useDbLock ? await acquireJobLock(lockKey) : { acquired: false };

  if (useDbLock && !dbLock.acquired && dbLock.reason === "already_locked") {
    return { status: "skipped", reason: "already_locked", slug, periodKey: effectiveKey };
  }

  try {
    const group = await GroupModel.findOne({ slug: String(slug).toLowerCase() }).lean();
    if (!group) {
      const err = new Error(`Tracking group "${slug}" not found.`);
      err.code = "GROUP_NOT_FOUND";
      throw err;
    }

    let snapshotResult = null;
    if (!emailOnlyRetry) {
      snapshotResult = await refreshFn(slug, {
        periodType: "daily",
        periodKey: effectiveKey,
        useDbLock: false, // already locked at pipeline level
        now,
      });

      if (snapshotResult.status === "failed") {
        return {
          status: "failed",
          stage: "snapshot_capture",
          periodKey: effectiveKey,
          snapshotResult,
          emailResult: { status: "skipped", reason: "snapshot_failed" },
        };
      }
    }

    const members = await MembershipModel.find({
      groupId: group._id,
      membershipStatus: "active",
    })
      .sort({ displayName: 1 })
      .lean();
    const baselines = await BaselineModel.find({ groupId: group._id }).lean();
    const snapshots = await SnapshotModel.find({ groupId: group._id }).sort({ capturedAt: -1 }).lean();

    const comparison = buildDailyComparisonReport({
      members,
      snapshots,
      baselines,
      targetDateKey: effectiveKey,
      fallbackToLastAvailable: false,
    });

    // Refuse to send incomplete reports (any current student unavailable)
    const isComplete =
      comparison.totalMembers > 0 && comparison.totals.unavailableCurrentCount === 0;

    if (!sendEmail) {
      return {
        status: isComplete ? "completed" : "partial",
        periodKey: effectiveKey,
        snapshotResult,
        emailResult: { status: "skipped", reason: "email_disabled" },
      };
    }

    if (!isComplete && !forceEmail) {
      return {
        status: "partial",
        stage: "completeness_check",
        periodKey: effectiveKey,
        snapshotResult,
        emailResult: { status: "skipped", reason: "incomplete_report" },
      };
    }

    const excelBuffer = await excelFn({ group, comparison });
    const emailResult = await emailFn({
      group,
      excelBuffer,
      reportType: "daily",
      periodLabel: effectiveKey,
      summary: {
        membersWithBaseline: comparison.totalMembers - comparison.totals.unavailableCurrentCount,
        membersWithAvailableStats: comparison.totalMembers - comparison.totals.unavailableCurrentCount,
      },
      force: forceEmail,
    });

    return {
      status: emailResult.status === "accepted" || emailResult.status === "skipped" ? "completed" : "failed",
      periodKey: effectiveKey,
      snapshotResult,
      emailResult,
    };
  } finally {
    if (dbLock.acquired) {
      await releaseJobLock(lockKey, dbLock.ownerId);
    }
  }
}

/**
 * Checks if a placement company's email automation is enabled.
 * Preserves existing HCL email automation when `emailAutomation.enabled` is undefined
 * (legacy document before field existed), while requiring explicit opt-in for all new companies.
 */
export function isCompanyEmailEnabled(group) {
  if (!group || group.archived || group.active === false) return false;
  if (typeof group.emailAutomation?.enabled === "boolean") {
    return group.emailAutomation.enabled;
  }
  return String(group.slug || "").toLowerCase() === "hcl-2026";
}

/**
 * Fixed 4:00 PM IST scheduled job:
 * Captures and stores daily snapshots for ALL active, non-archived placement companies.
 * Does NOT send emails (email runs separately at 4:15 PM IST using these stored snapshots).
 */
export async function runScheduledPlacementCapture({
  periodKey = null,
  slugFilter = null,
  now = new Date(),
  GroupModel = TrackingGroup,
  pipelineFn = runDailyCohortPipeline,
  useDbLock = true,
} = {}) {
  const effectiveKey = periodKey || buildPeriodKey("daily", now);
  const lockKey = `scheduled_placement_capture:${effectiveKey}`;
  const dbLock = useDbLock ? await acquireJobLock(lockKey) : { acquired: false };

  if (useDbLock && !dbLock.acquired && dbLock.reason === "already_locked") {
    return { status: "skipped", reason: "already_locked", periodKey: effectiveKey, results: [] };
  }

  try {
    const query = { active: true, archived: { $ne: true } };
    if (slugFilter) query.slug = String(slugFilter).toLowerCase();
    const groups = await GroupModel.find(query).sort({ company: 1, name: 1 }).lean();

    const results = [];
    for (const g of groups) {
      const res = await pipelineFn(g.slug, {
        periodKey: effectiveKey,
        sendEmail: false,
        useDbLock,
        now,
      });
      results.push({ slug: g.slug, company: g.company, ...res });
    }

    const failedCount = results.filter((r) => r.status === "failed").length;
    const partialCount = results.filter((r) => r.status === "partial").length;
    const overallStatus =
      results.length === 0
        ? "completed"
        : failedCount === results.length
          ? "failed"
          : failedCount > 0 || partialCount > 0
            ? "partial"
            : "completed";

    return {
      status: overallStatus,
      job: "placement_capture",
      scheduledTimeIST: "16:00",
      periodKey: effectiveKey,
      executedAt: now.toISOString(),
      companiesProcessed: results.length,
      results,
    };
  } finally {
    if (dbLock.acquired) {
      await releaseJobLock(lockKey, dbLock.ownerId);
    }
  }
}

/**
 * Fixed 4:15 PM IST scheduled job:
 * Generates Excel reports and sends emails ONLY from the stored 4:00 PM IST snapshots
 * (never re-fetches live LeetCode stats when stored report is complete).
 * Respects per-company Pause/Resume (`emailAutomation.enabled`).
 */
export async function runScheduledPlacementEmail({
  periodKey = null,
  slugFilter = null,
  forceEmail = false,
  now = new Date(),
  GroupModel = TrackingGroup,
  pipelineFn = runDailyCohortPipeline,
  useDbLock = true,
} = {}) {
  const effectiveKey = periodKey || buildPeriodKey("daily", now);
  const lockKey = `scheduled_placement_email:${effectiveKey}`;
  const dbLock = useDbLock ? await acquireJobLock(lockKey) : { acquired: false };

  if (useDbLock && !dbLock.acquired && dbLock.reason === "already_locked") {
    return { status: "skipped", reason: "already_locked", periodKey: effectiveKey, results: [] };
  }

  try {
    const query = { active: true, archived: { $ne: true } };
    if (slugFilter) query.slug = String(slugFilter).toLowerCase();
    const groups = await GroupModel.find(query).sort({ company: 1, name: 1 }).lean();

    const results = [];
    for (const g of groups) {
      if (!isCompanyEmailEnabled(g)) {
        results.push({
          slug: g.slug,
          company: g.company,
          status: "skipped",
          reason: "email_automation_paused_or_disabled",
        });
        continue;
      }

      const res = await pipelineFn(g.slug, {
        periodKey: effectiveKey,
        sendEmail: true,
        emailOnlyRetry: true, // Strictly use stored 4:00 PM snapshot; do NOT re-fetch live stats
        forceEmail,
        useDbLock,
        now,
      });
      results.push({ slug: g.slug, company: g.company, ...res });
    }

    const failedCount = results.filter((r) => r.status === "failed").length;
    const partialCount = results.filter((r) => r.status === "partial").length;
    const overallStatus =
      failedCount > 0 ? (failedCount === results.length ? "failed" : "partial") : partialCount > 0 ? "partial" : "completed";

    return {
      status: overallStatus,
      job: "placement_email",
      scheduledTimeIST: "16:15",
      periodKey: effectiveKey,
      executedAt: now.toISOString(),
      companiesProcessed: results.length,
      results,
    };
  } finally {
    if (dbLock.acquired) {
      await releaseJobLock(lockKey, dbLock.ownerId);
    }
  }
}
