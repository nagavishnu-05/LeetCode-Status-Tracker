import ExcelJS from "exceljs";
import { normalizeLeetCodeUsername } from "./groupTrackingService.js";

export const ACADEMIC_STUDENT_TEMPLATE_HEADERS = [
  "rollNo",
  "registerNo",
  "name",
  "className",
  "batchYear",
  "leetcodeLink",
];

export const PLACEMENT_STUDENT_TEMPLATE_HEADERS = [
  "name",
  "leetcodeLink",
];

/**
 * Generates an Excel sample template containing ONLY the required column headings
 * and ZERO sample student rows.
 */
export async function generateTemplateExcel(headers, sheetName = "Template") {
  const workbook = new ExcelJS.Workbook();
  const ws = workbook.addWorksheet(sheetName);
  const headerRow = ws.addRow(headers);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, size: 11, color: { argb: "FF111827" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = {
      top: { style: "thin", color: { argb: "FFD1D5DB" } },
      left: { style: "thin", color: { argb: "FFD1D5DB" } },
      bottom: { style: "thin", color: { argb: "FFD1D5DB" } },
      right: { style: "thin", color: { argb: "FFD1D5DB" } },
    };
  });
  ws.columns = headers.map((h) => ({ width: Math.max(18, h.length + 8) }));
  return workbook.xlsx.writeBuffer();
}

export async function generateAcademicStudentTemplate() {
  return generateTemplateExcel(ACADEMIC_STUDENT_TEMPLATE_HEADERS, "Academic Students");
}

export async function generatePlacementStudentTemplate() {
  return generateTemplateExcel(PLACEMENT_STUDENT_TEMPLATE_HEADERS, "Placement Students");
}

/**
 * Parses an uploaded base64 .xlsx buffer into row objects using the first row as headers.
 */
export async function parseExcelBase64(base64Content) {
  if (!base64Content || typeof base64Content !== "string") {
    throw new Error("Excel file content (base64) is required.");
  }
  const cleanBase64 = base64Content.includes(",") ? base64Content.split(",").pop() : base64Content;
  const buffer = Buffer.from(cleanBase64, "base64");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const ws = workbook.worksheets[0];
  if (!ws) throw new Error("Excel workbook contains no worksheet.");

  const headerRow = ws.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    headers[colNumber] = String(cell.value ?? "").trim();
  });

  const rows = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const obj = { _rowNumber: r };
    let hasAnyValue = false;
    headers.forEach((h, colNumber) => {
      if (!h) return;
      const rawVal = row.getCell(colNumber).value;
      const val =
        rawVal && typeof rawVal === "object" && "text" in rawVal
          ? String(rawVal.text).trim()
          : String(rawVal ?? "").trim();
      if (val) hasAnyValue = true;
      obj[h] = val;
    });
    if (hasAnyValue) rows.push(obj);
  }

  return { headers: headers.filter(Boolean), rows };
}

/**
 * Validates LeetCode profile URL or username.
 */
export function isValidLeetCodeInput(value) {
  if (!value || typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.includes("http")) {
    if (!/^https?:\/\/(www\.)?leetcode\.com\//i.test(trimmed)) return false;
  }
  const username = normalizeLeetCodeUsername(trimmed);
  return /^[a-z0-9_-]{1,64}$/i.test(username);
}

/**
 * Validates academic student rows for preview/import.
 * Detects duplicates across rollNo, registerNo, and normalized LeetCode username
 * (both within the uploaded file and against existing DB records).
 * Never overwrites existing records.
 *
 * Accepts either a Set of rollNos (legacy) or an object:
 *   { rollNos: Set, registerNos: Set, leetcodeUsernames: Set }
 */
export function validateAcademicStudentRows(rows = [], existingInput = new Set(), defaultBatchYear = null) {
  const existingRollNos =
    existingInput instanceof Set ? existingInput : existingInput?.rollNos || new Set();
  const existingRegisterNos =
    existingInput instanceof Set ? new Set() : existingInput?.registerNos || new Set();
  const existingUsernames =
    existingInput instanceof Set ? new Set() : existingInput?.leetcodeUsernames || new Set();

  const seenRollNos = new Set();
  const seenRegisterNos = new Set();
  const seenUsernames = new Set();
  const sectionsSet = new Set();
  const validRows = [];
  const invalidRows = [];
  const duplicateRows = [];

  rows.forEach((raw, idx) => {
    const rowNumber = raw._rowNumber ?? idx + 2;
    const rollNo = String(raw.rollNo || "").trim().toUpperCase();
    const registerNo = String(raw.registerNo || "").trim();
    const name = String(raw.name || "").trim();
    const className = String(raw.className || "").trim().toUpperCase();
    const batchYear = Number(raw.batchYear || defaultBatchYear);
    const leetcodeLink = String(raw.leetcodeLink || "").trim();
    const leetcodeUsername = leetcodeLink ? normalizeLeetCodeUsername(leetcodeLink) : "";

    const errors = [];
    if (!rollNo) errors.push("Missing rollNo");
    if (!registerNo) errors.push("Missing registerNo");
    if (!name) errors.push("Missing name");
    if (!["A", "B", "C", "D"].includes(className)) errors.push("Invalid className (expected A, B, C, or D)");
    if (!Number.isInteger(batchYear) || batchYear < 2015 || batchYear > 2050) errors.push("Invalid batchYear");
    if (leetcodeLink && !isValidLeetCodeInput(leetcodeLink)) errors.push("Invalid leetcodeLink");

    if (errors.length > 0) {
      invalidRows.push({ rowNumber, rollNo, registerNo, name, className, errors });
      return;
    }

    const rollKey = `${batchYear}:${rollNo}`;
    const regKey = `${batchYear}:${registerNo.toUpperCase()}`;
    const userKey = leetcodeUsername ? `${batchYear}:${leetcodeUsername}` : "";

    if (existingRollNos.has(rollKey) || existingRollNos.has(rollNo)) {
      duplicateRows.push({ rowNumber, rollNo, registerNo, name, className, reason: "duplicate_rollNo_in_db" });
      return;
    }
    if (existingRegisterNos.has(regKey) || existingRegisterNos.has(registerNo.toUpperCase())) {
      duplicateRows.push({ rowNumber, rollNo, registerNo, name, className, reason: "duplicate_registerNo_in_db" });
      return;
    }
    if (userKey && (existingUsernames.has(userKey) || existingUsernames.has(leetcodeUsername))) {
      duplicateRows.push({ rowNumber, rollNo, registerNo, name, className, leetcodeUsername, reason: "duplicate_leetcode_in_db" });
      return;
    }
    if (seenRollNos.has(rollKey)) {
      duplicateRows.push({ rowNumber, rollNo, registerNo, name, className, reason: "duplicate_rollNo_in_file" });
      return;
    }
    if (seenRegisterNos.has(regKey)) {
      duplicateRows.push({ rowNumber, rollNo, registerNo, name, className, reason: "duplicate_registerNo_in_file" });
      return;
    }
    if (userKey && seenUsernames.has(userKey)) {
      duplicateRows.push({ rowNumber, rollNo, registerNo, name, className, leetcodeUsername, reason: "duplicate_leetcode_in_file" });
      return;
    }

    seenRollNos.add(rollKey);
    seenRegisterNos.add(regKey);
    if (userKey) seenUsernames.add(userKey);
    sectionsSet.add(className);

    validRows.push({
      rowNumber,
      rollNo,
      registerNo,
      name,
      className,
      batchYear,
      leetcodeUsername: leetcodeUsername || null,
      leetcodeLink: leetcodeLink
        ? leetcodeLink.startsWith("http")
          ? leetcodeLink
          : `https://leetcode.com/u/${leetcodeUsername}/`
        : null,
    });
  });

  return {
    totalRows: rows.length,
    sectionsDetected: Array.from(sectionsSet).sort(),
    validRows,
    invalidRows,
    duplicateRows,
    canCommit: validRows.length > 0,
  };
}

/**
 * Validates placement student rows for preview/import.
 */
export function validatePlacementStudentRows(rows = [], existingUsernames = new Set()) {
  const seenInFile = new Set();
  const validRows = [];
  const invalidRows = [];
  const duplicateRows = [];

  rows.forEach((raw, idx) => {
    const rowNumber = raw._rowNumber ?? idx + 2;
    const name = String(raw.name || "").trim();
    const leetcodeLink = String(raw.leetcodeLink || raw.leetcodeUsername || "").trim();
    const username = normalizeLeetCodeUsername(leetcodeLink);

    const errors = [];
    if (!name) errors.push("Missing name");
    if (!leetcodeLink || !isValidLeetCodeInput(leetcodeLink)) errors.push("Invalid or missing leetcodeLink");

    if (errors.length > 0) {
      invalidRows.push({ rowNumber, name, leetcodeLink, errors });
      return;
    }

    if (existingUsernames.has(username)) {
      duplicateRows.push({ rowNumber, name, leetcodeUsername: username, reason: "already_member" });
      return;
    }
    if (seenInFile.has(username)) {
      duplicateRows.push({ rowNumber, name, leetcodeUsername: username, reason: "duplicate_in_file" });
      return;
    }

    seenInFile.add(username);
    validRows.push({
      rowNumber,
      name,
      leetcodeUsername: username,
      leetcodeLink: leetcodeLink.startsWith("http")
        ? leetcodeLink
        : `https://leetcode.com/u/${username}/`,
    });
  });

  return {
    totalRows: rows.length,
    validRows,
    invalidRows,
    duplicateRows,
    canCommit: validRows.length > 0,
  };
}
