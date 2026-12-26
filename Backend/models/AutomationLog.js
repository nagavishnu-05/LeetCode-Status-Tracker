import mongoose from "mongoose";
import { monthlyDB } from "../config/db.js";

const automationRunSchema = new mongoose.Schema(
  {
    jobType: {
      type: String,
      enum: ["stats", "email", "cleanup"],
      required: true,
    },
    triggerSource: {
      type: String,
      enum: ["cron", "github_actions", "manual", "api"],
      default: "manual",
    },
    targetMonth: { type: String, default: null },
    weekNumber: { type: Number, default: null },
    status: {
      type: String,
      enum: ["running", "completed", "partial", "failed", "skipped"],
      required: true,
      default: "running",
    },
    startedAt: { type: Date, default: Date.now },
    finishedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
    summary: { type: mongoose.Schema.Types.Mixed, default: {} },
    errorMessage: { type: String, default: null },
  },
  { versionKey: false }
);

automationRunSchema.index({ jobType: 1, targetMonth: 1, weekNumber: 1 });
automationRunSchema.index({ startedAt: -1 });

const emailDeliverySchema = new mongoose.Schema(
  {
    month: { type: String, required: true },
    batchYear: { type: Number, required: true },
    className: { type: String, required: true },
    recipient: { type: String, required: true },
    provider: { type: String, enum: ["brevo", "smtp"], default: "brevo" },
    fileName: { type: String, default: null },
    status: {
      type: String,
      enum: ["accepted", "sent", "delivered", "failed"],
      required: true,
    },
    deliveryConfirmed: { type: Boolean, default: false },
    attempts: { type: Number, default: 1 },
    messageId: { type: String, default: null },
    lastError: { type: String, default: null },
    sentAt: { type: Date, default: null },
    updatedAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);

emailDeliverySchema.index(
  { month: 1, batchYear: 1, className: 1, recipient: 1 },
  { unique: true }
);

const jobLockSchema = new mongoose.Schema(
  {
    lockKey: { type: String, required: true, unique: true },
    ownerId: { type: String, required: true },
    acquiredAt: { type: Date, required: true, default: Date.now },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false }
);

export function getAutomationRunModel(db = monthlyDB) {
  const modelName = "AutomationRun";
  if (db.models[modelName]) return db.models[modelName];
  return db.model(modelName, automationRunSchema, "automation_runs");
}

export function getEmailDeliveryModel(db = monthlyDB) {
  const modelName = "EmailDelivery";
  if (db.models[modelName]) return db.models[modelName];
  return db.model(modelName, emailDeliverySchema, "email_deliveries");
}

export function getJobLockModel(db = monthlyDB) {
  const modelName = "JobLock";
  if (db.models[modelName]) return db.models[modelName];
  return db.model(modelName, jobLockSchema, "job_locks");
}

export { automationRunSchema, emailDeliverySchema, jobLockSchema };
