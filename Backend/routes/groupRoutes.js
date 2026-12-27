import express from "express";
import mongoose from "mongoose";
import { verifyAdminSecret, verifyGroupReadToken } from "../middleware/adminAuth.js";
import {
  TrackingGroup,
  GroupMembership,
  GroupBaseline,
  GroupSnapshot,
} from "../models/TrackingGroup.js";
import {
  listTrackingGroups,
  getTrackingGroupBySlug,
  createTrackingGroup,
  addGroupMembers,
  initializeGroupBaseline,
  refreshGroupStats,
  refreshMemberSnapshot,
  getLatestSnapshotsForGroup,
  buildCohortSummary,
  buildLeaderboard,
  buildCohortAnalytics,
  buildDailyComparisonReport,
  computeWindowProgress,
  filterSnapshotsByDateRange,
  buildPeriodKey,
} from "../services/groupTrackingService.js";
import { fetchLeetCodeStats } from "../services/reportService.js";
import { generateGroupExcelReport, generateDailyComparisonExcel } from "../services/groupExcelService.js";
import { sendGroupReportEmail } from "../services/groupEmailService.js";
import {
  runDailyCohortPipeline,
  runScheduledPlacementCapture,
  runScheduledPlacementEmail,
} from "../services/groupDailyPipeline.js";

const router = express.Router();

/**
 * Privacy gate for cohort read endpoints.
 * Until the owner explicitly approves public visibility (GROUPS_PUBLIC_READ="true"),
 * read endpoints require admin authentication in production/when configured.
 */
function verifyGroupReadAccess(req, res, next) {
  return verifyGroupReadToken(req, res, next);
}

/**
 * Strips internal DB refs, source classification ("existing"/"external"), and PII.
 */
function sanitizeMember(member) {
  return {
    id: member._id,
    displayName: member.displayName,
    leetcodeUsername: member.leetcodeUsername,
    leetcodeLink: member.leetcodeLink,
    membershipStatus: member.membershipStatus,
    baselineStatus: member.baselineStatus,
    joinedAt: member.joinedAt,
  };
}

async function loadGroupDataset(group, { startDate = null, endDate = null } = {}) {
  const members = await GroupMembership.find({
    groupId: group._id,
    membershipStatus: "active",
  })
    .sort({ displayName: 1 })
    .lean();
  const baselines = await GroupBaseline.find({ groupId: group._id }).lean();
  let snapshots = await GroupSnapshot.find({ groupId: group._id }).sort({ capturedAt: -1 }).lean();

  if (startDate || endDate) {
    snapshots = filterSnapshotsByDateRange(snapshots, startDate, endDate);
  }

  const snapsByMember = new Map();
  const latestByMember = new Map();
  for (const s of snapshots) {
    const id = String(s.memberId);
    if (!snapsByMember.has(id)) snapsByMember.set(id, []);
    snapsByMember.get(id).push(s);
    const prev = latestByMember.get(id);
    if (!prev || new Date(s.capturedAt) > new Date(prev.capturedAt)) {
      latestByMember.set(id, s);
    }
  }

  const latestSnaps = Array.from(latestByMember.values());
  return { members, baselines, snapshots, latestSnaps, snapsByMember };
}

// GET /api/groups/catalog — public metadata only (company dropdown options; zero student data/PII)
router.get("/catalog", async (req, res) => {
  try {
    const groups = await TrackingGroup.find({ active: true, archived: { $ne: true } })
      .select("name slug company")
      .sort({ company: 1, name: 1 })
      .lean();
    res.json({ groups });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch placement companies", error: err.message });
  }
});

// POST /api/groups/scheduled/capture — Fixed 4:00 PM IST daily snapshot capture (admin secret protected)
router.post("/scheduled/capture", verifyAdminSecret, async (req, res) => {
  try {
    const result = await runScheduledPlacementCapture({
      periodKey: req.body?.periodKey || null,
      slugFilter: req.body?.slug || null,
    });
    const status = result.status === "skipped" ? 409 : result.status === "failed" ? 500 : 200;
    res.status(status).json(result);
  } catch (err) {
    res.status(500).json({ message: "Scheduled placement capture failed", error: err.message });
  }
});

// POST /api/groups/scheduled/email — Fixed 4:15 PM IST email delivery from stored snapshots ONLY (admin secret protected)
router.post("/scheduled/email", verifyAdminSecret, async (req, res) => {
  try {
    const result = await runScheduledPlacementEmail({
      periodKey: req.body?.periodKey || null,
      slugFilter: req.body?.slug || null,
      forceEmail: Boolean(req.body?.forceEmail),
    });
    const status = result.status === "skipped" ? 409 : result.status === "failed" ? 500 : 200;
    res.status(status).json(result);
  } catch (err) {
    res.status(500).json({ message: "Scheduled placement email failed", error: err.message });
  }
});

// GET /api/groups — list tracking groups
router.get("/", verifyGroupReadAccess, async (req, res) => {
  try {
    const groups = await listTrackingGroups();
    res.json({ groups });
  } catch (err) {
    res.status(500).json({ message: "Failed to list tracking groups", error: err.message });
  }
});

// GET /api/groups/:slug — single tracking group details
router.get("/:slug", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });
    res.json(group);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch tracking group", error: err.message });
  }
});

// GET /api/groups/:slug/members — sanitized members with baseline & latest snapshot
router.get("/:slug/members", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const { members, baselines, latestSnaps } = await loadGroupDataset(group);
    const baselineMap = new Map(baselines.map((b) => [String(b.memberId), b]));
    const snapMap = new Map(latestSnaps.map((s) => [String(s.memberId), s]));

    const result = members.map((m) => ({
      ...sanitizeMember(m),
      baseline: baselineMap.get(String(m._id)) || null,
      latestSnapshot: snapMap.get(String(m._id)) || null,
    }));

    res.json({ groupSlug: group.slug, count: result.length, members: result });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch group members", error: err.message });
  }
});

// GET /api/groups/:slug/summary — cohort-level aggregate metrics
router.get("/:slug/summary", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const { members, baselines, latestSnaps } = await loadGroupDataset(group);
    const summary = buildCohortSummary(members, baselines, latestSnaps);
    res.json({ groupSlug: group.slug, name: group.name, company: group.company, ...summary });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch group summary", error: err.message });
  }
});

// GET /api/groups/:slug/leaderboard — ranked strictly by training progress since baseline
router.get("/:slug/leaderboard", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const { members, baselines, latestSnaps, snapsByMember } = await loadGroupDataset(group);
    const leaderboard = buildLeaderboard(members, baselines, latestSnaps, snapsByMember);
    res.json({ groupSlug: group.slug, count: leaderboard.length, leaderboard });
  } catch (err) {
    res.status(500).json({ message: "Failed to build leaderboard", error: err.message });
  }
});

// GET /api/groups/:slug/analytics — cohort difficulty distribution & historical trend
router.get("/:slug/analytics", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const { members, baselines, snapshots } = await loadGroupDataset(group, {
      startDate: req.query.startDate || null,
      endDate: req.query.endDate || null,
    });
    const analytics = buildCohortAnalytics(members, baselines, snapshots);
    res.json({ groupSlug: group.slug, ...analytics });
  } catch (err) {
    res.status(500).json({ message: "Failed to build cohort analytics", error: err.message });
  }
});

// GET /api/groups/:slug/history — historical cohort snapshots
router.get("/:slug/history", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const limit = Math.min(Number(req.query.limit) || 200, 1000);
    const filter = { groupId: group._id };
    if (req.query.periodType) filter.periodType = String(req.query.periodType);

    let snapshots = await GroupSnapshot.find(filter).sort({ capturedAt: -1 }).limit(limit).lean();
    if (req.query.startDate || req.query.endDate) {
      snapshots = filterSnapshotsByDateRange(snapshots, req.query.startDate, req.query.endDate);
    }

    res.json({ groupSlug: group.slug, count: snapshots.length, snapshots });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch group history", error: err.message });
  }
});

// GET /api/groups/:slug/members/:memberId/history — member history + daily/weekly/monthly deltas
router.get("/:slug/members/:memberId/history", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    if (!mongoose.Types.ObjectId.isValid(req.params.memberId)) {
      return res.status(400).json({ message: "Invalid memberId" });
    }

    const member = await GroupMembership.findOne({
      _id: req.params.memberId,
      groupId: group._id,
    }).lean();
    if (!member) return res.status(404).json({ message: "Member not found in group" });

    const baseline = await GroupBaseline.findOne({ groupId: group._id, memberId: member._id }).lean();
    const snapshots = await GroupSnapshot.find({ groupId: group._id, memberId: member._id })
      .sort({ capturedAt: -1 })
      .lean();

    res.json({
      groupSlug: group.slug,
      member: sanitizeMember(member),
      baseline,
      progress: {
        daily: computeWindowProgress(snapshots, 1),
        weekly: computeWindowProgress(snapshots, 7),
        monthly: computeWindowProgress(snapshots, 30),
      },
      snapshots,
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch member history", error: err.message });
  }
});

// GET /api/groups/:slug/daily-report — Previous-Day vs Current-Day comparison report
// Query params: ?date=YYYY-MM-DD&fallback=true|false&live=true|false (live never overwrites historical snapshots)
router.get("/:slug/daily-report", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const { members, baselines, snapshots } = await loadGroupDataset(group);
    const targetDateKey = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || "") ? req.query.date : null;
    const fallbackToLastAvailable = req.query.fallback === "true";
    const wantLive = req.query.live === "true";

    let liveStatsByMember = null;
    if (wantLive) {
      liveStatsByMember = new Map();
      const batchSize = 5;
      for (let i = 0; i < members.length; i += batchSize) {
        const batch = members.slice(i, i + batchSize);
        await Promise.all(
          batch.map(async (m) => {
            const result = await fetchLeetCodeStats(m.leetcodeLink || m.leetcodeUsername);
            liveStatsByMember.set(String(m._id), {
              ...result,
              capturedAt: new Date().toISOString(),
            });
          })
        );
      }
    }

    const comparison = buildDailyComparisonReport({
      members,
      snapshots,
      baselines,
      targetDateKey,
      fallbackToLastAvailable,
      liveStatsByMember,
    });

    res.json({
      groupSlug: group.slug,
      company: group.company,
      name: group.name,
      ...comparison,
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to build daily comparison report", error: err.message });
  }
});

// GET /api/groups/:slug/daily-report/export — Download Simplified HCL LeetCode Report (.xlsx)
router.get("/:slug/daily-report/export", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const { members, baselines, snapshots } = await loadGroupDataset(group);
    const targetDateKey = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || "") ? req.query.date : null;
    const fallbackToLastAvailable = req.query.fallback === "true";
    const wantLive = req.query.live === "true";

    let liveStatsByMember = null;
    if (wantLive) {
      liveStatsByMember = new Map();
      const batchSize = 5;
      for (let i = 0; i < members.length; i += batchSize) {
        const batch = members.slice(i, i + batchSize);
        await Promise.all(
          batch.map(async (m) => {
            const result = await fetchLeetCodeStats(m.leetcodeLink || m.leetcodeUsername);
            liveStatsByMember.set(String(m._id), {
              ...result,
              capturedAt: new Date().toISOString(),
            });
          })
        );
      }
    }

    const comparison = buildDailyComparisonReport({
      members,
      snapshots,
      baselines,
      targetDateKey,
      fallbackToLastAvailable,
      liveStatsByMember,
    });

    const buffer = await generateDailyComparisonExcel({ group, comparison });
    const [y, m, d] = (comparison.reportingDate || "").split("-");
    const ddmmyyyy = y && m && d ? `${d}-${m}-${y}` : comparison.reportingDate;
    const fileName = `${(group.company || "HCL").toUpperCase()}_LeetCode_Report_${ddmmyyyy}.xlsx`;
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).json({ message: "Failed to export daily Excel report", error: err.message });
  }
});

// POST /api/groups/:slug/daily-run — Automated daily snapshot -> Excel -> email pipeline (admin protected)
router.post("/:slug/daily-run", verifyAdminSecret, async (req, res) => {
  try {
    const result = await runDailyCohortPipeline(req.params.slug, {
      periodKey: req.body?.periodKey || null,
      sendEmail: req.body?.sendEmail !== false,
      emailOnlyRetry: Boolean(req.body?.emailOnlyRetry),
      forceEmail: Boolean(req.body?.forceEmail),
    });
    const status = result.status === "skipped" ? 409 : result.status === "failed" ? 500 : 200;
    res.status(status).json(result);
  } catch (err) {
    const status = err.code === "GROUP_NOT_FOUND" ? 404 : 500;
    res.status(status).json({ message: err.message });
  }
});

// GET /api/groups/:slug/report — download Excel report (daily|weekly|monthly|cohort|custom)
router.get("/:slug/report", verifyGroupReadAccess, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const reportType = ["daily", "weekly", "monthly", "cohort", "custom"].includes(req.query.type)
      ? req.query.type
      : "cohort";
    const startDate = req.query.startDate || null;
    const endDate = req.query.endDate || null;
    const periodLabel =
      reportType === "custom" && (startDate || endDate)
        ? `${startDate || "Start"} to ${endDate || "Latest"}`
        : buildPeriodKey(reportType === "cohort" ? "daily" : reportType);

    const { members, baselines, latestSnaps, snapsByMember } = await loadGroupDataset(group, {
      startDate,
      endDate,
    });
    const summary = buildCohortSummary(members, baselines, latestSnaps);
    const leaderboard = buildLeaderboard(members, baselines, latestSnaps, snapsByMember);

    const buffer = await generateGroupExcelReport({
      group,
      leaderboard,
      summary,
      reportType,
      periodLabel,
    });

    const fileName = `${group.slug}_${reportType}_report_${periodLabel.replace(/[^a-zA-Z0-9-_]/g, "_")}.xlsx`;
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).json({ message: "Failed to generate Excel report", error: err.message });
  }
});

// POST /api/groups — create a new tracking group (admin protected)
router.post("/", verifyAdminSecret, async (req, res) => {
  try {
    const group = await createTrackingGroup(req.body || {});
    res.status(201).json(group);
  } catch (err) {
    const status = err.code === "DUPLICATE_GROUP" ? 409 : 400;
    res.status(status).json({ message: err.message });
  }
});

// POST /api/groups/:slug/members — add members idempotently (admin protected)
router.post("/:slug/members", verifyAdminSecret, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const members = Array.isArray(req.body?.members) ? req.body.members : [];
    if (members.length === 0) {
      return res.status(400).json({ message: "members array is required." });
    }

    const result = await addGroupMembers(group._id, members);
    res.status(201).json(result);
  } catch (err) {
    res.status(500).json({ message: "Failed to add group members", error: err.message });
  }
});

// POST /api/groups/:slug/baseline — initialize immutable baselines (admin protected)
router.post("/:slug/baseline", verifyAdminSecret, async (req, res) => {
  try {
    const result = await initializeGroupBaseline(req.params.slug);
    res.json(result);
  } catch (err) {
    const status = err.code === "GROUP_NOT_FOUND" ? 404 : 500;
    res.status(status).json({ message: err.message });
  }
});

// POST /api/groups/:slug/refresh — refresh full cohort stats (admin protected)
router.post("/:slug/refresh", verifyAdminSecret, async (req, res) => {
  try {
    const periodType = req.body?.periodType || "daily";
    const periodKey = req.body?.periodKey || null;
    const result = await refreshGroupStats(req.params.slug, { periodType, periodKey });
    const status = result.status === "skipped" ? 409 : 200;
    res.status(status).json(result);
  } catch (err) {
    const status = err.code === "GROUP_NOT_FOUND" ? 404 : 500;
    res.status(status).json({ message: err.message });
  }
});

// POST /api/groups/:slug/members/:memberId/refresh — refresh individual student (admin protected)
router.post("/:slug/members/:memberId/refresh", verifyAdminSecret, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    if (!mongoose.Types.ObjectId.isValid(req.params.memberId)) {
      return res.status(400).json({ message: "Invalid memberId" });
    }
    const member = await GroupMembership.findOne({ _id: req.params.memberId, groupId: group._id }).lean();
    if (!member) return res.status(404).json({ message: "Member not found" });

    const periodType = req.body?.periodType || "manual";
    const result = await refreshMemberSnapshot({ groupId: group._id, member, periodType });
    res.json(result);
  } catch (err) {
    res.status(500).json({ message: "Failed to refresh member stats", error: err.message });
  }
});

// POST /api/groups/:slug/email — send cohort report email via Brevo (admin protected, manual only)
router.post("/:slug/email", verifyAdminSecret, async (req, res) => {
  try {
    const group = await getTrackingGroupBySlug(req.params.slug);
    if (!group) return res.status(404).json({ message: "Tracking group not found" });

    const reportType = ["daily", "weekly", "monthly", "cohort"].includes(req.body?.reportType)
      ? req.body.reportType
      : "weekly";
    const force = Boolean(req.body?.force);
    const periodLabel = req.body?.periodLabel || buildPeriodKey(reportType === "cohort" ? "daily" : reportType);

    const { members, baselines, latestSnaps, snapsByMember } = await loadGroupDataset(group);
    const summary = buildCohortSummary(members, baselines, latestSnaps);
    const leaderboard = buildLeaderboard(members, baselines, latestSnaps, snapsByMember);

    const excelBuffer = await generateGroupExcelReport({
      group,
      leaderboard,
      summary,
      reportType,
      periodLabel,
    });

    const result = await sendGroupReportEmail({
      group,
      excelBuffer,
      reportType,
      periodLabel,
      summary,
      force,
    });

    res.status(result.status === "skipped" ? 409 : 200).json(result);
  } catch (err) {
    res.status(500).json({ message: "Failed to send cohort email report", error: err.message });
  }
});

// PATCH /api/groups/:slug/schedule — update cohort schedule config (admin protected)
router.patch("/:slug/schedule", verifyAdminSecret, async (req, res) => {
  try {
    const allowedFreq = ["manual", "daily", "weekly", "monthly"];
    const updates = {};
    if (req.body?.frequency && allowedFreq.includes(req.body.frequency)) {
      updates["scheduleConfig.frequency"] = req.body.frequency;
    }
    if (typeof req.body?.hourIST === "number" && req.body.hourIST >= 0 && req.body.hourIST <= 23) {
      updates["scheduleConfig.hourIST"] = req.body.hourIST;
    }
    if (typeof req.body?.enabled === "boolean") {
      updates["scheduleConfig.enabled"] = req.body.enabled;
    }

    const updated = await TrackingGroup.findOneAndUpdate(
      { slug: String(req.params.slug).toLowerCase() },
      { $set: updates },
      { new: true }
    ).lean();

    if (!updated) return res.status(404).json({ message: "Tracking group not found" });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: "Failed to update schedule configuration", error: err.message });
  }
});

export default router;
