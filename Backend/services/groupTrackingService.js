import mongoose from "mongoose";
import {
  TrackingGroup,
  GroupMembership,
  GroupBaseline,
  GroupSnapshot,
} from "../models/TrackingGroup.js";
import { fetchLeetCodeStats } from "./reportService.js";
import { acquireJobLock, releaseJobLock } from "./lockService.js";
import { getISTDateParts } from "../utils/dateUtils.js";
import { compareRollNoNatural } from "../utils/sortUtils.js";

/**
 * Normalizes a LeetCode URL or raw username to lowercase trimmed username.
 */
export function normalizeLeetCodeUsername(input) {
  if (!input || typeof input !== "string") return "";
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (trimmed.includes("leetcode.com")) {
    const clean = trimmed.split("?")[0].split("#")[0].replace(/\/+$/, "");
    const parts = clean.split("/").filter(Boolean);
    return (parts.pop() || "").toLowerCase();
  }
  return trimmed.replace(/^@/, "").toLowerCase();
}

/**
 * Normalizes a full LeetCode profile URL for comparison.
 */
export function normalizeProfileUrl(input) {
  const username = normalizeLeetCodeUsername(input);
  return username ? `https://leetcode.com/u/${username}/` : "";
}

function normalizeName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Generates an IST-based idempotent periodKey for daily/weekly/monthly/manual snapshots.
 */
export function buildPeriodKey(periodType = "daily", date = new Date()) {
  const ist = getISTDateParts(date);
  const mm = String(ist.monthIndex + 1).padStart(2, "0");
  const dd = String(ist.day).padStart(2, "0");
  const hh = String(ist.hour).padStart(2, "0");
  const min = String(ist.minute).padStart(2, "0");

  if (periodType === "monthly") return `${ist.year}-${mm}`;
  if (periodType === "weekly") {
    const weekOfYear = Math.ceil((ist.day + 6) / 7);
    return `${ist.year}-${mm}-W${weekOfYear}`;
  }
  if (periodType === "manual") return `${ist.year}-${mm}-${dd}T${hh}:${min}`;
  return `${ist.year}-${mm}-${dd}`; // daily
}

/**
 * Reconciles a cohort roster against existing academic students WITHOUT mutating records.
 * Priority:
 * 1. Normalized LeetCode username
 * 2. Normalized LeetCode profile URL
 * 3. Register number / roll number (if provided)
 * 4. Normalized student name (flagged for verification if unmatched by username)
 *
 * Ambiguous matches are never auto-merged.
 */
export function reconcileRosterWithAcademicStudents(roster, existingStudents = []) {
  const normalizedExisting = existingStudents.map((s) => ({
    batchYear: s.batchYear,
    rollNo: s.rollNo,
    registerNo: s.registerNo || null,
    className: s.className || null,
    name: s.name,
    leetcodeLink: s.leetcodeLink || null,
    normUser: normalizeLeetCodeUsername(s.leetcodeLink),
    normUrl: normalizeProfileUrl(s.leetcodeLink),
    normName: normalizeName(s.name),
  }));

  const seenUsernames = new Set();
  const duplicateUsernames = [];
  const matched = [];
  const unmatched = [];
  const ambiguous = [];

  for (const entry of roster) {
    const username = normalizeLeetCodeUsername(entry.leetcodeLink || entry.leetcodeUsername);
    const url = normalizeProfileUrl(entry.leetcodeLink || username);
    const entryNameNorm = normalizeName(entry.name);

    if (username && seenUsernames.has(username)) {
      duplicateUsernames.push({ name: entry.name, leetcodeUsername: username });
      continue;
    }
    if (username) seenUsernames.add(username);

    // 1. Match by normalized LeetCode username
    let candidates = username
      ? normalizedExisting.filter((s) => s.normUser && s.normUser === username)
      : [];
    let matchedBy = "username";

    // 2. Match by normalized profile URL
    if (candidates.length === 0 && url) {
      candidates = normalizedExisting.filter((s) => s.normUrl && s.normUrl === url);
      matchedBy = "profile_url";
    }

    // 3. Match by registerNo or rollNo if explicitly provided
    if (candidates.length === 0 && entry.registerNo) {
      candidates = normalizedExisting.filter(
        (s) => s.registerNo && s.registerNo.toLowerCase() === String(entry.registerNo).toLowerCase()
      );
      matchedBy = "register_no";
    }
    if (candidates.length === 0 && entry.rollNo) {
      candidates = normalizedExisting.filter(
        (s) => s.rollNo && s.rollNo.toLowerCase() === String(entry.rollNo).toLowerCase()
      );
      matchedBy = "roll_no";
    }

    // 4. Secondary check by normalized name
    if (candidates.length === 0 && entryNameNorm) {
      candidates = normalizedExisting.filter((s) => s.normName && s.normName === entryNameNorm);
      matchedBy = "name";
    }

    if (candidates.length === 1) {
      const m = candidates[0];
      // Name matches without username match are treated as ambiguous for human review
      if (matchedBy === "name") {
        ambiguous.push({
          entry,
          leetcodeUsername: username,
          leetcodeLink: entry.leetcodeLink || url,
          reason: "name_only_match_requires_review",
          candidates: [
            { batchYear: m.batchYear, rollNo: m.rollNo, className: m.className, name: m.name },
          ],
        });
      } else {
        matched.push({
          entry,
          leetcodeUsername: username,
          leetcodeLink: entry.leetcodeLink || url,
          source: "existing",
          matchedBy,
          nameVerified: m.normName === entryNameNorm,
          studentRef: {
            batchYear: m.batchYear,
            rollNo: m.rollNo,
            className: m.className,
          },
          matchedName: m.name,
        });
      }
    } else if (candidates.length > 1) {
      ambiguous.push({
        entry,
        leetcodeUsername: username,
        leetcodeLink: entry.leetcodeLink || url,
        reason: `multiple_${matchedBy}_matches`,
        candidates: candidates.map((m) => ({
          batchYear: m.batchYear,
          rollNo: m.rollNo,
          className: m.className,
          name: m.name,
        })),
      });
    } else {
      unmatched.push({
        entry,
        leetcodeUsername: username,
        leetcodeLink: entry.leetcodeLink || url,
        source: "external",
        matchedBy: "none",
      });
    }
  }

  return {
    totalInput: roster.length,
    matched,
    unmatched,
    ambiguous,
    duplicateUsernames,
  };
}

/**
 * Computes Easy/Medium/Hard/Total deltas and flags unexpected negative changes.
 * Never silently clamps negative values to zero.
 */
export function computeDeltas(currentStats, baselineStats = null, previousStats = null) {
  const emptyDelta = { easy: null, medium: null, hard: null, total: null };
  if (!currentStats || typeof currentStats.total !== "number") {
    return {
      deltaFromBaseline: emptyDelta,
      deltaFromPrevious: emptyDelta,
      hasNegativeDelta: false,
    };
  }

  const calc = (base) => {
    if (!base || typeof base.total !== "number") return emptyDelta;
    return {
      easy: currentStats.easy - base.easy,
      medium: currentStats.medium - base.medium,
      hard: currentStats.hard - base.hard,
      total: currentStats.total - base.total,
    };
  };

  const deltaFromBaseline = calc(baselineStats);
  const deltaFromPrevious = calc(previousStats);

  const hasNegative = (d) =>
    [d.easy, d.medium, d.hard, d.total].some((v) => typeof v === "number" && v < 0);

  return {
    deltaFromBaseline,
    deltaFromPrevious,
    hasNegativeDelta: hasNegative(deltaFromBaseline) || hasNegative(deltaFromPrevious),
  };
}

/**
 * Computes net progress within a rolling window (1d, 7d, 30d) from valid chronological snapshots.
 */
export function computeWindowProgress(snapshots, windowDays, now = new Date()) {
  const valid = (snapshots || [])
    .filter((s) => s && s.availabilityStatus === "available" && typeof s.total === "number")
    .sort((a, b) => new Date(a.capturedAt).getTime() - new Date(b.capturedAt).getTime());

  if (valid.length === 0) {
    return { easy: null, medium: null, hard: null, total: null, hasData: false };
  }

  const latest = valid[valid.length - 1];
  const cutoff = now.getTime() - windowDays * 24 * 60 * 60 * 1000;

  // Find the earliest snapshot at or after cutoff, or the last snapshot strictly before cutoff
  const prior = valid.filter((s) => new Date(s.capturedAt).getTime() <= cutoff);
  const anchor = prior.length > 0 ? prior[prior.length - 1] : valid[0];

  if (anchor === latest && valid.length === 1) {
    return { easy: 0, medium: 0, hard: 0, total: 0, hasData: true };
  }

  return {
    easy: latest.easy - anchor.easy,
    medium: latest.medium - anchor.medium,
    hard: latest.hard - anchor.hard,
    total: latest.total - anchor.total,
    hasData: true,
  };
}

/**
 * Computes cohort-level aggregate summary statistics (lifetime + HCL baseline delta).
 */
export function buildCohortSummary(members, baselines = [], latestSnapshots = []) {
  const baselineByMember = new Map(baselines.map((b) => [String(b.memberId), b]));
  const snapByMember = new Map(latestSnapshots.map((s) => [String(s.memberId), s]));

  let membersWithBaseline = 0;
  let membersPendingBaseline = 0;
  let membersWithAvailableStats = 0;
  let membersUnavailable = 0;
  let activeMembers = 0;
  let totalLifetime = { easy: 0, medium: 0, hard: 0, total: 0 };
  let totalImprovement = { easy: 0, medium: 0, hard: 0, total: 0 };
  let lastSyncedAt = null;
  let negativeDeltaCount = 0;
  let comparableCount = 0;

  for (const m of members) {
    if (m.membershipStatus !== "removed" && m.membershipStatus !== "inactive") {
      activeMembers++;
    }
    const id = String(m._id);
    const baseline = baselineByMember.get(id);
    const snap = snapByMember.get(id);

    if (baseline?.availabilityStatus === "available") {
      membersWithBaseline++;
    } else {
      membersPendingBaseline++;
    }

    if (snap?.availabilityStatus === "available") {
      membersWithAvailableStats++;
      totalLifetime.easy += snap.easy ?? 0;
      totalLifetime.medium += snap.medium ?? 0;
      totalLifetime.hard += snap.hard ?? 0;
      totalLifetime.total += snap.total ?? 0;

      if (snap.capturedAt && (!lastSyncedAt || new Date(snap.capturedAt) > new Date(lastSyncedAt))) {
        lastSyncedAt = snap.capturedAt;
      }
      if (snap.hasNegativeDelta) negativeDeltaCount++;
      if (baseline?.availabilityStatus === "available" && snap.deltaFromBaseline?.total !== null) {
        comparableCount++;
        totalImprovement.easy += snap.deltaFromBaseline.easy ?? 0;
        totalImprovement.medium += snap.deltaFromBaseline.medium ?? 0;
        totalImprovement.hard += snap.deltaFromBaseline.hard ?? 0;
        totalImprovement.total += snap.deltaFromBaseline.total ?? 0;
      }
    } else if (snap?.availabilityStatus === "unavailable" || baseline?.availabilityStatus === "unavailable") {
      membersUnavailable++;
    }
  }

  const averageImprovement =
    comparableCount > 0
      ? {
          easy: Number((totalImprovement.easy / comparableCount).toFixed(2)),
          medium: Number((totalImprovement.medium / comparableCount).toFixed(2)),
          hard: Number((totalImprovement.hard / comparableCount).toFixed(2)),
          total: Number((totalImprovement.total / comparableCount).toFixed(2)),
        }
      : { easy: 0, medium: 0, hard: 0, total: 0 };

  return {
    totalMembers: members.length,
    activeMembers,
    membersWithBaseline,
    membersPendingBaseline,
    membersWithAvailableStats,
    membersUnavailable,
    negativeDeltaCount,
    totalLifetime,
    totalImprovement,
    difficultyImprovement: { ...totalImprovement },
    averageImprovement,
    lastSyncedAt,
  };
}

/**
 * Builds a deterministic cohort leaderboard ranked strictly by training progress (deltaFromBaseline.total).
 * Uses standard competition ranking for ties (1, 1, 3).
 * Omits internal membership classification ("existing"/"external") from output.
 */
export function buildLeaderboard(members, baselines = [], latestSnapshots = [], snapshotsByMember = null) {
  const baselineByMember = new Map(baselines.map((b) => [String(b.memberId), b]));
  const snapByMember = new Map(latestSnapshots.map((s) => [String(s.memberId), s]));

  const rows = members.map((m) => {
    const id = String(m._id);
    const baseline = baselineByMember.get(id) || null;
    const snap = snapByMember.get(id) || null;
    const memberHistory = snapshotsByMember ? snapshotsByMember.get(id) || [] : [];
    const progressTotal =
      baseline?.availabilityStatus === "available" &&
      snap?.availabilityStatus === "available" &&
      typeof snap.deltaFromBaseline?.total === "number"
        ? snap.deltaFromBaseline.total
        : null;

    return {
      memberId: m._id,
      rollNo: m.studentRef?.rollNo || null,
      displayName: m.displayName,
      leetcodeUsername: m.leetcodeUsername,
      leetcodeLink: m.leetcodeLink,
      baseline: baseline
        ? {
            easy: baseline.easy,
            medium: baseline.medium,
            hard: baseline.hard,
            total: baseline.total,
            capturedAt: baseline.capturedAt,
            availabilityStatus: baseline.availabilityStatus,
          }
        : null,
      current: snap
        ? {
            easy: snap.easy,
            medium: snap.medium,
            hard: snap.hard,
            total: snap.total,
            capturedAt: snap.capturedAt,
            availabilityStatus: snap.availabilityStatus,
          }
        : null,
      progress: snap?.deltaFromBaseline || { easy: null, medium: null, hard: null, total: null },
      dailyProgress: memberHistory.length > 0 ? computeWindowProgress(memberHistory, 1) : { easy: null, medium: null, hard: null, total: null, hasData: false },
      weeklyProgress: memberHistory.length > 0 ? computeWindowProgress(memberHistory, 7) : { easy: null, medium: null, hard: null, total: null, hasData: false },
      monthlyProgress: memberHistory.length > 0 ? computeWindowProgress(memberHistory, 30) : { easy: null, medium: null, hard: null, total: null, hasData: false },
      lastSyncedAt: snap?.availabilityStatus === "available" ? snap.capturedAt : null,
      hasNegativeDelta: Boolean(snap?.hasNegativeDelta),
      progressTotal,
    };
  });

  rows.sort((a, b) => {
    if (a.progressTotal === null && b.progressTotal === null) {
      return a.displayName.localeCompare(b.displayName);
    }
    if (a.progressTotal === null) return 1;
    if (b.progressTotal === null) return -1;
    if (b.progressTotal !== a.progressTotal) return b.progressTotal - a.progressTotal;
    if ((b.current?.total ?? 0) !== (a.current?.total ?? 0)) {
      return (b.current?.total ?? 0) - (a.current?.total ?? 0);
    }
    return a.displayName.localeCompare(b.displayName);
  });

  // Standard competition ranking (1, 1, 3) for equal progressTotal
  let lastProgress = null;
  let lastRank = 0;
  return rows.map((row, idx) => {
    if (row.progressTotal === null) {
      return { rank: null, ...row };
    }
    if (lastProgress === null || row.progressTotal !== lastProgress) {
      lastRank = idx + 1;
      lastProgress = row.progressTotal;
    }
    return { rank: lastRank, ...row };
  });
}

/**
 * Filters snapshots inclusively by startDate/endDate (YYYY-MM-DD or Date).
 */
export function filterSnapshotsByDateRange(snapshots = [], startDate = null, endDate = null) {
  const startMs = startDate ? new Date(startDate).setHours(0, 0, 0, 0) : null;
  const endMs = endDate ? new Date(endDate).setHours(23, 59, 59, 999) : null;
  return snapshots.filter((s) => {
    if (!s?.capturedAt) return false;
    const ms = new Date(s.capturedAt).getTime();
    if (startMs !== null && ms < startMs) return false;
    if (endMs !== null && ms > endMs) return false;
    return true;
  });
}

/**
 * Builds cohort-level analytics from real historical snapshots (never fabricates points).
 */
export function buildCohortAnalytics(members = [], baselines = [], allSnapshots = []) {
  const validSnaps = allSnapshots.filter(
    (s) => s && s.availabilityStatus === "available" && typeof s.total === "number"
  );

  // Group latest snapshot per member per IST date (YYYY-MM-DD)
  const byDateMember = new Map();
  for (const s of validSnaps) {
    const ist = getISTDateParts(new Date(s.capturedAt));
    const dateKey = `${ist.year}-${String(ist.monthIndex + 1).padStart(2, "0")}-${String(ist.day).padStart(2, "0")}`;
    const mapKey = `${dateKey}::${String(s.memberId)}`;
    const prev = byDateMember.get(mapKey);
    if (!prev || new Date(s.capturedAt) > new Date(prev.capturedAt)) {
      byDateMember.set(mapKey, { dateKey, ...s });
    }
  }

  const dateBuckets = new Map();
  for (const entry of byDateMember.values()) {
    if (!dateBuckets.has(entry.dateKey)) {
      dateBuckets.set(entry.dateKey, {
        date: entry.dateKey,
        easy: 0,
        medium: 0,
        hard: 0,
        total: 0,
        improvementTotal: 0,
        memberCount: 0,
      });
    }
    const b = dateBuckets.get(entry.dateKey);
    b.easy += entry.easy ?? 0;
    b.medium += entry.medium ?? 0;
    b.hard += entry.hard ?? 0;
    b.total += entry.total ?? 0;
    b.improvementTotal += entry.deltaFromBaseline?.total ?? 0;
    b.memberCount++;
  }

  const trendSeries = Array.from(dateBuckets.values()).sort((a, b) => a.date.localeCompare(b.date));

  const latestByMember = new Map();
  const snapsByMember = new Map();
  for (const s of validSnaps) {
    const id = String(s.memberId);
    if (!snapsByMember.has(id)) snapsByMember.set(id, []);
    snapsByMember.get(id).push(s);
    const prev = latestByMember.get(id);
    if (!prev || new Date(s.capturedAt) > new Date(prev.capturedAt)) {
      latestByMember.set(id, s);
    }
  }

  const latestSnaps = Array.from(latestByMember.values());
  const summary = buildCohortSummary(members, baselines, latestSnaps);
  const leaderboard = buildLeaderboard(members, baselines, latestSnaps, snapsByMember);
  const topPerformers = leaderboard.filter((r) => r.progressTotal !== null).slice(0, 5);

  return {
    summary,
    difficultyDistribution: {
      lifetime: summary.totalLifetime,
      improvement: summary.totalImprovement,
    },
    trendSeries,
    topPerformers,
    hasHistoricalTrend: trendSeries.length >= 2,
  };
}

/**
 * Subtracts 1 calendar day from a YYYY-MM-DD date key accurately across
 * month-end, leap-year, and year-end boundaries (e.g. 2027-01-01 -> 2026-12-31).
 */
export function getPreviousISTDateKey(dateKey) {
  const [y, m, d] = String(dateKey).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Calculates calendar day gap between two YYYY-MM-DD keys (curr - prev).
 */
export function getDateKeyGapDays(prevKey, currKey) {
  if (!prevKey || !currKey) return null;
  const [py, pm, pd] = prevKey.split("-").map(Number);
  const [cy, cm, cd] = currKey.split("-").map(Number);
  const diffMs = Date.UTC(cy, cm - 1, cd) - Date.UTC(py, pm - 1, pd);
  return Math.round(diffMs / (24 * 60 * 60 * 1000));
}

/**
 * Converts a snapshot's capturedAt timestamp into its IST YYYY-MM-DD key.
 */
export function getSnapshotISTDateKey(snapshot) {
  if (snapshot?.periodType === "daily" && /^\d{4}-\d{2}-\d{2}$/.test(snapshot?.periodKey || "")) {
    return snapshot.periodKey;
  }
  if (!snapshot?.capturedAt) return null;
  const ist = getISTDateParts(new Date(snapshot.capturedAt));
  return `${ist.year}-${String(ist.monthIndex + 1).padStart(2, "0")}-${String(ist.day).padStart(2, "0")}`;
}

/**
 * Builds the primary HCL Previous-Day vs Current-Day comparison report.
 * - Never substitutes the initial baseline silently when previous day is missing.
 * - Never fabricates zero improvement when data is unavailable.
 * - Supports optional liveStatsByMember (read-only preview without modifying snapshots).
 */
export function buildDailyComparisonReport({
  members = [],
  snapshots = [],
  baselines = [],
  targetDateKey = null,
  fallbackToLastAvailable = false,
  liveStatsByMember = null,
} = {}) {
  const baselineByMember = new Map(baselines.map((b) => [String(b.memberId), b]));

  // Collect canonical snapshot per (memberId, dateKey) — prefer periodType === "daily"
  const byMemberDate = new Map();
  const availableDateSet = new Set();

  for (const s of snapshots) {
    const dateKey = getSnapshotISTDateKey(s);
    if (!dateKey) continue;
    availableDateSet.add(dateKey);
    const id = String(s.memberId);
    if (!byMemberDate.has(id)) byMemberDate.set(id, new Map());
    const memberDates = byMemberDate.get(id);
    const existing = memberDates.get(dateKey);
    if (
      !existing ||
      (s.periodType === "daily" && existing.periodType !== "daily") ||
      (s.periodType === existing.periodType && new Date(s.capturedAt) > new Date(existing.capturedAt))
    ) {
      memberDates.set(dateKey, { ...s, dateKey });
    }
  }

  const availableDates = Array.from(availableDateSet).sort((a, b) => b.localeCompare(a));
  const effectiveDateKey =
    targetDateKey || (availableDates.length > 0 ? availableDates[0] : buildPeriodKey("daily"));
  const expectedPrevDateKey = getPreviousISTDateKey(effectiveDateKey);

  const cohortTotals = {
    previous: { easy: 0, medium: 0, hard: 0, total: 0 },
    current: { easy: 0, medium: 0, hard: 0, total: 0 },
    improvement: { easy: 0, medium: 0, hard: 0, total: 0 },
    comparableCount: 0,
    missingPreviousCount: 0,
    unavailableCurrentCount: 0,
    negativeDeltaCount: 0,
  };

  const rows = members.map((m) => {
    const id = String(m._id);
    const memberDates = byMemberDate.get(id) || new Map();
    const baseline = baselineByMember.get(id) || null;

    // Determine current record (live preview or stored snapshot for effectiveDateKey)
    let currentSnap = null;
    let isLive = false;
    if (liveStatsByMember && liveStatsByMember.has(id)) {
      const live = liveStatsByMember.get(id);
      isLive = true;
      currentSnap = live.ok
        ? {
            dateKey: effectiveDateKey,
            capturedAt: live.capturedAt || new Date().toISOString(),
            easy: live.stats.easy,
            medium: live.stats.medium,
            hard: live.stats.hard,
            total: live.stats.total,
            availabilityStatus: "available",
          }
        : {
            dateKey: effectiveDateKey,
            capturedAt: null,
            easy: null,
            medium: null,
            hard: null,
            total: null,
            availabilityStatus: "unavailable",
          };
    } else {
      currentSnap = memberDates.get(effectiveDateKey) || null;
    }

    // Determine previous record (strictly expectedPrevDateKey unless fallback enabled)
    let prevSnap = memberDates.get(expectedPrevDateKey) || null;
    let comparisonBasis = prevSnap ? "previous_day" : "missing_previous";
    let gapDays = prevSnap ? 1 : null;

    if (!prevSnap && fallbackToLastAvailable) {
      const earlierKeys = Array.from(memberDates.keys())
        .filter((k) => k < effectiveDateKey && memberDates.get(k)?.availabilityStatus === "available")
        .sort((a, b) => b.localeCompare(a));
      if (earlierKeys.length > 0) {
        prevSnap = memberDates.get(earlierKeys[0]);
        comparisonBasis = "last_available";
        gapDays = getDateKeyGapDays(earlierKeys[0], effectiveDateKey);
      }
    }

    const currAvailable = currentSnap?.availabilityStatus === "available" && typeof currentSnap.total === "number";
    const prevAvailable = prevSnap?.availabilityStatus === "available" && typeof prevSnap.total === "number";

    const diff =
      currAvailable && prevAvailable
        ? {
            easy: currentSnap.easy - prevSnap.easy,
            medium: currentSnap.medium - prevSnap.medium,
            hard: currentSnap.hard - prevSnap.hard,
            total: currentSnap.total - prevSnap.total,
          }
        : { easy: null, medium: null, hard: null, total: null };

    const hasNegativeDelta =
      diff.total !== null &&
      [diff.easy, diff.medium, diff.hard, diff.total].some((v) => typeof v === "number" && v < 0);

    if (!currAvailable) {
      cohortTotals.unavailableCurrentCount++;
    } else {
      cohortTotals.current.easy += currentSnap.easy;
      cohortTotals.current.medium += currentSnap.medium;
      cohortTotals.current.hard += currentSnap.hard;
      cohortTotals.current.total += currentSnap.total;
    }

    if (prevAvailable && currAvailable) {
      cohortTotals.comparableCount++;
      cohortTotals.previous.easy += prevSnap.easy;
      cohortTotals.previous.medium += prevSnap.medium;
      cohortTotals.previous.hard += prevSnap.hard;
      cohortTotals.previous.total += prevSnap.total;
      cohortTotals.improvement.easy += diff.easy;
      cohortTotals.improvement.medium += diff.medium;
      cohortTotals.improvement.hard += diff.hard;
      cohortTotals.improvement.total += diff.total;
      if (hasNegativeDelta) cohortTotals.negativeDeltaCount++;
    } else if (!prevAvailable) {
      cohortTotals.missingPreviousCount++;
    }

    const cumulativeGain =
      currAvailable && baseline?.availabilityStatus === "available" && typeof baseline.total === "number"
        ? currentSnap.total - baseline.total
        : null;

    return {
      memberId: m._id,
      rollNo: m.studentRef?.rollNo || null,
      displayName: m.displayName,
      leetcodeUsername: m.leetcodeUsername,
      leetcodeLink: m.leetcodeLink,
      isLive,
      previous: prevAvailable
        ? {
            date: prevSnap.dateKey,
            capturedAt: prevSnap.capturedAt,
            easy: prevSnap.easy,
            medium: prevSnap.medium,
            hard: prevSnap.hard,
            total: prevSnap.total,
          }
        : null,
      current: currAvailable
        ? {
            date: currentSnap.dateKey,
            capturedAt: currentSnap.capturedAt,
            easy: currentSnap.easy,
            medium: currentSnap.medium,
            hard: currentSnap.hard,
            total: currentSnap.total,
          }
        : null,
      improvement: diff,
      hasNegativeDelta,
      comparisonBasis,
      missingPreviousDate: prevAvailable ? null : expectedPrevDateKey,
      gapDays,
      baselineTotal: baseline?.availabilityStatus === "available" ? baseline.total : null,
      cumulativeGain,
    };
  });

  // Preserve natural ascending rollNo order (fallback: name) for report tables & Excel exports
  const rowsByNaturalOrder = [...rows].sort((a, b) => compareRollNoNatural(a, b));

  // Competition ranking for daily improvement (1, 1, 3) computed independently of display order
  const sortedForRank = [...rows]
    .filter((r) => typeof r.improvement.total === "number")
    .sort((a, b) => b.improvement.total - a.improvement.total);
  const rankMap = new Map();
  let lastVal = null;
  let lastRank = 0;
  sortedForRank.forEach((r, idx) => {
    const v = r.improvement.total;
    if (lastVal === null || v !== lastVal) {
      lastRank = idx + 1;
      lastVal = v;
    }
    rankMap.set(String(r.memberId), lastRank);
  });

  const rankedRows = rowsByNaturalOrder.map((r) => ({
    rank: rankMap.has(String(r.memberId)) ? rankMap.get(String(r.memberId)) : null,
    ...r,
  }));

  const availableMonths = Array.from(new Set(availableDates.map((d) => d.slice(0, 7)))).sort((a, b) =>
    b.localeCompare(a)
  );

  return {
    reportingDate: effectiveDateKey,
    previousDate: expectedPrevDateKey,
    isLive: Boolean(liveStatsByMember),
    fallbackToLastAvailable,
    availableDates,
    availableMonths,
    totalMembers: members.length,
    totals: cohortTotals,
    rows: rankedRows,
  };
}

/**
 * Loads all academic students across YYYY-YYYY collections in main VCET DB (read-only).
 */
export async function fetchAllAcademicStudentsReadOnly() {
  if (mongoose.connection?.readyState !== 1 || !mongoose.connection.db) {
    throw new Error("Main VCET database connection is not ready.");
  }

  const cols = await mongoose.connection.db.listCollections().toArray();
  const batchCols = cols
    .map((c) => c.name)
    .filter((name) => /^\d{4}-\d{4}$/.test(name))
    .sort();

  const allStudents = [];
  for (const colName of batchCols) {
    const startYear = parseInt(colName.split("-")[0], 10);
    const docs = await mongoose.connection.db
      .collection(colName)
      .find(
        {},
        { projection: { rollNo: 1, registerNo: 1, name: 1, className: 1, batchYear: 1, leetcodeLink: 1 } }
      )
      .toArray();
    for (const d of docs) {
      allStudents.push({
        batchYear: d.batchYear || startYear,
        rollNo: d.rollNo,
        registerNo: d.registerNo || null,
        className: d.className || null,
        name: d.name,
        leetcodeLink: d.leetcodeLink || null,
      });
    }
  }
  return allStudents;
}

/**
 * Creates a new tracking group (idempotently checked by slug).
 */
export async function createTrackingGroup(payload, { GroupModel = TrackingGroup } = {}) {
  const slug = String(payload.slug || "").trim().toLowerCase();
  if (!slug || !payload.name || !payload.company) {
    throw new Error("name, slug, and company are required.");
  }

  const existing = await GroupModel.findOne({ slug }).lean();
  if (existing) {
    const err = new Error(`Tracking group with slug "${slug}" already exists.`);
    err.code = "DUPLICATE_GROUP";
    throw err;
  }

  const group = await GroupModel.create({
    name: payload.name.trim(),
    slug,
    company: payload.company.trim(),
    description: payload.description || "",
    startDate: payload.startDate ? new Date(payload.startDate) : null,
    endDate: payload.endDate ? new Date(payload.endDate) : null,
    scheduleConfig: {
      frequency: payload.scheduleConfig?.frequency || "manual",
      timezone: "Asia/Kolkata",
      dayOfWeek: payload.scheduleConfig?.dayOfWeek ?? null,
      dayOfMonth: payload.scheduleConfig?.dayOfMonth ?? null,
      hourIST: payload.scheduleConfig?.hourIST ?? 18,
      enabled: false, // Never auto-enable production scheduling without explicit approval
    },
    active: payload.active !== false,
  });

  return group.toObject();
}

export async function listTrackingGroups({ GroupModel = TrackingGroup } = {}) {
  return GroupModel.find().sort({ createdAt: -1 }).lean();
}

export async function getTrackingGroupBySlug(slug, { GroupModel = TrackingGroup } = {}) {
  return GroupModel.findOne({ slug: String(slug || "").toLowerCase() }).lean();
}

/**
 * Adds reconciled members to a group idempotently without duplicating existing memberships.
 */
export async function addGroupMembers(
  groupId,
  membersToAdd,
  { MembershipModel = GroupMembership } = {}
) {
  const inserted = [];
  const skipped = [];

  for (const item of membersToAdd) {
    const leetcodeUsername = normalizeLeetCodeUsername(item.leetcodeUsername || item.leetcodeLink);
    if (!leetcodeUsername) {
      skipped.push({ name: item.displayName || item.name, reason: "invalid_username" });
      continue;
    }

    const exists = await MembershipModel.findOne({ groupId, leetcodeUsername }).lean();
    if (exists) {
      skipped.push({ name: item.displayName || item.name, leetcodeUsername, reason: "already_member" });
      continue;
    }

    const isExisting = item.source === "existing" && item.studentRef?.rollNo && item.studentRef?.batchYear;
    const doc = await MembershipModel.create({
      groupId,
      source: isExisting ? "existing" : "external",
      studentRef: isExisting
        ? {
            batchYear: item.studentRef.batchYear,
            rollNo: item.studentRef.rollNo,
            className: item.studentRef.className || null,
          }
        : { batchYear: null, rollNo: null, className: null },
      externalProfile: isExisting
        ? { name: null, leetcodeLink: null, leetcodeUsername: null }
        : {
            name: item.displayName || item.name,
            leetcodeLink: item.leetcodeLink || normalizeProfileUrl(leetcodeUsername),
            leetcodeUsername,
          },
      displayName: item.displayName || item.name,
      leetcodeUsername,
      leetcodeLink: item.leetcodeLink || normalizeProfileUrl(leetcodeUsername),
      membershipStatus: "active",
      baselineStatus: "pending",
      matchMeta: {
        matchedBy: item.matchedBy || "none",
        ambiguous: Boolean(item.ambiguous),
      },
    });
    inserted.push(doc.toObject());
  }

  return { insertedCount: inserted.length, skippedCount: skipped.length, inserted, skipped };
}

/**
 * Initializes immutable training baselines for group members.
 * Never overwrites an already-established ("available") baseline.
 * Never substitutes zeros when LeetCode API fails.
 */
export async function initializeGroupBaseline(
  slug,
  {
    GroupModel = TrackingGroup,
    MembershipModel = GroupMembership,
    BaselineModel = GroupBaseline,
    statsFetcher = fetchLeetCodeStats,
    now = new Date(),
  } = {}
) {
  const group = await GroupModel.findOne({ slug: String(slug).toLowerCase() }).lean();
  if (!group) {
    const err = new Error(`Tracking group "${slug}" not found.`);
    err.code = "GROUP_NOT_FOUND";
    throw err;
  }

  const members = await MembershipModel.find({ groupId: group._id, membershipStatus: "active" }).lean();
  const summary = {
    groupSlug: group.slug,
    totalMembers: members.length,
    established: 0,
    alreadyEstablished: 0,
    unavailable: 0,
    details: [],
  };

  for (const member of members) {
    const existingBaseline = await BaselineModel.findOne({
      groupId: group._id,
      memberId: member._id,
    }).lean();

    if (existingBaseline && existingBaseline.availabilityStatus === "available") {
      summary.alreadyEstablished++;
      summary.details.push({
        memberId: member._id,
        leetcodeUsername: member.leetcodeUsername,
        status: "already_established",
      });
      continue;
    }

    const statsResult = await statsFetcher(member.leetcodeLink || member.leetcodeUsername);
    if (statsResult.ok) {
      await BaselineModel.findOneAndUpdate(
        { groupId: group._id, memberId: member._id },
        {
          $set: {
            capturedAt: now,
            easy: statsResult.stats.easy,
            medium: statsResult.stats.medium,
            hard: statsResult.stats.hard,
            total: statsResult.stats.total,
            availabilityStatus: "available",
            errorMessage: null,
          },
        },
        { upsert: true, new: true }
      );
      await MembershipModel.updateOne(
        { _id: member._id },
        { $set: { baselineStatus: "established" } }
      );
      summary.established++;
      summary.details.push({
        memberId: member._id,
        leetcodeUsername: member.leetcodeUsername,
        status: "established",
        total: statsResult.stats.total,
      });
    } else {
      await BaselineModel.findOneAndUpdate(
        { groupId: group._id, memberId: member._id },
        {
          $setOnInsert: {
            capturedAt: now,
            easy: null,
            medium: null,
            hard: null,
            total: null,
            availabilityStatus: "unavailable",
            errorMessage: statsResult.error || "API unavailable",
          },
        },
        { upsert: true, new: true }
      );
      await MembershipModel.updateOne(
        { _id: member._id },
        { $set: { baselineStatus: "unavailable" } }
      );
      summary.unavailable++;
      summary.details.push({
        memberId: member._id,
        leetcodeUsername: member.leetcodeUsername,
        status: "unavailable",
        error: statsResult.error,
      });
    }
  }

  return summary;
}

/**
 * Refreshes a single member's snapshot idempotently for (periodType, periodKey).
 */
export async function refreshMemberSnapshot({
  groupId,
  member,
  periodType = "daily",
  periodKey = null,
  BaselineModel = GroupBaseline,
  SnapshotModel = GroupSnapshot,
  statsFetcher = fetchLeetCodeStats,
  now = new Date(),
}) {
  const effectiveKey = periodKey || buildPeriodKey(periodType, now);
  const baseline = await BaselineModel.findOne({ groupId, memberId: member._id }).lean();
  const previousSnap = await SnapshotModel.findOne({
    groupId,
    memberId: member._id,
    availabilityStatus: "available",
    periodKey: { $ne: effectiveKey },
  })
    .sort({ capturedAt: -1 })
    .lean();

  const statsResult = await statsFetcher(member.leetcodeLink || member.leetcodeUsername);

  if (!statsResult.ok) {
    // Do NOT overwrite an existing valid snapshot for this periodKey with unavailable
    const existingForKey = await SnapshotModel.findOne({
      groupId,
      memberId: member._id,
      periodType,
      periodKey: effectiveKey,
    }).lean();

    if (existingForKey && existingForKey.availabilityStatus === "available") {
      return { status: "preserved_existing", memberId: member._id, periodKey: effectiveKey };
    }

    await SnapshotModel.findOneAndUpdate(
      { groupId, memberId: member._id, periodType, periodKey: effectiveKey },
      {
        $set: {
          capturedAt: now,
          easy: null,
          medium: null,
          hard: null,
          total: null,
          deltaFromBaseline: { easy: null, medium: null, hard: null, total: null },
          deltaFromPrevious: { easy: null, medium: null, hard: null, total: null },
          hasNegativeDelta: false,
          availabilityStatus: "unavailable",
          errorMessage: statsResult.error || "API unavailable",
        },
      },
      { upsert: true }
    );
    return { status: "unavailable", memberId: member._id, periodKey: effectiveKey, error: statsResult.error };
  }

  const { deltaFromBaseline, deltaFromPrevious, hasNegativeDelta } = computeDeltas(
    statsResult.stats,
    baseline?.availabilityStatus === "available" ? baseline : null,
    previousSnap
  );

  await SnapshotModel.findOneAndUpdate(
    { groupId, memberId: member._id, periodType, periodKey: effectiveKey },
    {
      $set: {
        capturedAt: now,
        easy: statsResult.stats.easy,
        medium: statsResult.stats.medium,
        hard: statsResult.stats.hard,
        total: statsResult.stats.total,
        deltaFromBaseline,
        deltaFromPrevious,
        hasNegativeDelta,
        availabilityStatus: "available",
        errorMessage: null,
      },
    },
    { upsert: true }
  );

  return {
    status: "updated",
    memberId: member._id,
    periodKey: effectiveKey,
    total: statsResult.stats.total,
    deltaFromBaseline,
    hasNegativeDelta,
  };
}

/**
 * Refreshes all active members in a tracking group under an atomic job lock.
 */
export async function refreshGroupStats(
  slug,
  {
    periodType = "daily",
    periodKey = null,
    GroupModel = TrackingGroup,
    MembershipModel = GroupMembership,
    BaselineModel = GroupBaseline,
    SnapshotModel = GroupSnapshot,
    statsFetcher = fetchLeetCodeStats,
    useDbLock = true,
    now = new Date(),
  } = {}
) {
  const group = await GroupModel.findOne({ slug: String(slug).toLowerCase() }).lean();
  if (!group) {
    const err = new Error(`Tracking group "${slug}" not found.`);
    err.code = "GROUP_NOT_FOUND";
    throw err;
  }

  const effectiveKey = periodKey || buildPeriodKey(periodType, now);
  const lockKey = `group_refresh:${group.slug}:${periodType}:${effectiveKey}`;
  const dbLock = useDbLock ? await acquireJobLock(lockKey) : { acquired: false };

  if (useDbLock && !dbLock.acquired && dbLock.reason === "already_locked") {
    return { status: "skipped", reason: "already_locked", groupSlug: group.slug, periodKey: effectiveKey };
  }

  try {
    const members = await MembershipModel.find({
      groupId: group._id,
      membershipStatus: "active",
    }).lean();

    const summary = {
      status: "completed",
      groupSlug: group.slug,
      periodType,
      periodKey: effectiveKey,
      totalMembers: members.length,
      updated: 0,
      preserved: 0,
      unavailable: 0,
      negativeDeltaCount: 0,
    };

    for (const member of members) {
      const result = await refreshMemberSnapshot({
        groupId: group._id,
        member,
        periodType,
        periodKey: effectiveKey,
        BaselineModel,
        SnapshotModel,
        statsFetcher,
        now,
      });
      if (result.status === "updated") {
        summary.updated++;
        if (result.hasNegativeDelta) summary.negativeDeltaCount++;
      } else if (result.status === "preserved_existing") {
        summary.preserved++;
      } else {
        summary.unavailable++;
      }
    }

    if (summary.unavailable > 0) {
      summary.status = summary.updated > 0 || summary.preserved > 0 ? "partial" : "failed";
    }

    return summary;
  } finally {
    if (dbLock.acquired) {
      await releaseJobLock(lockKey, dbLock.ownerId);
    }
  }
}

/**
 * Helper to fetch the latest snapshot document per member for a group.
 */
export async function getLatestSnapshotsForGroup(groupId, { SnapshotModel = GroupSnapshot } = {}) {
  return SnapshotModel.aggregate([
    { $match: { groupId } },
    { $sort: { capturedAt: -1 } },
    { $group: { _id: "$memberId", doc: { $first: "$$ROOT" } } },
    { $replaceRoot: { newRoot: "$doc" } },
  ]);
}
