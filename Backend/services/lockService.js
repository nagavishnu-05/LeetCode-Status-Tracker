import crypto from "node:crypto";
import { monthlyDB } from "../config/db.js";
import { getJobLockModel } from "../models/AutomationLog.js";

const DEFAULT_LOCK_TTL_MS = 30 * 60 * 1000; // 30 minutes

/**
 * Acquires an atomic MongoDB-backed job lock with expiration recovery.
 * If an existing lock has expired (expiresAt <= now), it is atomically taken over.
 * If an active lock is held by another owner, MongoDB throws duplicate key error 11000.
 */
export async function acquireJobLock(
  lockKey,
  {
    ttlMs = DEFAULT_LOCK_TTL_MS,
    ownerId = crypto.randomUUID(),
    now = new Date(),
    JobLockModel = null,
  } = {}
) {
  const Model = JobLockModel || (monthlyDB?.readyState === 1 ? getJobLockModel() : null);
  if (!Model) {
    return { acquired: false, reason: "db_unavailable", lockKey, ownerId };
  }

  const expiresAt = new Date(now.getTime() + ttlMs);

  try {
    await Model.findOneAndUpdate(
      {
        lockKey,
        expiresAt: { $lte: now },
      },
      {
        $set: {
          lockKey,
          ownerId,
          acquiredAt: now,
          expiresAt,
        },
      },
      {
        upsert: true,
        new: true,
      }
    );

    return { acquired: true, lockKey, ownerId, expiresAt };
  } catch (err) {
    if (err?.code === 11000) {
      return { acquired: false, reason: "already_locked", lockKey, ownerId };
    }
    throw err;
  }
}

/**
 * Releases a MongoDB-backed job lock ONLY if still owned by ownerId.
 */
export async function releaseJobLock(lockKey, ownerId, { JobLockModel = null } = {}) {
  const Model = JobLockModel || (monthlyDB?.readyState === 1 ? getJobLockModel() : null);
  if (!Model || !ownerId) return false;

  try {
    const result = await Model.deleteOne({ lockKey, ownerId });
    return (result?.deletedCount ?? 0) > 0;
  } catch (err) {
    console.warn(`⚠️ [Lock] Failed to release lock "${lockKey}": ${err.message}`);
    return false;
  }
}

/**
 * Checks whether a job lock is currently held (not expired).
 */
export async function isJobLocked(lockKey, { now = new Date(), JobLockModel = null } = {}) {
  const Model = JobLockModel || (monthlyDB?.readyState === 1 ? getJobLockModel() : null);
  if (!Model) return false;

  const existing = await Model.findOne({
    lockKey,
    expiresAt: { $gt: now },
  }).lean();

  return Boolean(existing);
}
