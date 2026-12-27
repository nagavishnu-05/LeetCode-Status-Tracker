import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { monthlyDB } from "../config/db.js";
import {
  ACADEMIC_STUDENT_TEMPLATE_HEADERS,
  PLACEMENT_STUDENT_TEMPLATE_HEADERS,
  generateAcademicStudentTemplate,
  generatePlacementStudentTemplate,
  validateAcademicStudentRows,
  validatePlacementStudentRows,
} from "../services/excelImportService.js";
import {
  issueAdminSessionToken,
  verifyAdminSessionToken,
  issueStaffSessionToken,
} from "../services/staffAuthService.js";
import { verifyAdminPanelAccess } from "../middleware/adminAuth.js";
import {
  isCompanyEmailEnabled,
  runScheduledPlacementCapture,
  runScheduledPlacementEmail,
} from "../services/groupDailyPipeline.js";
import { resolveGroupRecipients } from "../services/groupEmailService.js";
import { sortStudentsNaturally } from "../utils/sortUtils.js";

describe("Admin Panel, Excel Templates & Fixed 4:00/4:15 Scheduling", () => {
  it("generates Academic & Placement Excel templates with headers ONLY and zero sample rows", async () => {
    const acadBuf = await generateAcademicStudentTemplate();
    const acadWb = new ExcelJS.Workbook();
    await acadWb.xlsx.load(acadBuf);
    const acadWs = acadWb.worksheets[0];
    assert.equal(acadWs.rowCount, 1); // Headers ONLY
    const acadHeaders = [];
    acadWs.getRow(1).eachCell((cell) => acadHeaders.push(cell.value));
    assert.deepEqual(acadHeaders, ACADEMIC_STUDENT_TEMPLATE_HEADERS);

    const plcBuf = await generatePlacementStudentTemplate();
    const plcWb = new ExcelJS.Workbook();
    await plcWb.xlsx.load(plcBuf);
    const plcWs = plcWb.worksheets[0];
    assert.equal(plcWs.rowCount, 1); // Headers ONLY
    const plcHeaders = [];
    plcWs.getRow(1).eachCell((cell) => plcHeaders.push(cell.value));
    assert.deepEqual(plcHeaders, PLACEMENT_STUDENT_TEMPLATE_HEADERS);
  });

  it("validates academic Excel import rows (valid, duplicate in DB, duplicate in file, invalid)", () => {
    const existing = new Set(["2023:23CSEA01"]);
    const rows = [
      { _rowNumber: 2, rollNo: "23CSEA02", registerNo: "913123104002", name: "Valid Student", className: "A", batchYear: 2023, leetcodeLink: "https://leetcode.com/u/valid_user/" },
      { _rowNumber: 3, rollNo: "23CSEA01", registerNo: "913123104001", name: "Existing DB", className: "A", batchYear: 2023, leetcodeLink: "" },
      { _rowNumber: 4, rollNo: "23CSEA02", registerNo: "913123104002", name: "Dup In File", className: "A", batchYear: 2023, leetcodeLink: "" },
      { _rowNumber: 5, rollNo: "", registerNo: "bad", name: "", className: "Z", batchYear: 1999, leetcodeLink: "https://evil.com/x" },
    ];
    const res = validateAcademicStudentRows(rows, existing, 2023);
    assert.equal(res.validRows.length, 1);
    assert.equal(res.duplicateRows.length, 2);
    assert.equal(res.invalidRows.length, 1);
    assert.equal(res.canCommit, true);
  });

  it("validates placement Excel import rows and rejects duplicate usernames", () => {
    const existing = new Set(["existing_user"]);
    const rows = [
      { _rowNumber: 2, name: "New Member", leetcodeLink: "https://leetcode.com/u/new_member/" },
      { _rowNumber: 3, name: "Already Member", leetcodeLink: "https://leetcode.com/u/EXISTING_USER/" },
      { _rowNumber: 4, name: "Invalid", leetcodeLink: "https://notleetcode.com/foo" },
    ];
    const res = validatePlacementStudentRows(rows, existing);
    assert.equal(res.validRows.length, 1);
    assert.equal(res.duplicateRows.length, 1);
    assert.equal(res.invalidRows.length, 1);
  });

  it("accepts admin:manage token on admin panel routes and REJECTS placement:read staff tokens", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevPwd = process.env.ADMIN_PANEL_PASSWORD;
    try {
      process.env.NODE_ENV = "production";
      process.env.ADMIN_PANEL_PASSWORD = "test-admin-password";

      const adminToken = issueAdminSessionToken("admin").token;
      assert.equal(verifyAdminSessionToken(adminToken).valid, true);

      let adminAllowed = false;
      verifyAdminPanelAccess(
        { headers: { "x-admin-token": adminToken } },
        { status() { return this; }, json() { return this; } },
        () => { adminAllowed = true; }
      );
      assert.equal(adminAllowed, true);

      // Staff read token MUST be rejected!
      const staffToken = issueStaffSessionToken("Mr. G. Vinoth Chakkaravarthy").token;
      let staffStatus = 200;
      let staffAllowed = false;
      verifyAdminPanelAccess(
        { headers: { "x-admin-token": staffToken, authorization: `Bearer ${staffToken}` } },
        { status(c) { staffStatus = c; return this; }, json() { return this; } },
        () => { staffAllowed = true; }
      );
      assert.equal(staffAllowed, false);
      assert.equal(staffStatus, 401);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevPwd === undefined) delete process.env.ADMIN_PANEL_PASSWORD;
      else process.env.ADMIN_PANEL_PASSWORD = prevPwd;
    }
  });

  it("runs 4:00 PM capture with sendEmail=false and 4:15 PM email from stored snapshots only", async () => {
    const companies = [
      { slug: "hcl-2026", company: "HCL", active: true, archived: false, emailAutomation: { enabled: true } },
      { slug: "tcs-2027", company: "TCS", active: true, archived: false, emailAutomation: { enabled: false } },
    ];
    const mockGroupModel = {
      find: () => ({ sort: () => ({ lean: async () => companies }) }),
    };

    const captureCalls = [];
    const captureRes = await runScheduledPlacementCapture({
      periodKey: "2026-12-27",
      useDbLock: false,
      GroupModel: mockGroupModel,
      pipelineFn: async (slug, opts) => {
        captureCalls.push({ slug, sendEmail: opts.sendEmail });
        return { status: "completed" };
      },
    });
    assert.equal(captureRes.scheduledTimeIST, "16:00");
    assert.equal(captureCalls.length, 2);
    assert.equal(captureCalls.every((c) => c.sendEmail === false), true);

    const emailCalls = [];
    const emailRes = await runScheduledPlacementEmail({
      periodKey: "2026-12-27",
      useDbLock: false,
      GroupModel: mockGroupModel,
      pipelineFn: async (slug, opts) => {
        emailCalls.push({ slug, sendEmail: opts.sendEmail, emailOnlyRetry: opts.emailOnlyRetry });
        return { status: "completed" };
      },
    });
    assert.equal(emailRes.scheduledTimeIST, "16:15");
    assert.equal(emailCalls.length, 1); // TCS skipped because paused/disabled!
    assert.equal(emailCalls[0].slug, "hcl-2026");
    assert.equal(emailCalls[0].emailOnlyRetry, true); // Uses stored 4:00 PM snapshot only!
  });

  it("detects duplicate registerNo, duplicate LeetCode username, and extracts sectionsDetected", () => {
    const existing = {
      rollNos: new Set(["2026:26CSEA01"]),
      registerNos: new Set(["2026:913126104001"]),
      leetcodeUsernames: new Set(["2026:existing_lc"]),
    };
    const rows = [
      { _rowNumber: 2, rollNo: "26CSEA02", registerNo: "913126104002", name: "Alice", className: "A", batchYear: 2026, leetcodeLink: "https://leetcode.com/u/alice_new/" },
      { _rowNumber: 3, rollNo: "26CSEB01", registerNo: "913126104003", name: "Bob", className: "B", batchYear: 2026, leetcodeLink: "https://leetcode.com/u/bob_new/" },
      { _rowNumber: 4, rollNo: "26CSEA03", registerNo: "913126104001", name: "Dup Reg", className: "A", batchYear: 2026, leetcodeLink: "https://leetcode.com/u/uniq1/" },
      { _rowNumber: 5, rollNo: "26CSEA04", registerNo: "913126104004", name: "Dup LC", className: "A", batchYear: 2026, leetcodeLink: "https://leetcode.com/u/EXISTING_LC/" },
      { _rowNumber: 6, rollNo: "26CSEA05", registerNo: "913126104005", name: "Dup LC In File", className: "A", batchYear: 2026, leetcodeLink: "https://leetcode.com/u/alice_new/" },
    ];
    const res = validateAcademicStudentRows(rows, existing, 2026);
    assert.equal(res.validRows.length, 2);
    assert.deepEqual(res.sectionsDetected, ["A", "B"]);
    assert.equal(res.duplicateRows.length, 3);
    assert.equal(res.duplicateRows[0].reason, "duplicate_registerNo_in_db");
    assert.equal(res.duplicateRows[1].reason, "duplicate_leetcode_in_db");
    assert.equal(res.duplicateRows[2].reason, "duplicate_leetcode_in_file");
  });

  it("evaluates per-company email enabled status and recipient isolation", () => {
    assert.equal(isCompanyEmailEnabled({ slug: "hcl-2026", active: true, archived: false }), true);
    assert.equal(isCompanyEmailEnabled({ slug: "hcl-2026", active: true, archived: false, emailAutomation: { enabled: false } }), false);
    assert.equal(isCompanyEmailEnabled({ slug: "tcs-2027", active: true, archived: false, emailAutomation: { enabled: false } }), false);
    assert.equal(isCompanyEmailEnabled({ slug: "tcs-2027", active: true, archived: true, emailAutomation: { enabled: true } }), false);

    assert.deepEqual(
      resolveGroupRecipients({ slug: "tcs-2027", emailAutomation: { recipients: ["tcs@vcet.ac.in"] } }),
      ["tcs@vcet.ac.in"]
    );
  });

  it("sorts roll numbers naturally (1, 2, 3, 10) and falls back to name for external students", () => {
    const list = [
      { rollNo: "23CSEA10", name: "Ten" },
      { rollNo: null, displayName: "Zoe External" },
      { rollNo: "23CSEA2", name: "Two" },
      { rollNo: "23CSEA1", name: "One" },
      { rollNo: null, displayName: "Amy External" },
      { rollNo: "23CSEA3", name: "Three" },
    ];
    const sorted = sortStudentsNaturally(list);
    assert.deepEqual(
      sorted.map((s) => s.rollNo || s.displayName),
      ["23CSEA1", "23CSEA2", "23CSEA3", "23CSEA10", "Amy External", "Zoe External"]
    );
  });
});

after(async () => {
  if (monthlyDB && monthlyDB.readyState !== 0) {
    await monthlyDB.close();
  }
});
