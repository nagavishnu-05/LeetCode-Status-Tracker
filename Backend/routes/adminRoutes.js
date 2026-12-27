import express from "express";
import mongoose from "mongoose";
import { verifyAdminPanelAccess } from "../middleware/adminAuth.js";
import {
  verifyStaffCredentials,
  issueAdminSessionToken,
  DEFAULT_STAFF_HASHES,
} from "../services/staffAuthService.js";
import { AcademicBatch } from "../models/Batch.js";
import { getStudentModel } from "../models/Student.js";
import { TrackingGroup, GroupMembership } from "../models/TrackingGroup.js";
import { getAutomationRunModel, getEmailDeliveryModel } from "../models/AutomationLog.js";
import { monthlyDB } from "../config/db.js";
import {
  generateAcademicStudentTemplate,
  generatePlacementStudentTemplate,
  parseExcelBase64,
  validateAcademicStudentRows,
  validatePlacementStudentRows,
  isValidLeetCodeInput,
} from "../services/excelImportService.js";
import {
  createTrackingGroup,
  addGroupMembers,
  normalizeLeetCodeUsername,
  normalizeProfileUrl,
} from "../services/groupTrackingService.js";
import {
  runScheduledPlacementCapture,
  runScheduledPlacementEmail,
} from "../services/groupDailyPipeline.js";
import { runReportProcess, sendAllMonthlyReports } from "../services/reportService.js";
import { getISTDateParts, detectMissedSchedules } from "../utils/dateUtils.js";
import { sortStudentsNaturally } from "../utils/sortUtils.js";
import {
  processExpiredBatchDeletions,
  scheduleBatchDeletion,
  restorePendingBatch,
} from "../services/batchDeletionService.js";

const router = express.Router();

// POST /api/admin/login — Server-side Admin Panel auth using existing staff credentials.
// Optionally restrict which staff names have admin permission via ADMIN_STAFF_NAMES (comma-separated).
router.post("/login", (req, res) => {
  const { staffName, password } = req.body || {};
  if (!staffName || !password) {
    return res.status(400).json({
      authenticated: false,
      message: "Staff name and password are required.",
    });
  }

  const allowedAdmins = process.env.ADMIN_STAFF_NAMES
    ? process.env.ADMIN_STAFF_NAMES.split(",").map((s) => s.trim()).filter(Boolean)
    : Object.keys(DEFAULT_STAFF_HASHES);

  if (!allowedAdmins.includes(staffName) || !verifyStaffCredentials(staffName, password)) {
    return res.status(401).json({
      authenticated: false,
      message: "Invalid credentials",
    });
  }

  const { token, expiresAt } = issueAdminSessionToken(staffName);
  return res.json({ authenticated: true, staffName, token, expiresAt });
});

// Protect all management endpoints below
router.use("/manage", verifyAdminPanelAccess);

// ───────────────────────────────────────────────────────────────────────────
// 1. SAMPLE EXCEL TEMPLATES (headers only, zero sample rows)
// ───────────────────────────────────────────────────────────────────────────
router.get("/manage/templates/academic-students", async (req, res) => {
  try {
    const buffer = await generateAcademicStudentTemplate();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="academic_students_template.xlsx"');
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).json({ message: "Failed to generate template", error: err.message });
  }
});

router.get("/manage/templates/placement-students", async (req, res) => {
  try {
    const buffer = await generatePlacementStudentTemplate();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="placement_students_template.xlsx"');
    res.send(Buffer.from(buffer));
  } catch (err) {
    res.status(500).json({ message: "Failed to generate template", error: err.message });
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 2. MANAGE BATCHES
// ───────────────────────────────────────────────────────────────────────────
router.get("/manage/batches", async (req, res) => {
  try {
    // Lazily process any expired pending batch deletions on wake/access (no polling)
    await processExpiredBatchDeletions();

    const dbCollections =
      mongoose.connection?.readyState === 1
        ? (await mongoose.connection.db.listCollections().toArray())
            .map((c) => c.name)
            .filter((name) => /^\d{4}-\d{4}$/.test(name))
        : [];

    const metaDocs = await AcademicBatch.find().lean();
    const metaMap = new Map(metaDocs.map((b) => [b.batchYear, b]));

    const allYears = new Set(metaDocs.map((b) => b.batchYear));
    for (const colName of dbCollections) {
      allYears.add(parseInt(colName.split("-")[0], 10));
    }

    const batches = [];
    for (const year of Array.from(allYears).sort((a, b) => a - b)) {
      const colName = `${year}-${year + 4}`;
      const hasCol = dbCollections.includes(colName);
      const studentCount = hasCol ? await mongoose.connection.db.collection(colName).countDocuments() : 0;
      const meta = metaMap.get(year);
      batches.push({
        batchYear: year,
        label: meta?.label || colName,
        sections: meta?.sections || (year >= 2025 ? ["A", "B", "C", "D"] : ["A", "B", "C"]),
        description: meta?.description || "",
        archived: Boolean(meta?.archived),
        deletionStatus: meta?.deletionStatus || "none",
        deletionScheduledAt: meta?.deletionScheduledAt || null,
        deletionDeadline: meta?.deletionDeadline || null,
        studentCount,
      });
    }

    res.json({ batches });
  } catch (err) {
    res.status(500).json({ message: "Failed to list batches", error: err.message });
  }
});

router.post("/manage/batches", async (req, res) => {
  try {
    const batchYear = Number(req.body?.batchYear);
    if (!Number.isInteger(batchYear) || batchYear < 2015 || batchYear > 2050) {
      return res.status(400).json({ message: "Valid batchYear is required." });
    }
    const label = req.body?.label?.trim() || `${batchYear}-${batchYear + 4}`;
    const sections = Array.isArray(req.body?.sections) && req.body.sections.length > 0
      ? req.body.sections.map((s) => String(s).trim().toUpperCase())
      : batchYear >= 2025 ? ["A", "B", "C", "D"] : ["A", "B", "C"];

    const existing = await AcademicBatch.findOne({ batchYear }).lean();
    if (existing) {
      return res.status(409).json({ message: `Batch ${batchYear} already exists.` });
    }

    const created = await AcademicBatch.create({
      batchYear,
      label,
      sections,
      description: req.body?.description || "",
      archived: false,
    });
    res.status(201).json(created.toObject());
  } catch (err) {
    res.status(500).json({ message: "Failed to create batch", error: err.message });
  }
});

router.patch("/manage/batches/:batchYear", async (req, res) => {
  try {
    const batchYear = Number(req.params.batchYear);
    const updates = {};
    if (req.body?.label) updates.label = String(req.body.label).trim();
    if (Array.isArray(req.body?.sections)) {
      updates.sections = req.body.sections.map((s) => String(s).trim().toUpperCase());
    }
    if (typeof req.body?.description === "string") updates.description = req.body.description;
    if (typeof req.body?.archived === "boolean") updates.archived = req.body.archived;

    const updated = await AcademicBatch.findOneAndUpdate(
      { batchYear },
      { $set: { label: `${batchYear}-${batchYear + 4}`, ...updates } },
      { upsert: true, new: true }
    ).lean();
    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: "Failed to update batch", error: err.message });
  }
});

router.post("/manage/batches/:batchYear/delete", async (req, res) => {
  try {
    if (req.body?.confirm !== true && req.query.confirm !== "true") {
      return res.status(400).json({ message: "Explicit confirmation is required to delete a batch." });
    }
    const batchYear = Number(req.params.batchYear);
    const updated = await scheduleBatchDeletion(batchYear);
    res.json({
      message: `Batch ${batchYear} scheduled for permanent deletion in 5 minutes. You can restore it before the deadline.`,
      batch: updated,
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to schedule batch deletion", error: err.message });
  }
});

router.post("/manage/batches/:batchYear/restore", async (req, res) => {
  try {
    const batchYear = Number(req.params.batchYear);
    const result = await restorePendingBatch(batchYear);
    if (!result.ok) {
      return res.status(result.status).json({ message: result.message });
    }
    res.json({ message: `Batch ${batchYear} restored successfully.`, batch: result.batch });
  } catch (err) {
    res.status(500).json({ message: "Failed to restore batch", error: err.message });
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 3. MANAGE STUDENTS (Academic)
// ───────────────────────────────────────────────────────────────────────────
router.get("/manage/students", async (req, res) => {
  try {
    const batchYear = Number(req.query.batchYear);
    if (!Number.isInteger(batchYear)) {
      return res.status(400).json({ message: "batchYear query param is required." });
    }
    const Student = getStudentModel(batchYear);
    const filter = {};
    if (req.query.className) filter.className = String(req.query.className).toUpperCase();
    const students = sortStudentsNaturally(
      await Student.find(filter).lean()
    );
    res.json({ batchYear, count: students.length, students });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch students", error: err.message });
  }
});

router.post("/manage/students", async (req, res) => {
  try {
    const { rollNo, registerNo, name, className, batchYear, leetcodeLink } = req.body || {};
    const yr = Number(batchYear);
    const cls = String(className || "").toUpperCase();
    const roll = String(rollNo || "").trim().toUpperCase();

    if (!roll || !registerNo || !name || !["A", "B", "C", "D"].includes(cls) || !Number.isInteger(yr)) {
      return res.status(400).json({ message: "rollNo, registerNo, name, valid className, and batchYear are required." });
    }
    if (leetcodeLink && !isValidLeetCodeInput(leetcodeLink)) {
      return res.status(400).json({ message: "Invalid LeetCode URL or username." });
    }

    const Student = getStudentModel(yr);
    const exists = await Student.findOne({ rollNo: roll }).lean();
    if (exists) {
      return res.status(409).json({ message: `Student with rollNo "${roll}" already exists in batch ${yr}.` });
    }

    const created = await Student.create({
      rollNo: roll,
      registerNo: String(registerNo).trim(),
      name: String(name).trim(),
      className: cls,
      batchYear: yr,
      leetcodeLink: leetcodeLink ? String(leetcodeLink).trim() : null,
      statsHistory: [],
    });
    res.status(201).json(created.toObject());
  } catch (err) {
    res.status(500).json({ message: "Failed to add student", error: err.message });
  }
});

router.patch("/manage/students/:batchYear/:id", async (req, res) => {
  try {
    const yr = Number(req.params.batchYear);
    const Student = getStudentModel(yr);
    const allowed = {};
    if (req.body?.name) allowed.name = String(req.body.name).trim();
    if (req.body?.registerNo) allowed.registerNo = String(req.body.registerNo).trim();
    if (req.body?.className && ["A", "B", "C", "D"].includes(String(req.body.className).toUpperCase())) {
      allowed.className = String(req.body.className).toUpperCase();
    }
    if (req.body?.leetcodeLink !== undefined) {
      if (req.body.leetcodeLink && !isValidLeetCodeInput(req.body.leetcodeLink)) {
        return res.status(400).json({ message: "Invalid LeetCode URL or username." });
      }
      allowed.leetcodeLink = req.body.leetcodeLink ? String(req.body.leetcodeLink).trim() : null;
    }

    const updated = await Student.findByIdAndUpdate(req.params.id, { $set: allowed }, { new: true }).lean();
    if (!updated) return res.status(404).json({ message: "Student not found." });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: "Failed to update student", error: err.message });
  }
});

router.delete("/manage/students/:batchYear/:id", async (req, res) => {
  try {
    if (req.query.confirm !== "true" && req.body?.confirm !== true) {
      return res.status(400).json({ message: "Confirmation required (confirm=true) to remove a student." });
    }
    const yr = Number(req.params.batchYear);
    const Student = getStudentModel(yr);
    const removed = await Student.findByIdAndDelete(req.params.id).lean();
    if (!removed) return res.status(404).json({ message: "Student not found." });
    res.json({ message: "Student removed. Historical monthly reports preserved.", removedId: removed._id });
  } catch (err) {
    res.status(500).json({ message: "Failed to remove student", error: err.message });
  }
});

router.post("/manage/students/import/preview", async (req, res) => {
  try {
    const defaultBatchYear = req.body?.batchYear ? Number(req.body.batchYear) : null;
    const { rows } = await parseExcelBase64(req.body?.fileBase64);
    const existingRollNos = new Set();
    const existingRegisterNos = new Set();
    const existingUsernames = new Set();

    const years = new Set();
    if (defaultBatchYear && Number.isInteger(defaultBatchYear)) years.add(defaultBatchYear);
    rows.forEach((r) => {
      const y = Number(r.batchYear || defaultBatchYear);
      if (Number.isInteger(y) && y >= 2015 && y <= 2050) years.add(y);
    });
    for (const yr of years) {
      const Student = getStudentModel(yr);
      const docs = await Student.find({}, { rollNo: 1, registerNo: 1, leetcodeLink: 1 }).lean();
      docs.forEach((d) => {
        if (d.rollNo) existingRollNos.add(`${yr}:${String(d.rollNo).trim().toUpperCase()}`);
        if (d.registerNo) existingRegisterNos.add(`${yr}:${String(d.registerNo).trim().toUpperCase()}`);
        if (d.leetcodeLink) {
          const u = normalizeLeetCodeUsername(d.leetcodeLink);
          if (u) existingUsernames.add(`${yr}:${u}`);
        }
      });
    }

    const preview = validateAcademicStudentRows(
      rows,
      { rollNos: existingRollNos, registerNos: existingRegisterNos, leetcodeUsernames: existingUsernames },
      defaultBatchYear
    );
    res.json(preview);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// Create (or update existing) batch AND import validated students into MongoDB
router.post("/manage/batches/import-commit", async (req, res) => {
  try {
    const batchYear = Number(req.body?.batchYear);
    const validRows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (!Number.isInteger(batchYear) || batchYear < 2015 || batchYear > 2050) {
      return res.status(400).json({ message: "Valid batchYear is required." });
    }
    if (validRows.length === 0) {
      return res.status(400).json({ message: "No valid student rows to import." });
    }

    const Student = getStudentModel(batchYear);
    const existingDocs = await Student.find({}, { rollNo: 1, registerNo: 1, leetcodeLink: 1 }).lean();
    const existingRollNos = new Set(existingDocs.map((d) => String(d.rollNo || "").trim().toUpperCase()));
    const existingRegisterNos = new Set(existingDocs.map((d) => String(d.registerNo || "").trim().toUpperCase()));
    const existingUsernames = new Set(
      existingDocs.map((d) => normalizeLeetCodeUsername(d.leetcodeLink)).filter(Boolean)
    );

    const detectedSections = new Set(
      Array.isArray(req.body?.sections)
        ? req.body.sections.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
        : []
    );

    let inserted = 0;
    let skipped = 0;
    for (const row of validRows) {
      const roll = String(row.rollNo || "").trim().toUpperCase();
      const reg = String(row.registerNo || "").trim().toUpperCase();
      const cls = String(row.className || "").trim().toUpperCase();
      const u = row.leetcodeLink ? normalizeLeetCodeUsername(row.leetcodeLink) : "";

      if (
        !roll ||
        !reg ||
        !row.name ||
        !["A", "B", "C", "D"].includes(cls) ||
        existingRollNos.has(roll) ||
        existingRegisterNos.has(reg) ||
        (u && existingUsernames.has(u))
      ) {
        skipped++;
        continue;
      }

      await Student.create({
        rollNo: roll,
        registerNo: String(row.registerNo).trim(),
        name: String(row.name).trim(),
        className: cls,
        batchYear,
        leetcodeLink: row.leetcodeLink || null,
        statsHistory: [],
      });
      existingRollNos.add(roll);
      existingRegisterNos.add(reg);
      if (u) existingUsernames.add(u);
      detectedSections.add(cls);
      inserted++;
    }

    const existingBatch = await AcademicBatch.findOne({ batchYear }).lean();
    const mergedSections = Array.from(
      new Set([...(existingBatch?.sections || []), ...detectedSections])
    ).sort();

    const batch = await AcademicBatch.findOneAndUpdate(
      { batchYear },
      {
        $set: {
          label: `${batchYear}-${batchYear + 4}`,
          sections: mergedSections.length > 0 ? mergedSections : ["A", "B", "C"],
          archived: false,
        },
      },
      { upsert: true, new: true }
    ).lean();

    res.status(201).json({
      batch,
      inserted,
      skipped,
      sections: batch.sections,
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to create batch and import students", error: err.message });
  }
});

router.post("/manage/students/import/commit", async (req, res) => {
  try {
    const validRows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    let inserted = 0;
    let skipped = 0;

    for (const row of validRows) {
      const yr = Number(row.batchYear);
      const Student = getStudentModel(yr);
      const roll = String(row.rollNo || "").trim().toUpperCase();
      const exists = await Student.findOne({ rollNo: roll }).lean();
      if (exists) {
        skipped++;
        continue;
      }
      await Student.create({
        rollNo: roll,
        registerNo: String(row.registerNo).trim(),
        name: String(row.name).trim(),
        className: String(row.className).toUpperCase(),
        batchYear: yr,
        leetcodeLink: row.leetcodeLink || null,
        statsHistory: [],
      });
      inserted++;
    }

    res.status(201).json({ inserted, skipped });
  } catch (err) {
    res.status(500).json({ message: "Failed to commit student import", error: err.message });
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 4. MANAGE PLACEMENT COMPANIES & MEMBERSHIPS
// ───────────────────────────────────────────────────────────────────────────
router.get("/manage/companies", async (req, res) => {
  try {
    const groups = await TrackingGroup.find().sort({ archived: 1, company: 1, name: 1 }).lean();
    const enriched = [];
    for (const g of groups) {
      const memberCount = await GroupMembership.countDocuments({
        groupId: g._id,
        membershipStatus: "active",
      });
      enriched.push({ ...g, memberCount });
    }
    res.json({ companies: enriched });
  } catch (err) {
    res.status(500).json({ message: "Failed to list companies", error: err.message });
  }
});

router.post("/manage/companies", async (req, res) => {
  try {
    const created = await createTrackingGroup({
      ...req.body,
      scheduleConfig: {
        frequency: "daily",
        timezone: "Asia/Kolkata",
        captureTimeIST: "16:00",
        emailTimeIST: "16:15",
        hourIST: 16,
        enabled: true,
      },
    });
    // Ensure new companies ALWAYS start with email automation disabled!
    await TrackingGroup.updateOne(
      { _id: created._id },
      { $set: { "emailAutomation.enabled": false, "emailAutomation.recipients": [] } }
    );
    const finalDoc = await TrackingGroup.findById(created._id).lean();
    res.status(201).json(finalDoc);
  } catch (err) {
    res.status(err.code === "DUPLICATE_GROUP" ? 409 : 400).json({ message: err.message });
  }
});

router.patch("/manage/companies/:slug", async (req, res) => {
  try {
    const updates = {};
    if (req.body?.name) updates.name = String(req.body.name).trim();
    if (req.body?.company) updates.company = String(req.body.company).trim();
    if (typeof req.body?.description === "string") updates.description = req.body.description;
    if (typeof req.body?.archived === "boolean") updates.archived = req.body.archived;
    if (typeof req.body?.active === "boolean") updates.active = req.body.active;

    const updated = await TrackingGroup.findOneAndUpdate(
      { slug: String(req.params.slug).toLowerCase() },
      { $set: updates },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ message: "Company not found." });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: "Failed to update company", error: err.message });
  }
});

router.post("/manage/companies/:slug/archive", async (req, res) => {
  try {
    const updated = await TrackingGroup.findOneAndUpdate(
      { slug: String(req.params.slug).toLowerCase() },
      { $set: { archived: true, active: false, "emailAutomation.enabled": false } },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ message: "Company not found." });
    res.json({ message: "Company archived. Historical reports preserved.", company: updated });
  } catch (err) {
    res.status(500).json({ message: "Failed to archive company", error: err.message });
  }
});

router.get("/manage/companies/:slug/members", async (req, res) => {
  try {
    const group = await TrackingGroup.findOne({ slug: String(req.params.slug).toLowerCase() }).lean();
    if (!group) return res.status(404).json({ message: "Company not found." });
    const members = await GroupMembership.find({
      groupId: group._id,
      membershipStatus: "active",
    })
      .sort({ displayName: 1 })
      .lean();
    res.json({ count: members.length, members });
  } catch (err) {
    res.status(500).json({ message: "Failed to list company members", error: err.message });
  }
});

router.post("/manage/companies/:slug/members/from-academic", async (req, res) => {
  try {
    const group = await TrackingGroup.findOne({ slug: String(req.params.slug).toLowerCase() }).lean();
    if (!group) return res.status(404).json({ message: "Company not found." });
    const batchYear = Number(req.body?.batchYear);
    const rollNos = Array.isArray(req.body?.rollNos) ? req.body.rollNos : [];
    const Student = getStudentModel(batchYear);
    const students = await Student.find({ rollNo: { $in: rollNos } }).lean();
    const toAdd = students
      .filter((s) => s.leetcodeLink)
      .map((s) => ({
        displayName: s.name,
        leetcodeLink: s.leetcodeLink,
        leetcodeUsername: normalizeLeetCodeUsername(s.leetcodeLink),
        source: "existing",
        matchedBy: "roll_no",
        studentRef: { batchYear, rollNo: s.rollNo, className: s.className },
      }));
    const result = await addGroupMembers(group._id, toAdd);
    res.status(201).json(result);
  } catch (err) {
    res.status(500).json({ message: "Failed to add academic students", error: err.message });
  }
});

router.post("/manage/companies/:slug/members/external", async (req, res) => {
  try {
    const group = await TrackingGroup.findOne({ slug: String(req.params.slug).toLowerCase() }).lean();
    if (!group) return res.status(404).json({ message: "Company not found." });
    const { name, leetcodeLink } = req.body || {};
    if (!name || !isValidLeetCodeInput(leetcodeLink)) {
      return res.status(400).json({ message: "Valid name and leetcodeLink are required." });
    }
    const result = await addGroupMembers(group._id, [
      {
        displayName: String(name).trim(),
        leetcodeLink: normalizeProfileUrl(leetcodeLink),
        leetcodeUsername: normalizeLeetCodeUsername(leetcodeLink),
        source: "external",
        matchedBy: "none",
      },
    ]);
    res.status(201).json(result);
  } catch (err) {
    res.status(500).json({ message: "Failed to add external student", error: err.message });
  }
});

// Remove student from a placement company ONLY (NEVER deletes Academic record!)
router.delete("/manage/companies/:slug/members/:memberId", async (req, res) => {
  try {
    if (req.query.confirm !== "true" && req.body?.confirm !== true) {
      return res.status(400).json({ message: "Confirmation required (confirm=true)." });
    }
    const group = await TrackingGroup.findOne({ slug: String(req.params.slug).toLowerCase() }).lean();
    if (!group) return res.status(404).json({ message: "Company not found." });
    const updated = await GroupMembership.findOneAndUpdate(
      { _id: req.params.memberId, groupId: group._id },
      { $set: { membershipStatus: "removed" } },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ message: "Member not found." });
    res.json({ message: "Removed from company cohort. Academic record preserved." });
  } catch (err) {
    res.status(500).json({ message: "Failed to remove company member", error: err.message });
  }
});

router.post("/manage/companies/:slug/members/import/preview", async (req, res) => {
  try {
    const group = await TrackingGroup.findOne({ slug: String(req.params.slug).toLowerCase() }).lean();
    if (!group) return res.status(404).json({ message: "Company not found." });
    const { rows } = await parseExcelBase64(req.body?.fileBase64);
    const existing = await GroupMembership.find({ groupId: group._id, membershipStatus: "active" }, { leetcodeUsername: 1 }).lean();
    const existingSet = new Set(existing.map((e) => e.leetcodeUsername));
    res.json(validatePlacementStudentRows(rows, existingSet));
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

router.post("/manage/companies/:slug/members/import/commit", async (req, res) => {
  try {
    const group = await TrackingGroup.findOne({ slug: String(req.params.slug).toLowerCase() }).lean();
    if (!group) return res.status(404).json({ message: "Company not found." });
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const toAdd = rows.map((r) => ({
      displayName: r.name,
      leetcodeLink: r.leetcodeLink,
      leetcodeUsername: normalizeLeetCodeUsername(r.leetcodeLink),
      source: "external",
      matchedBy: "none",
    }));
    const result = await addGroupMembers(group._id, toAdd);
    res.status(201).json(result);
  } catch (err) {
    res.status(500).json({ message: "Failed to commit placement import", error: err.message });
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 5. PER-COMPANY EMAIL AUTOMATION CONTROLS (Independent of Academic!)
// ───────────────────────────────────────────────────────────────────────────
router.patch("/manage/companies/:slug/email-automation", async (req, res) => {
  try {
    const updates = { "emailAutomation.updatedAt": new Date() };
    if (typeof req.body?.enabled === "boolean") {
      updates["emailAutomation.enabled"] = req.body.enabled;
      updates["emailAutomation.pausedAt"] = req.body.enabled ? null : new Date();
    }
    if (Array.isArray(req.body?.recipients)) {
      updates["emailAutomation.recipients"] = req.body.recipients
        .map((e) => String(e).trim())
        .filter(Boolean);
    } else if (typeof req.body?.recipients === "string") {
      updates["emailAutomation.recipients"] = req.body.recipients
        .split(",")
        .map((e) => e.trim())
        .filter(Boolean);
    }

    const updated = await TrackingGroup.findOneAndUpdate(
      { slug: String(req.params.slug).toLowerCase() },
      { $set: updates },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ message: "Company not found." });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: "Failed to update email automation", error: err.message });
  }
});

router.post("/manage/companies/:slug/email-automation/pause", async (req, res) => {
  try {
    const updated = await TrackingGroup.findOneAndUpdate(
      { slug: String(req.params.slug).toLowerCase() },
      {
        $set: {
          "emailAutomation.enabled": false,
          "emailAutomation.pausedAt": new Date(),
          "emailAutomation.updatedAt": new Date(),
        },
      },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ message: "Company not found." });
    res.json({ message: `Email automation paused for ${updated.company}. Daily snapshots continue.`, company: updated });
  } catch (err) {
    res.status(500).json({ message: "Failed to pause email automation", error: err.message });
  }
});

router.post("/manage/companies/:slug/email-automation/resume", async (req, res) => {
  try {
    const updated = await TrackingGroup.findOneAndUpdate(
      { slug: String(req.params.slug).toLowerCase() },
      {
        $set: {
          "emailAutomation.enabled": true,
          "emailAutomation.pausedAt": null,
          "emailAutomation.updatedAt": new Date(),
        },
      },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ message: "Company not found." });
    res.json({ message: `Email automation resumed for ${updated.company}.`, company: updated });
  } catch (err) {
    res.status(500).json({ message: "Failed to resume email automation", error: err.message });
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 6. AUTOMATION HISTORY & MANUAL RETRY
// ───────────────────────────────────────────────────────────────────────────
router.get("/manage/automation-history", async (req, res) => {
  try {
    let recentRuns = [];
    let recentEmails = [];
    let missedSchedules = [];
    if (monthlyDB?.readyState === 1) {
      const AutomationRun = getAutomationRunModel();
      const EmailDelivery = getEmailDeliveryModel();
      recentRuns = await AutomationRun.find().sort({ startedAt: -1 }).limit(30).lean();
      recentEmails = await EmailDelivery.find().sort({ updatedAt: -1 }).limit(30).lean();
      missedSchedules = detectMissedSchedules(new Date(), recentRuns);
    }

    const ist = getISTDateParts();
    const upcomingSchedules = [
      { label: "Placement Daily Snapshot Capture", timeIST: "4:00 PM IST (Daily)", cronUTC: "30 10 * * *" },
      { label: "Placement Daily Report Email", timeIST: "4:15 PM IST (Daily)", cronUTC: "45 10 * * *" },
      { label: "Academic Monthly Stats", timeIST: "6:00 PM IST (Days 2, 4, 11, 18, 25)", cronUTC: "30 12 {2,4,11,18,25} * *" },
      { label: "Academic Monthly Email", timeIST: "7:00 PM IST (Day 2)", cronUTC: "30 13 2 * *" },
    ];

    res.json({ istTime: ist, upcomingSchedules, missedSchedules, recentRuns, recentEmails });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch automation history", error: err.message });
  }
});

router.post("/manage/automation-history/retry", async (req, res) => {
  try {
    const job = req.body?.job;
    const slug = req.body?.slug || null;
    const periodKey = req.body?.periodKey || null;

    if (job === "placement-capture") {
      const result = await runScheduledPlacementCapture({ slugFilter: slug, periodKey });
      return res.json(result);
    }
    if (job === "placement-email") {
      // Never auto-resends already accepted emails (forceEmail stays false)
      const result = await runScheduledPlacementEmail({ slugFilter: slug, periodKey, forceEmail: false });
      return res.json(result);
    }
    if (job === "academic-stats") {
      runReportProcess(req.body?.dayOverride || null, req.body?.weekNumber || null, { triggerSource: "manual" })
        .catch((err) => console.error("Retry academic stats failed:", err.message));
      return res.json({ status: "processing", job });
    }
    if (job === "academic-email") {
      sendAllMonthlyReports(null, req.body?.month || null, { triggerSource: "manual", force: false })
        .catch((err) => console.error("Retry academic email failed:", err.message));
      return res.json({ status: "processing", job });
    }

    return res.status(400).json({ message: "Unsupported retry job type." });
  } catch (err) {
    res.status(500).json({ message: "Retry failed", error: err.message });
  }
});

export default router;
