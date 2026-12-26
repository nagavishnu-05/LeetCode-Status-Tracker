import "dotenv/config";
import mongoose from "mongoose";
import {
  reconcileRosterWithAcademicStudents,
  fetchAllAcademicStudentsReadOnly,
  createTrackingGroup,
  getTrackingGroupBySlug,
  addGroupMembers,
  initializeGroupBaseline,
} from "../services/groupTrackingService.js";

export const HCL_GROUP_CONFIG = {
  name: "HCL Performance Tracker",
  slug: "hcl-2026",
  company: "HCL",
  description: "Independent LeetCode training cohort for HCL placement preparation (15 students).",
  scheduleConfig: {
    frequency: "manual",
    timezone: "Asia/Kolkata",
    hourIST: 18,
    enabled: false,
  },
  active: true,
};

export const HCL_ROSTER = [
  { name: "AGILESH K K", leetcodeLink: "https://leetcode.com/u/agileshkumaran/" },
  { name: "Vithesh T", leetcodeLink: "https://leetcode.com/u/vithesh007/" },
  { name: "Sharan V", leetcodeLink: "https://leetcode.com/u/SharanV18/" },
  { name: "Abdul Wahab S", leetcodeLink: "https://leetcode.com/u/wahababdul170906/" },
  { name: "Khader Sheriff I", leetcodeLink: "https://leetcode.com/u/KhaderSheriff/" },
  { name: "Logesh Kumar M", leetcodeLink: "https://leetcode.com/u/logeshkumar-28/" },
  { name: "Arun S K", leetcodeLink: "https://leetcode.com/u/arunsk19/" },
  { name: "Luckwin Subinaya R S", leetcodeLink: "https://leetcode.com/u/user8896YY/" },
  { name: "Bavakarni G", leetcodeLink: "https://leetcode.com/u/Bavakarni/" },
  { name: "Keerthiga T S", leetcodeLink: "https://leetcode.com/u/keerthiga_06/" },
  { name: "Aashita S", leetcodeLink: "https://leetcode.com/u/AashitaSasikumar/" },
  { name: "Harishma Shree G", leetcodeLink: "https://leetcode.com/u/Harishma28/" },
  { name: "Ahamed Sha J", leetcodeLink: "https://leetcode.com/u/Ahamed_sha/" },
  { name: "Ilakkya M", leetcodeLink: "https://leetcode.com/u/IlakkyaM/" },
  { name: "Krishna Kumar B K", leetcodeLink: "https://leetcode.com/u/KRISHNA_KUMAR_B_K_/" },
];

/**
 * Usage:
 *   node scripts/initHclCohort.js                           # Dry-run (default, read-only)
 *   node scripts/initHclCohort.js --apply --confirm-write   # Create group & members (no baseline)
 *   node scripts/initHclCohort.js --init-baseline --confirm-write  # Separate explicit baseline capture
 */
async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const initBaseline = args.includes("--init-baseline");
  const confirmed = args.includes("--confirm-write");
  const isDryRun = (!apply && !initBaseline) || !confirmed;

  await mongoose.connect(process.env.MONGO_URI);
  console.log("✅ Connected to VCET MongoDB");

  try {
    const existingStudents = await fetchAllAcademicStudentsReadOnly();
    const report = reconcileRosterWithAcademicStudents(HCL_ROSTER, existingStudents);

    console.log("\n=== HCL Cohort Reconciliation Summary ===");
    console.log(`Mode: ${isDryRun ? "DRY-RUN (read-only)" : "WRITE ENABLED"}`);
    console.log(`Total roster entries: ${report.totalInput}`);
    console.log(`Matched existing students: ${report.matched.length}`);
    console.log(`Unmatched (external profiles): ${report.unmatched.length}`);
    console.log(`Ambiguous (review required): ${report.ambiguous.length}`);
    console.log(`Duplicate usernames in input: ${report.duplicateUsernames.length}`);

    if (report.matched.length > 0) {
      console.log("\nMatched:");
      for (const m of report.matched) {
        console.log(
          `  - ${m.entry.name} (${m.leetcodeUsername}) -> ${m.studentRef.batchYear} ${m.studentRef.className} ${m.studentRef.rollNo}`
        );
      }
    }
    if (report.unmatched.length > 0) {
      console.log("\nUnmatched (External Profiles):");
      for (const u of report.unmatched) {
        console.log(`  - ${u.entry.name} (${u.leetcodeUsername})`);
      }
    }
    if (report.ambiguous.length > 0) {
      console.log("\nAmbiguous (Skipped for manual review):");
      for (const a of report.ambiguous) {
        console.log(`  - ${a.entry.name} (${a.leetcodeUsername}): ${a.reason}`);
      }
    }

    if (isDryRun) {
      console.log("\n🛡️ Dry-run complete. No database writes were performed.");
      if ((apply || initBaseline) && !confirmed) {
        console.log("Pass --confirm-write alongside --apply or --init-baseline to perform writes.");
      }
      return;
    }

    if (apply) {
      let group = await getTrackingGroupBySlug(HCL_GROUP_CONFIG.slug);
      if (!group) {
        group = await createTrackingGroup(HCL_GROUP_CONFIG);
        console.log(`\n✅ Created tracking group "${group.slug}"`);
      } else {
        console.log(`\nℹ️ Tracking group "${group.slug}" already exists (idempotent).`);
      }

      const membersToAdd = [
        ...report.matched.map((m) => ({
          displayName: m.entry.name,
          leetcodeUsername: m.leetcodeUsername,
          leetcodeLink: m.leetcodeLink,
          source: "existing",
          matchedBy: m.matchedBy,
          studentRef: m.studentRef,
        })),
        ...report.unmatched.map((u) => ({
          displayName: u.entry.name,
          leetcodeUsername: u.leetcodeUsername,
          leetcodeLink: u.leetcodeLink,
          source: "external",
          matchedBy: "none",
        })),
      ];

      const addResult = await addGroupMembers(group._id, membersToAdd);
      console.log(`✅ Members processed: inserted=${addResult.insertedCount}, skipped=${addResult.skippedCount}`);
    }

    if (initBaseline) {
      console.log(`\n📊 Initializing immutable baseline for "${HCL_GROUP_CONFIG.slug}"...`);
      const baselineResult = await initializeGroupBaseline(HCL_GROUP_CONFIG.slug);
      console.log("✅ Baseline result:", baselineResult);
    }
  } finally {
    await mongoose.disconnect();
  }
}

const isDirectRun = process.argv[1] && process.argv[1].endsWith("initHclCohort.js");
if (isDirectRun) {
  main().catch((err) => {
    console.error("❌ HCL initialization script failed:", err.message);
    process.exit(1);
  });
}
