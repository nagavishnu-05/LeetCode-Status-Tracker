import cron from "node-cron";
import { runReportProcess, sendAllMonthlyReports } from "./reportService.js";
import { getISTDateParts } from "../utils/dateUtils.js";

/**
 * Initializes optional in-process node-cron jobs.
 *
 * Production policy:
 * GitHub Actions (.github/workflows/monthly-reports.yml) is the PRIMARY scheduler
 * because Render free-tier web services sleep after inactivity.
 * In-process node-cron is disabled by default unless ENABLE_INTERNAL_CRON="true"
 * to prevent redundant overlapping executions.
 */
export function initCronJobs() {
  const enableInternalCron = process.env.ENABLE_INTERNAL_CRON === "true";

  if (!enableInternalCron) {
    console.log(
      "ℹ️  Internal node-cron scheduler is DISABLED (ENABLE_INTERNAL_CRON != 'true'). GitHub Actions is the primary scheduler."
    );
    return { active: false, reason: "disabled_by_config" };
  }

  // Optional Cron Job 1: Run every day at 6:00 PM IST (only executes on days 2, 4, 11, 18, 25)
  cron.schedule(
    "00 18 * * *",
    async () => {
      const ist = getISTDateParts();
      console.log(`\n${"=".repeat(60)}`);
      console.log(`⏱️  CRON JOB TRIGGERED: Weekly/Monthly Stats Check`);
      console.log(`🕐 Trigger Time (IST): ${ist.day}/${ist.monthIndex + 1}/${ist.year} ${String(ist.hour).padStart(2, "0")}:${String(ist.minute).padStart(2, "0")}`);
      console.log(`${"=".repeat(60)}\n`);

      try {
        const result = await runReportProcess(null, null, { triggerSource: "cron" });
        console.log(`✅ Stats cron finished with status: ${result?.status || "unknown"}\n`);
      } catch (error) {
        console.error(`❌ Weekly/Daily stats collection failed:`, error.message);
      }
    },
    { timezone: "Asia/Kolkata" }
  );

  // Optional Cron Job 2: Run on 2nd of every month at 6:30 PM IST (Monthly Summary Email)
  cron.schedule(
    "30 18 2 * *",
    async () => {
      const ist = getISTDateParts();
      console.log(`\n${"=".repeat(60)}`);
      console.log(`📧  CRON JOB TRIGGERED: Monthly Summary Email Delivery`);
      console.log(`🕐 Trigger Time (IST): ${ist.day}/${ist.monthIndex + 1}/${ist.year} ${String(ist.hour).padStart(2, "0")}:${String(ist.minute).padStart(2, "0")}`);
      console.log(`${"=".repeat(60)}\n`);

      try {
        const result = await sendAllMonthlyReports(null, null, { triggerSource: "cron" });
        console.log(`✅ Monthly email cron finished with status: ${result?.status || "unknown"}\n`);
      } catch (error) {
        console.error(`❌ Monthly summary email process failed:`, error.message);
      }
    },
    { timezone: "Asia/Kolkata" }
  );

  console.log(
    `✅ Internal Cron Status: ACTIVE (18:00 IST DAILY STATS CHECK | 18:30 IST DAY 2 EMAIL | AUTO-CLEANUP DISABLED)`
  );
  return { active: true };
}
