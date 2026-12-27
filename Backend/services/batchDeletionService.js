import mongoose from "mongoose";
import { AcademicBatch } from "../models/Batch.js";

export const BATCH_DELETION_GRACE_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Permanently deletes any academic batches whose 5-minute restoration deadline has passed.
 * - Drops/deletes ONLY the batch's main VCET YYYY-YYYY student collection and batch metadata.
 * - Strictly preserves Monthly historical reports.
 * - Strictly preserves independent Placement cohort memberships.
 */
export async function processExpiredBatchDeletions({
  now = new Date(),
  BatchModel = AcademicBatch,
  db = null,
} = {}) {
  const targetDb = db || (mongoose.connection?.readyState === 1 ? mongoose.connection.db : null);
  const expiredBatches = await BatchModel.find({
    deletionStatus: "pending_deletion",
    deletionDeadline: { $lte: now },
  }).lean();

  const deleted = [];
  for (const batch of expiredBatches) {
    const colName = `${batch.batchYear}-${batch.batchYear + 4}`;
    if (targetDb) {
      const exists = await targetDb.listCollections({ name: colName }).toArray();
      if (exists.length > 0) {
        await targetDb.collection(colName).drop();
      }
    }
    await BatchModel.deleteOne({ batchYear: batch.batchYear });
    deleted.push({ batchYear: batch.batchYear, label: batch.label || colName });
  }

  return { deletedCount: deleted.length, deleted };
}

/**
 * Schedules a batch for permanent deletion after the 5-minute grace period.
 */
export async function scheduleBatchDeletion(
  batchYear,
  { now = new Date(), graceMs = BATCH_DELETION_GRACE_MS, BatchModel = AcademicBatch } = {}
) {
  const yr = Number(batchYear);
  const deadline = new Date(now.getTime() + graceMs);
  const updated = await BatchModel.findOneAndUpdate(
    { batchYear: yr },
    {
      $set: {
        label: `${yr}-${yr + 4}`,
        archived: true,
        deletionStatus: "pending_deletion",
        deletionScheduledAt: now,
        deletionDeadline: deadline,
      },
    },
    { upsert: true, new: true }
  ).lean();

  return updated;
}

/**
 * Restores a pending-deletion batch ONLY if the backend deadline has not yet expired.
 */
export async function restorePendingBatch(
  batchYear,
  { now = new Date(), BatchModel = AcademicBatch, db = null } = {}
) {
  const yr = Number(batchYear);
  const batch = await BatchModel.findOne({ batchYear: yr }).lean();
  if (!batch) {
    return { ok: false, status: 404, message: `Batch ${yr} not found.` };
  }
  if (batch.deletionStatus !== "pending_deletion") {
    return { ok: false, status: 400, message: `Batch ${yr} is not pending deletion.` };
  }
  if (batch.deletionDeadline && new Date(batch.deletionDeadline).getTime() <= now.getTime()) {
    await processExpiredBatchDeletions({ now, BatchModel, db });
    return {
      ok: false,
      status: 410,
      message: `Restoration deadline for batch ${yr} has expired and the batch has been permanently deleted.`,
    };
  }

  const restored = await BatchModel.findOneAndUpdate(
    { batchYear: yr, deletionStatus: "pending_deletion", deletionDeadline: { $gt: now } },
    {
      $set: {
        archived: false,
        deletionStatus: "none",
        deletionScheduledAt: null,
        deletionDeadline: null,
      },
    },
    { new: true }
  ).lean();

  if (!restored) {
    return {
      ok: false,
      status: 410,
      message: `Restoration deadline for batch ${yr} has expired.`,
    };
  }

  return { ok: true, batch: restored };
}
