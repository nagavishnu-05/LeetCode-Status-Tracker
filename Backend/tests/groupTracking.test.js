import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { monthlyDB } from "../config/db.js";

import {
  normalizeLeetCodeUsername,
  normalizeProfileUrl,
  buildPeriodKey,
  reconcileRosterWithAcademicStudents,
  computeDeltas,
  computeWindowProgress,
  buildCohortSummary,
  buildLeaderboard,
  createTrackingGroup,
  addGroupMembers,
  initializeGroupBaseline,
  refreshMemberSnapshot,
} from "../services/groupTrackingService.js";
import { verifyAdminSecret } from "../middleware/adminAuth.js";

describe("HCL Cohort & Group Tracking", () => {
  it("normalizes LeetCode usernames and profile URLs consistently", () => {
    assert.equal(normalizeLeetCodeUsername("https://leetcode.com/u/SharanV18/"), "sharanv18");
    assert.equal(normalizeLeetCodeUsername("https://leetcode.com/KRISHNA_KUMAR_B_K_?tab=overview"), "krishna_kumar_b_k_");
    assert.equal(normalizeLeetCodeUsername("@Alice_Dev"), "alice_dev");
    assert.equal(normalizeProfileUrl("vithesh007"), "https://leetcode.com/u/vithesh007/");
  });

  it("generates deterministic IST period keys", () => {
    const dt = new Date("2026-12-26T12:30:00.000Z"); // 18:00 IST
    assert.equal(buildPeriodKey("daily", dt), "2026-12-26");
    assert.equal(buildPeriodKey("monthly", dt), "2026-12");
    assert.match(buildPeriodKey("weekly", dt), /^2026-12-W\d+$/);
  });

  it("reconciles exact username matches, external profiles, ambiguous matches, and duplicate input usernames", () => {
    const existing = [
      { batchYear: 2023, className: "B", rollNo: "23CSEB34", name: "AGILESH K K", leetcodeLink: "https://leetcode.com/u/agileshkumaran/" },
      { batchYear: 2023, className: "A", rollNo: "23CSEA99", name: "Same Name", leetcodeLink: "https://leetcode.com/u/other1/" },
      { batchYear: 2024, className: "C", rollNo: "24CSEC10", name: "Dup User", leetcodeLink: "https://leetcode.com/u/dupuser/" },
      { batchYear: 2023, className: "C", rollNo: "23CSEC10", name: "Dup User 2", leetcodeLink: "https://leetcode.com/u/dupuser/" },
    ];
    const roster = [
      { name: "AGILESH K K", leetcodeLink: "https://leetcode.com/u/AGILESHKUMARAN/" },
      { name: "External Student", leetcodeLink: "https://leetcode.com/u/external_only/" },
      { name: "Same Name", leetcodeLink: "https://leetcode.com/u/different_handle/" },
      { name: "Dup User", leetcodeLink: "https://leetcode.com/u/dupuser/" },
      { name: "Duplicate In Roster", leetcodeLink: "https://leetcode.com/u/agileshkumaran/" },
    ];

    const report = reconcileRosterWithAcademicStudents(roster, existing);
    assert.equal(report.matched.length, 1);
    assert.equal(report.matched[0].studentRef.rollNo, "23CSEB34");
    assert.equal(report.unmatched.length, 1);
    assert.equal(report.unmatched[0].source, "external");
    assert.equal(report.ambiguous.length, 2); // name-only match + duplicate username match
    assert.equal(report.duplicateUsernames.length, 1);
  });

  it("creates tracking groups and prevents duplicate slugs", async () => {
    const groups = [];
    const mockGroupModel = {
      findOne: ({ slug }) => ({
        async lean() {
          return groups.find((g) => g.slug === slug) || null;
        },
      }),
      async create(doc) {
        const saved = { _id: `g-${groups.length + 1}`, ...doc };
        groups.push(saved);
        return { toObject: () => saved };
      },
    };

    const created = await createTrackingGroup(
      { name: "HCL Performance Tracker", slug: "hcl-2026", company: "HCL" },
      { GroupModel: mockGroupModel }
    );
    assert.equal(created.slug, "hcl-2026");
    assert.equal(created.scheduleConfig.enabled, false);

    await assert.rejects(
      () =>
        createTrackingGroup(
          { name: "Duplicate HCL", slug: "hcl-2026", company: "HCL" },
          { GroupModel: mockGroupModel }
        ),
      /already exists/i
    );
  });

  it("prevents duplicate memberships within the same group", async () => {
    const members = [];
    const mockMembershipModel = {
      findOne: ({ groupId, leetcodeUsername }) => ({
        async lean() {
          return members.find((m) => m.groupId === groupId && m.leetcodeUsername === leetcodeUsername) || null;
        },
      }),
      async create(doc) {
        const saved = { _id: `m-${members.length + 1}`, ...doc };
        members.push(saved);
        return { toObject: () => saved };
      },
    };

    const first = await addGroupMembers(
      "g-1",
      [
        { displayName: "Alice", leetcodeLink: "https://leetcode.com/u/alice/", source: "external" },
        { displayName: "Alice Dup", leetcodeLink: "https://leetcode.com/u/ALICE/", source: "external" },
      ],
      { MembershipModel: mockMembershipModel }
    );

    assert.equal(first.insertedCount, 1);
    assert.equal(first.skippedCount, 1);
  });

  it("initializes baselines immutably and never writes zeros on API failure", async () => {
    const group = { _id: "g-1", slug: "hcl-2026" };
    const members = [
      { _id: "m-1", groupId: "g-1", leetcodeUsername: "alice", leetcodeLink: "https://leetcode.com/u/alice/", membershipStatus: "active" },
      { _id: "m-2", groupId: "g-1", leetcodeUsername: "bob", leetcodeLink: "https://leetcode.com/u/bob/", membershipStatus: "active" },
    ];
    const baselines = new Map();

    const mockGroupModel = { findOne: () => ({ lean: async () => group }) };
    const mockMembershipModel = {
      find: () => ({ lean: async () => members }),
      updateOne: async ({ _id }, { $set }) => {
        const m = members.find((x) => x._id === _id);
        if (m) Object.assign(m, $set);
      },
    };
    const mockBaselineModel = {
      findOne: ({ groupId, memberId }) => ({
        lean: async () => baselines.get(`${groupId}:${memberId}`) || null,
      }),
      findOneAndUpdate: async ({ groupId, memberId }, update) => {
        const key = `${groupId}:${memberId}`;
        const existing = baselines.get(key);
        const doc = existing
          ? { ...existing, ...(update.$set || {}) }
          : { groupId, memberId, ...(update.$setOnInsert || {}), ...(update.$set || {}) };
        baselines.set(key, doc);
        return doc;
      },
    };

    const fetcher = async (url) => {
      if (url.includes("alice")) return { ok: true, stats: { easy: 100, medium: 40, hard: 10, total: 150 } };
      return { ok: false, error: "HTTP 503" };
    };

    const firstRun = await initializeGroupBaseline("hcl-2026", {
      GroupModel: mockGroupModel,
      MembershipModel: mockMembershipModel,
      BaselineModel: mockBaselineModel,
      statsFetcher: fetcher,
    });
    assert.equal(firstRun.established, 1);
    assert.equal(firstRun.unavailable, 1);
    assert.equal(baselines.get("g-1:m-1").total, 150);
    assert.equal(baselines.get("g-1:m-2").total, null); // Never zero!

    // Second run MUST NOT overwrite alice's established baseline
    const secondRun = await initializeGroupBaseline("hcl-2026", {
      GroupModel: mockGroupModel,
      MembershipModel: mockMembershipModel,
      BaselineModel: mockBaselineModel,
      statsFetcher: async () => ({ ok: true, stats: { easy: 120, medium: 60, hard: 15, total: 195 } }),
    });
    assert.equal(secondRun.alreadyEstablished, 1);
    assert.equal(secondRun.established, 1); // bob recovered
    assert.equal(baselines.get("g-1:m-1").total, 150); // immutable!
    assert.equal(baselines.get("g-1:m-2").total, 195);
  });

  it("computes deltas accurately and flags negative changes instead of hiding them", () => {
    const pos = computeDeltas(
      { easy: 120, medium: 50, hard: 12, total: 182 },
      { easy: 100, medium: 40, hard: 10, total: 150 },
      { easy: 115, medium: 45, hard: 12, total: 172 }
    );
    assert.deepEqual(pos.deltaFromBaseline, { easy: 20, medium: 10, hard: 2, total: 32 });
    assert.deepEqual(pos.deltaFromPrevious, { easy: 5, medium: 5, hard: 0, total: 10 });
    assert.equal(pos.hasNegativeDelta, false);

    const neg = computeDeltas(
      { easy: 95, medium: 40, hard: 10, total: 145 },
      { easy: 100, medium: 40, hard: 10, total: 150 }
    );
    assert.equal(neg.deltaFromBaseline.total, -5);
    assert.equal(neg.hasNegativeDelta, true);
  });

  it("keeps snapshots idempotent and preserves valid data when API fails", async () => {
    const snaps = new Map();
    const mockBaselineModel = {
      findOne: () => ({ lean: async () => ({ easy: 10, medium: 5, hard: 0, total: 15, availabilityStatus: "available" }) }),
    };
    const mockSnapshotModel = {
      findOne: (filter) => ({
        sort: () => ({ lean: async () => null }),
        lean: async () => snaps.get(`${filter.groupId}:${filter.memberId}:${filter.periodType}:${filter.periodKey}`) || null,
      }),
      findOneAndUpdate: async (filter, update) => {
        const key = `${filter.groupId}:${filter.memberId}:${filter.periodType}:${filter.periodKey}`;
        snaps.set(key, { ...filter, ...update.$set });
      },
    };

    const member = { _id: "m-1", leetcodeUsername: "alice", leetcodeLink: "https://leetcode.com/u/alice/" };
    const r1 = await refreshMemberSnapshot({
      groupId: "g-1",
      member,
      periodType: "daily",
      periodKey: "2026-12-26",
      BaselineModel: mockBaselineModel,
      SnapshotModel: mockSnapshotModel,
      statsFetcher: async () => ({ ok: true, stats: { easy: 15, medium: 6, hard: 1, total: 22 } }),
    });
    assert.equal(r1.status, "updated");
    assert.equal(snaps.size, 1);

    // API failure on same day preserves valid snapshot
    const r2 = await refreshMemberSnapshot({
      groupId: "g-1",
      member,
      periodType: "daily",
      periodKey: "2026-12-26",
      BaselineModel: mockBaselineModel,
      SnapshotModel: mockSnapshotModel,
      statsFetcher: async () => ({ ok: false, error: "timeout" }),
    });
    assert.equal(r2.status, "preserved_existing");
    assert.equal(snaps.get("g-1:m-1:daily:2026-12-26").total, 22);
  });

  it("computes daily, weekly, and monthly window progress", () => {
    const now = new Date("2026-12-30T12:00:00.000Z");
    const history = [
      { capturedAt: new Date("2026-11-28T12:00:00.000Z"), availabilityStatus: "available", easy: 10, medium: 5, hard: 0, total: 15 },
      { capturedAt: new Date("2026-12-22T12:00:00.000Z"), availabilityStatus: "available", easy: 15, medium: 8, hard: 2, total: 25 },
      { capturedAt: new Date("2026-12-29T12:00:00.000Z"), availabilityStatus: "available", easy: 18, medium: 10, hard: 2, total: 30 },
      { capturedAt: new Date("2026-12-30T12:00:00.000Z"), availabilityStatus: "available", easy: 20, medium: 11, hard: 3, total: 34 },
    ];
    assert.equal(computeWindowProgress(history, 1, now).total, 4);
    assert.equal(computeWindowProgress(history, 7, now).total, 9);
    assert.equal(computeWindowProgress(history, 30, now).total, 19);
  });

  it("computes cohort summary aggregates and leaderboard rankings accurately", () => {
    const members = [
      { _id: "m-1", displayName: "Alice", leetcodeUsername: "alice", source: "existing" },
      { _id: "m-2", displayName: "Bob", leetcodeUsername: "bob", source: "external" },
      { _id: "m-3", displayName: "Charlie", leetcodeUsername: "charlie", source: "external" },
    ];
    const baselines = [
      { memberId: "m-1", easy: 10, medium: 5, hard: 0, total: 15, availabilityStatus: "available" },
      { memberId: "m-2", easy: 20, medium: 10, hard: 2, total: 32, availabilityStatus: "available" },
    ];
    const snaps = [
      {
        memberId: "m-1",
        easy: 15, medium: 8, hard: 2, total: 25,
        deltaFromBaseline: { easy: 5, medium: 3, hard: 2, total: 10 },
        availabilityStatus: "available",
        capturedAt: new Date("2026-12-26T12:00:00.000Z"),
      },
      {
        memberId: "m-2",
        easy: 30, medium: 20, hard: 2, total: 52,
        deltaFromBaseline: { easy: 10, medium: 10, hard: 0, total: 20 },
        availabilityStatus: "available",
        capturedAt: new Date("2026-12-26T12:05:00.000Z"),
      },
      {
        memberId: "m-3",
        availabilityStatus: "unavailable",
      },
    ];

    const summary = buildCohortSummary(members, baselines, snaps);
    assert.equal(summary.totalMembers, 3);
    assert.equal(summary.membersWithBaseline, 2);
    assert.equal(summary.membersWithAvailableStats, 2);
    assert.equal(summary.membersUnavailable, 1);
    assert.equal(summary.totalImprovement.total, 30);
    assert.equal(summary.averageImprovement.total, 15);

    const board = buildLeaderboard(members, baselines, snaps);
    assert.equal(board[0].displayName, "Bob");
    assert.equal(board[0].rank, 1);
    assert.equal(board[1].displayName, "Alice");
    assert.equal(board[1].rank, 2);
    assert.equal(board[2].displayName, "Charlie");
    assert.equal(board[2].rank, null);
  });

  it("enforces admin authorization on protected group mutation routes", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.ADMIN_TRIGGER_SECRET;
    try {
      process.env.NODE_ENV = "production";
      process.env.ADMIN_TRIGGER_SECRET = "hcl-admin-secret";
      let status = 200;
      const res = { status(c) { status = c; return this; }, json() { return this; } };
      let passed = false;
      verifyAdminSecret({ headers: {} }, res, () => { passed = true; });
      assert.equal(passed, false);
      assert.equal(status, 401);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevSecret === undefined) delete process.env.ADMIN_TRIGGER_SECRET;
      else process.env.ADMIN_TRIGGER_SECRET = prevSecret;
    }
  });
});

after(async () => {
  if (monthlyDB && monthlyDB.readyState !== 0) {
    await monthlyDB.close();
  }
});
