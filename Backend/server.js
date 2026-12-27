import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import mongoose from "mongoose";
import connectDB, { monthlyDB } from "./config/db.js";
import staffRoutes from "./routes/staffRoutes.js";
import studentRoutes from "./routes/studentRoutes.js";
import leetcodeRoutes from "./routes/leetcodeRoutes.js";
import reportRoutes from "./routes/reportRoutes.js";
import roundsRoutes from "./routes/roundsRoutes.js";
import monthlyReportRoutes from "./routes/monthlyReportRoutes.js";
import legacyMonthlyRoutes from "./routes/legacyMonthlyRoutes.js";
import groupRoutes from "./routes/groupRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import { initCronJobs } from "./services/cronService.js";
import {
  runReportProcess,
  sendAllMonthlyReports,
  cleanupMonthlyDatabase,
  getAutomationStatus,
  getActiveJobs,
} from "./services/reportService.js";
import { verifyEmailTransport } from "./services/emailService.js";
import { verifyAdminSecret } from "./middleware/adminAuth.js";
import { processExpiredBatchDeletions } from "./services/batchDeletionService.js";
import { getISTDateParts, SCHEDULED_REPORT_DAYS } from "./utils/dateUtils.js";

dotenv.config();
const app = express();

const allowedOrigins = [
  "http://localhost:5173",
  "https://leet-code-status-tracker.vercel.app",
];

app.use(express.json());
app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Not allowed by CORS"));
      }
    },
    credentials: true,
  })
);

// Connect to Database & lazily finalize any pending batch deletions expired while sleeping
connectDB().then(() => {
  processExpiredBatchDeletions()
    .then((res) => {
      if (res.deletedCount > 0) {
        console.log(`🧹 Finalized ${res.deletedCount} expired pending batch deletion(s) on startup.`);
      }
    })
    .catch((err) => console.warn("⚠️ Startup batch deletion cleanup warning:", err.message));
});

// Initialize optional internal cron jobs (disabled by default; GitHub Actions is primary scheduler)
const cronState = initCronJobs();

// API Routes
app.use("/staffs", staffRoutes);
app.use("/students", studentRoutes);
app.use("/api", leetcodeRoutes);
app.use("/report", reportRoutes);
app.use("/rounds", roundsRoutes);
app.use("/monthly-report", monthlyReportRoutes);
app.use("/legacy-monthly", legacyMonthlyRoutes);
app.use("/api/groups", groupRoutes);
app.use("/api/admin", adminRoutes);

// Health check endpoint to prevent Render from spinning down and verify DB readiness
app.get("/health", (req, res) => {
  const ist = getISTDateParts();
  res.json({
    status: "healthy",
    timestamp: new Date().toISOString(),
    istTime: `${ist.day}/${ist.monthIndex + 1}/${ist.year} ${String(ist.hour).padStart(2, "0")}:${String(ist.minute).padStart(2, "0")}`,
    cronActive: Boolean(cronState?.active),
    primaryScheduler: "github_actions",
    nextReportDays: SCHEDULED_REPORT_DAYS,
    dbStatus: {
      vcetConnected: mongoose.connection?.readyState === 1,
      monthlyConnected: monthlyDB?.readyState === 1,
    },
    activeJobs: getActiveJobs(),
  });
});

// Read-only automation status & execution log endpoint
app.get("/api/admin/automation-status", verifyAdminSecret, async (req, res) => {
  try {
    const status = await getAutomationStatus();
    res.json(status);
  } catch (err) {
    console.error("Error fetching automation status:", err.message);
    res.status(500).json({ message: "Failed to fetch automation status", error: err.message });
  }
});

// Safe SMTP verification endpoint (never sends an email)
app.post("/api/admin/verify-email", verifyAdminSecret, async (req, res) => {
  try {
    const result = await verifyEmailTransport();
    res.status(result.ok ? 200 : 503).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Admin Manual / Scheduled Trigger Endpoint
app.all("/api/admin/trigger-report", verifyAdminSecret, async (req, res) => {
  try {
    const dayOverride = req.query?.dayOverride || req.body?.dayOverride || null;
    const weekNumber = req.query?.weekNumber || req.body?.weekNumber || null;
    const type = req.query?.type || req.body?.type || "stats"; // 'stats' | 'email' | 'cleanup'
    const month = req.query?.month || req.body?.month || null;
    const force = req.query?.force === "true" || req.body?.force === true;
    const triggerSource = req.body?.triggerSource || "manual";

    if (type === "email") {
      console.log(`🔌 Email trigger received (Source: ${triggerSource}, Month: ${month || "Previous"}, Day Override: ${dayOverride || "None"}, Force: ${force})`);
      sendAllMonthlyReports(dayOverride, month, { triggerSource, force })
        .then((result) => console.log(`✅ Background email process finished (${result?.status}).`))
        .catch((err) => console.error("❌ Background email process failed:", err.message));

      return res.json({
        message: `Monthly report email process for ${month || "previous month"} started in the background.`,
        status: "processing",
        type: "email",
      });
    }

    if (type === "cleanup") {
      const confirmDestructive =
        req.query?.confirmDestructive === "true" || req.body?.confirmDestructive === true;
      if (!confirmDestructive) {
        return res.status(400).json({
          status: "rejected",
          message:
            "Monthly database cleanup is disabled by default to preserve historical records. Pass confirmDestructive: true only if you explicitly intend to wipe all monthly collections.",
        });
      }

      console.log(`🔌 Confirmed CLEANUP trigger received (Source: ${triggerSource})`);
      cleanupMonthlyDatabase({ confirmDestructive: true, triggerSource })
        .then((result) => console.log("✅ Background cleanup process finished:", result))
        .catch((err) => console.error("❌ Background cleanup process failed:", err.message));

      return res.json({
        message: "Monthly database cleanup process started in the background.",
        status: "processing",
        type: "cleanup",
      });
    }

    console.log(`🔌 Stats trigger received (Source: ${triggerSource}, Day: ${dayOverride || "Today IST"}, Week: ${weekNumber || "Auto"}, Month: ${month || "Auto"})`);

    runReportProcess(dayOverride, weekNumber, { triggerSource, monthOverride: month })
      .then((result) => console.log(`✅ Background report generation finished (${result?.status}).`))
      .catch((err) => console.error("❌ Background report generation failed:", err.message));

    res.json({
      message: "Report generation process started in the background. Check /api/admin/automation-status for progress.",
      status: "processing",
      type: "stats",
    });
  } catch (err) {
    console.error("Error details:", err.stack);
    res.status(500).json({ message: "Failed to trigger report process", error: err.message });
  }
});

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`\n${"=".repeat(60)}`);
  console.log(`🚀 Server running on port ${PORT}`);

  const ist = getISTDateParts();
  console.log(`🕐 Current IST Time: ${ist.day}/${ist.monthIndex + 1}/${ist.year} ${String(ist.hour).padStart(2, "0")}:${String(ist.minute).padStart(2, "0")}`);
  console.log(`📍 Current IST Day: ${ist.day}`);

  const nextDay = SCHEDULED_REPORT_DAYS.find((day) => day > ist.day) || SCHEDULED_REPORT_DAYS[0];
  console.log(`📆 Next Scheduled Report: ${nextDay}${nextDay === 1 ? "st" : nextDay === 2 ? "nd" : nextDay === 3 ? "rd" : "th"} at 6:00 PM IST`);
  if (!process.env.ADMIN_TRIGGER_SECRET) {
    if (process.env.NODE_ENV === "production") {
      console.log(`🚨 ADMIN_TRIGGER_SECRET is MISSING in production — admin endpoints will FAIL CLOSED (HTTP 503).`);
    } else {
      console.log(`⚠️  ADMIN_TRIGGER_SECRET is not set (non-production). Set it before deploying.`);
    }
  }
  console.log(`${"=".repeat(60)}\n`);
});
