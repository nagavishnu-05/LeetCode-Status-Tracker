import express from "express";
import Staff from "../models/Staff.js";
import { getStudentModel } from "../models/Student.js";
import {
  verifyStaffCredentials,
  issueStaffSessionToken,
} from "../services/staffAuthService.js";
import { sortStudentsNaturally } from "../utils/sortUtils.js";

const router = express.Router();

// Server-side staff verification (issues short-lived placement:read session token)
router.post("/verify", (req, res) => {
  const { staffName, password } = req.body || {};
  if (!staffName || !password) {
    return res.status(400).json({ verified: false, message: "Staff name and password are required." });
  }
  if (!verifyStaffCredentials(staffName, password)) {
    return res.status(401).json({ verified: false, message: "Invalid credentials" });
  }
  const { token, expiresAt } = issueStaffSessionToken(staffName);
  return res.json({ verified: true, staffName, token, expiresAt });
});

// Get all staff
router.get("/", async (req, res) => {
  try {
    const staffs = await Staff.find({}, "name className batchYear");
    res.json(staffs);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
});

// Get students of a staff by staffId
router.get("/:staffId/students", async (req, res) => {
  try {
    const staff = await Staff.findOne({ name: req.params.staffId });
    if (!staff) return res.status(404).json({ message: "Staff not found" });

    // Get the model for this batch year
    const Student = getStudentModel(staff.batchYear);

    const students = sortStudentsNaturally(
      await Student.find({
        className: staff.className,
      }).lean()
    );

    res.json(students);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Internal Server Error" });
  }
});

// Get unique batchYears and classNames
router.get("/distinct", async (req, res) => {
  try {
    const rawBatchYears = await Staff.distinct("batchYear");
    const classNames = await Staff.distinct("className");

    // Filter batchYears to only include those that HAVE collections in the DB
    const mongoose = (await import("mongoose")).default;
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connection.asPromise();
    }
    const collections = await mongoose.connection.db.listCollections().toArray();
    const existingCollections = collections.map(c => c.name);

    // Lazily process expired batch deletions before listing Academic batches
    const { processExpiredBatchDeletions } = await import("../services/batchDeletionService.js");
    await processExpiredBatchDeletions();

    // Include both Staff batches and newly created/imported Academic batches with real collections
    // Exclude archived and pending-deletion batches immediately from Academic dropdowns
    const { AcademicBatch } = await import("../models/Batch.js");
    const allBatchDocs = await AcademicBatch.find({}, { batchYear: 1, archived: 1, deletionStatus: 1 }).lean();
    const excludedYears = new Set(
      allBatchDocs
        .filter((b) => b.archived || b.deletionStatus === "pending_deletion")
        .map((b) => b.batchYear)
    );
    const combinedYears = new Set([
      ...rawBatchYears,
      ...allBatchDocs.filter((b) => !excludedYears.has(b.batchYear)).map((b) => b.batchYear),
    ]);

    const validBatchYears = Array.from(combinedYears)
      .filter((year) => !excludedYears.has(year) && existingCollections.includes(`${year}-${year + 4}`))
      .sort((a, b) => a - b);

    res.json({ batchYears: validBatchYears, classNames });
  } catch (err) {
    console.error("❌ Error fetching distinct values:", err);
    res.status(500).json({ message: "Internal Server Error" });
  }
});

export default router;
