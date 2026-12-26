import ExcelJS from "exceljs";
import { getISTDateParts } from "../utils/dateUtils.js";

/**
 * Utility to get Roman Year numerals based on batch year (using IST date).
 */
export function getRomanYear(batchYear, referenceDate = new Date()) {
    const ist = getISTDateParts(referenceDate);
    const currentYear = ist.year;
    const currentMonth = ist.monthIndex; // 0-11
    const joinYear = parseInt(batchYear, 10);
    if (isNaN(joinYear)) return "";
    let studyYear = currentYear - joinYear;
    if (currentMonth >= 5) studyYear += 1;
    const numerals = ["", "I", "II", "III", "IV"];
    return numerals[Math.min(Math.max(studyYear, 1), 4)];
}

/**
 * Safely computes the monthly delta from the highest available valid week
 * relative to startTotal, regardless of array insertion order.
 */
export function calculateMonthlyDelta(student) {
    const weeks = (student.weeklyPerformance || [])
        .filter((w) => w && !w.statsUnavailable && w.solved && typeof w.solved.total === "number")
        .sort((a, b) => a.weekNumber - b.weekNumber);

    if (weeks.length === 0) return 0;
    const latestTotal = weeks[weeks.length - 1].solved.total;
    const delta = latestTotal - (student.startTotal || 0);
    return Math.max(0, delta);
}

/**
 * Generates a monthly LeetCode status Excel report.
 */
export async function generateMonthlyExcel(reportData, className, batchYear, month) {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Monthly Report");

    const romanYear = getRomanYear(batchYear);
    const title = `${romanYear} YEAR B.E. CSE - ${className} SECTION | LEETCODE STATUS - ${month?.toUpperCase()}`;

    // 1. Add Title Header
    worksheet.mergeCells("A1:I1");
    const titleCell = worksheet.getCell("A1");
    titleCell.value = title;
    titleCell.font = { bold: true, size: 14 };
    titleCell.alignment = { horizontal: "center", vertical: "middle" };

    // 2. Define Headers
    const headers = [
        "Roll No",
        "Student Name",
        "Week 1",
        "Week 2",
        "Week 3",
        "Week 4",
        "Week 5",
        "Total Count",
        "Performance Status"
    ];

    const headerRow = worksheet.addRow(headers);
    headerRow.eachCell((cell) => {
        cell.font = { bold: true };
        cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFE0E0E0" }
        };
        cell.border = {
            top: { style: "thin" },
            left: { style: "thin" },
            bottom: { style: "thin" },
            right: { style: "thin" }
        };
    });

    // 3. Add Data
    reportData.forEach((student) => {
        const rowData = [
            student.rollNo,
            student.name.toUpperCase(),
            ...[1, 2, 3, 4, 5].map(week => {
                const wk = student.weeklyPerformance?.find(w => w.weekNumber === week);
                if (!wk) return "-";
                if (wk.statsUnavailable) return "N/A";
                return wk.solved.total;
            }),
            calculateMonthlyDelta(student),
            student.overallStatus || "Average"
        ];

        const row = worksheet.addRow(rowData);
        row.eachCell((cell) => {
            cell.border = {
                top: { style: "thin" },
                left: { style: "thin" },
                bottom: { style: "thin" },
                right: { style: "thin" }
            };
        });
    });

    // 4. Adjust column widths
    worksheet.columns = [
        { width: 15 }, // Roll No
        { width: 30 }, // Student Name
        { width: 12 }, // Week 1
        { width: 12 }, // Week 2
        { width: 12 }, // Week 3
        { width: 12 }, // Week 4
        { width: 12 }, // Week 5
        { width: 15 }, // Total Count
        { width: 20 }, // Status
    ];

    // 5. Add Signatures
    const emptyRow = worksheet.addRow([]);
    const signatureRow = worksheet.addRow([]);
    signatureRow.getCell(2).value = "Placement Coordinator Signature";
    signatureRow.getCell(8).value = "Head of the Department Signature";
    signatureRow.eachCell((cell) => {
        cell.font = { bold: true };
    });

    // Write to buffer
    const buffer = await workbook.xlsx.writeBuffer();
    return buffer;
}
