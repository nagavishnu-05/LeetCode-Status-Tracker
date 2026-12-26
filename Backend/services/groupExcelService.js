import ExcelJS from "exceljs";
import { getISTDateParts } from "../utils/dateUtils.js";

const THIN_BORDER = {
  top: { style: "thin", color: { argb: "FFD1D5DB" } },
  left: { style: "thin", color: { argb: "FFD1D5DB" } },
  bottom: { style: "thin", color: { argb: "FFD1D5DB" } },
  right: { style: "thin", color: { argb: "FFD1D5DB" } },
};

/**
 * Generates an independent placement cohort Excel report (e.g. HCL).
 * Does not expose internal database IDs, existing/external flags, or email addresses.
 *
 * @param {object} params
 * @param {object} params.group
 * @param {Array} params.leaderboard - Ranked student rows from buildLeaderboard()
 * @param {object} params.summary - Cohort summary from buildCohortSummary()
 * @param {string} [params.reportType="cohort"] - daily | weekly | monthly | cohort | custom
 * @param {string} [params.periodLabel="All Time"]
 * @param {Date} [params.generatedAt]
 */
export async function generateGroupExcelReport({
  group,
  leaderboard = [],
  summary = {},
  reportType = "cohort",
  periodLabel = "Current Training Period",
  generatedAt = new Date(),
}) {
  const workbook = new ExcelJS.Workbook();
  const safeName = (group?.company || "Cohort").toUpperCase();
  const worksheet = workbook.addWorksheet(`${safeName} Report`);
  const ist = getISTDateParts(generatedAt);
  const timestamp = `${String(ist.day).padStart(2, "0")}-${String(ist.monthIndex + 1).padStart(2, "0")}-${ist.year} ${String(ist.hour).padStart(2, "0")}:${String(ist.minute).padStart(2, "0")} IST`;

  const typeLabelMap = {
    daily: "DAILY PROGRESS REPORT",
    weekly: "WEEKLY PROGRESS REPORT",
    monthly: "MONTHLY PROGRESS REPORT",
    custom: "CUSTOM RANGE REPORT",
    cohort: "COHORT PERFORMANCE REPORT",
  };
  const titleText = `${(group?.name || safeName).toUpperCase()} — ${typeLabelMap[reportType] || "PERFORMANCE REPORT"}`;

  // Title Row
  worksheet.mergeCells("A1:O1");
  const titleCell = worksheet.getCell("A1");
  titleCell.value = titleText;
  titleCell.font = { bold: true, size: 14, color: { argb: "FFFFFFFF" } };
  titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A8A" } };
  titleCell.alignment = { horizontal: "center", vertical: "middle" };
  worksheet.getRow(1).height = 28;

  // Metadata Row
  worksheet.mergeCells("A2:O2");
  const metaCell = worksheet.getCell("A2");
  metaCell.value = `Cohort: ${group?.name || safeName}  |  Period: ${periodLabel}  |  Generated: ${timestamp}`;
  metaCell.font = { italic: true, size: 10, color: { argb: "FF374151" } };
  metaCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } };
  metaCell.alignment = { horizontal: "center", vertical: "middle" };
  worksheet.getRow(2).height = 20;

  // Header Row
  const headers = [
    "Rank",
    "Student Name",
    "LeetCode Username",
    "Baseline Easy",
    "Baseline Medium",
    "Baseline Hard",
    "Baseline Total",
    "Current Easy",
    "Current Medium",
    "Current Hard",
    "Current Total",
    "Gain Easy",
    "Gain Medium",
    "Gain Hard",
    "Gain Total",
  ];

  const headerRow = worksheet.addRow(headers);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: "FF111827" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = THIN_BORDER;
  });

  // Student Data Rows
  const valOrNA = (v) => (typeof v === "number" ? v : "N/A");
  for (const r of leaderboard) {
    const row = worksheet.addRow([
      r.rank ?? "-",
      r.displayName,
      r.leetcodeUsername,
      valOrNA(r.baseline?.easy),
      valOrNA(r.baseline?.medium),
      valOrNA(r.baseline?.hard),
      valOrNA(r.baseline?.total),
      valOrNA(r.current?.easy),
      valOrNA(r.current?.medium),
      valOrNA(r.current?.hard),
      valOrNA(r.current?.total),
      valOrNA(r.progress?.easy),
      valOrNA(r.progress?.medium),
      valOrNA(r.progress?.hard),
      valOrNA(r.progress?.total),
    ]);

    row.eachCell((cell, colNumber) => {
      cell.border = THIN_BORDER;
      cell.alignment = {
        horizontal: colNumber === 2 || colNumber === 3 ? "left" : "center",
        vertical: "middle",
      };
    });

    // Conditional highlight for Gain Total column (col 15)
    const gainCell = row.getCell(15);
    if (typeof r.progress?.total === "number") {
      if (r.progress.total < 0) {
        gainCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEE2E2" } };
        gainCell.font = { bold: true, color: { argb: "FF991B1B" } };
      } else if (r.progress.total > 0) {
        gainCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCFCE7" } };
        gainCell.font = { bold: true, color: { argb: "FF166534" } };
      }
    } else {
      gainCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
      gainCell.font = { italic: true, color: { argb: "FF92400E" } };
    }
  }

  // Totals Row
  const totalRow = worksheet.addRow([
    "",
    "COHORT TOTAL",
    `${summary.totalMembers ?? leaderboard.length} Students`,
    "",
    "",
    "",
    "",
    summary.totalLifetime?.easy ?? 0,
    summary.totalLifetime?.medium ?? 0,
    summary.totalLifetime?.hard ?? 0,
    summary.totalLifetime?.total ?? 0,
    summary.totalImprovement?.easy ?? 0,
    summary.totalImprovement?.medium ?? 0,
    summary.totalImprovement?.hard ?? 0,
    summary.totalImprovement?.total ?? 0,
  ]);
  totalRow.eachCell((cell) => {
    cell.font = { bold: true, size: 10 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF6FF" } };
    cell.border = THIN_BORDER;
    cell.alignment = { horizontal: "center", vertical: "middle" };
  });
  totalRow.getCell(2).alignment = { horizontal: "left", vertical: "middle" };

  // Average Row
  const avgRow = worksheet.addRow([
    "",
    "AVERAGE IMPROVEMENT",
    `${summary.membersWithBaseline ?? 0} with baseline`,
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    summary.averageImprovement?.easy ?? 0,
    summary.averageImprovement?.medium ?? 0,
    summary.averageImprovement?.hard ?? 0,
    summary.averageImprovement?.total ?? 0,
  ]);
  avgRow.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: "FF1E40AF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
    cell.border = THIN_BORDER;
    cell.alignment = { horizontal: "center", vertical: "middle" };
  });
  avgRow.getCell(2).alignment = { horizontal: "left", vertical: "middle" };

  // Column widths
  worksheet.columns = [
    { width: 7 },
    { width: 26 },
    { width: 22 },
    { width: 12 },
    { width: 14 },
    { width: 12 },
    { width: 13 },
    { width: 12 },
    { width: 14 },
    { width: 12 },
    { width: 13 },
    { width: 11 },
    { width: 12 },
    { width: 11 },
    { width: 12 },
  ];

  return workbook.xlsx.writeBuffer();
}

function formatDDMMYYYY(dateKey) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey || "N/A";
  const [y, m, d] = dateKey.split("-");
  return `${d}-${m}-${y}`;
}

/**
 * Generates the simplified HCL LeetCode Report Excel file matching the original
 * academic comparison report format (12 columns, grouped headers, "Total" row).
 */
export async function generateDailyComparisonExcel({
  group,
  comparison,
}) {
  const workbook = new ExcelJS.Workbook();
  const company = (group?.company || "HCL").toUpperCase();
  const worksheet = workbook.addWorksheet(`${company} LeetCode Report`);

  const prevLabel = formatDDMMYYYY(comparison?.previousDate);
  const currLabel = formatDDMMYYYY(comparison?.reportingDate);

  // Row 1: College Name
  worksheet.mergeCells("A1:K1");
  const collegeCell = worksheet.getCell("A1");
  collegeCell.value = "Velammal College of Engineering and Technology";
  collegeCell.font = { bold: true, size: 15, color: { argb: "FF111827" } };
  collegeCell.alignment = { horizontal: "center", vertical: "middle" };
  worksheet.getRow(1).height = 24;

  // Row 2: Department Name
  worksheet.mergeCells("A2:K2");
  const deptCell = worksheet.getCell("A2");
  deptCell.value = "Department of Computer Science & Engineering";
  deptCell.font = { bold: true, size: 12, color: { argb: "FF374151" } };
  deptCell.alignment = { horizontal: "center", vertical: "middle" };
  worksheet.getRow(2).height = 20;

  // Row 3: Report Title
  worksheet.mergeCells("A3:K3");
  const titleCell = worksheet.getCell("A3");
  titleCell.value = `${company} LeetCode Report`;
  titleCell.font = { bold: true, size: 13, color: { argb: "FFFFFFFF" } };
  titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF111827" } };
  titleCell.alignment = { horizontal: "center", vertical: "middle" };
  worksheet.getRow(3).height = 24;

  // Row 4: Dates
  worksheet.mergeCells("A4:K4");
  const dateCell = worksheet.getCell("A4");
  dateCell.value = `Previous Report Date: ${prevLabel}    |    Current Report Date: ${currLabel}`;
  dateCell.font = { italic: true, size: 11, color: { argb: "FF374151" } };
  dateCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } };
  dateCell.alignment = { horizontal: "center", vertical: "middle" };
  worksheet.getRow(4).height = 20;

  // Row 5–6: Grouped Headers (matching original academic comparison layout)
  const groupHeader = worksheet.addRow([
    "S.No.",
    "Student Name",
    `Previous Report (${prevLabel})`, "", "", "",
    `Current Report (${currLabel})`, "", "", "",
    "Improvement",
  ]);
  const subHeader = worksheet.addRow([
    "", "",
    "Easy", "Medium", "Hard", "Total",
    "Easy", "Medium", "Hard", "Total",
    "",
  ]);

  worksheet.mergeCells("A5:A6");
  worksheet.mergeCells("B5:B6");
  worksheet.mergeCells("C5:F5");
  worksheet.mergeCells("G5:J5");
  worksheet.mergeCells("K5:K6");

  for (const row of [groupHeader, subHeader]) {
    row.height = 22;
    row.eachCell((cell) => {
      cell.font = { bold: true, size: 11, color: { argb: "FF111827" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
      cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
      cell.border = THIN_BORDER;
    });
  }

  const valOrNA = (v) => (typeof v === "number" ? v : "N/A");
  const rows = comparison?.rows || [];

  rows.forEach((r, idx) => {
    const excelRow = worksheet.addRow([
      idx + 1,
      r.displayName,
      valOrNA(r.previous?.easy),
      valOrNA(r.previous?.medium),
      valOrNA(r.previous?.hard),
      valOrNA(r.previous?.total),
      valOrNA(r.current?.easy),
      valOrNA(r.current?.medium),
      valOrNA(r.current?.hard),
      valOrNA(r.current?.total),
      valOrNA(r.improvement?.total),
    ]);
    excelRow.height = 22;

    excelRow.eachCell((cell, colNumber) => {
      cell.font = { size: 11 };
      cell.border = THIN_BORDER;
      cell.alignment = {
        horizontal: colNumber === 2 ? "left" : "center",
        vertical: "middle",
      };
    });

    const impCell = excelRow.getCell(11);
    if (typeof r.improvement?.total === "number") {
      if (r.improvement.total < 0) {
        impCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEE2E2" } };
        impCell.font = { bold: true, size: 11, color: { argb: "FF991B1B" } };
      } else if (r.improvement.total > 0) {
        impCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCFCE7" } };
        impCell.font = { bold: true, size: 11, color: { argb: "FF166534" } };
      }
    } else {
      impCell.font = { italic: true, size: 11, color: { argb: "FF6B7280" } };
    }
  });

  // Total Row (ONLY "Total" — no Cohort Total, no counts, no technical labels)
  const t = comparison?.totals || {};
  const hasComparable = (t.comparableCount ?? 0) > 0;
  const totalRow = worksheet.addRow([
    "",
    "Total",
    hasComparable ? t.previous?.easy : "N/A",
    hasComparable ? t.previous?.medium : "N/A",
    hasComparable ? t.previous?.hard : "N/A",
    hasComparable ? t.previous?.total : "N/A",
    t.current?.easy ?? 0,
    t.current?.medium ?? 0,
    t.current?.hard ?? 0,
    t.current?.total ?? 0,
    hasComparable ? t.improvement?.total : "N/A",
  ]);
  totalRow.height = 24;
  totalRow.eachCell((cell, colNumber) => {
    cell.font = { bold: true, size: 11, color: { argb: "FF111827" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF6FF" } };
    cell.border = THIN_BORDER;
    cell.alignment = { horizontal: colNumber === 2 ? "left" : "center", vertical: "middle" };
  });

  worksheet.columns = [
    { width: 8 },
    { width: 28 },
    { width: 10 }, { width: 11 }, { width: 10 }, { width: 11 },
    { width: 10 }, { width: 11 }, { width: 10 }, { width: 11 },
    { width: 14 },
  ];

  return workbook.xlsx.writeBuffer();
}
