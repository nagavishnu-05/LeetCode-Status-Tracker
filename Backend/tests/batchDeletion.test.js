import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BATCH_DELETION_GRACE_MS,
  scheduleBatchDeletion,
  restorePendingBatch,
  processExpiredBatchDeletions,
} from "../services/batchDeletionService.js";

function createMockBatchModel(initial = []) {
  const store = new Map(initial.map((d) => [d.batchYear, { ...d }]));
  return {
    store,
    findOne(filter) {
      return {
        async lean() {
          return store.get(filter.batchYear) || null;
        },
      };
    },
    find(filter) {
      return {
        async lean() {
          return Array.from(store.values()).filter((d) => {
            if (filter.deletionStatus && d.deletionStatus !== filter.deletionStatus) return false;
            if (filter.deletionDeadline?.$lte) {
              return d.deletionDeadline && new Date(d.deletionDeadline) <= filter.deletionDeadline.$lte;
            }
            return true;
          });
        },
      };
    },
    findOneAndUpdate(filter, update) {
      return {
        async lean() {
          const existing = store.get(filter.batchYear);
          if (filter.deletionDeadline?.$gt && (!existing || new Date(existing.deletionDeadline) <= filter.deletionDeadline.$gt)) {
            return null;
          }
          const next = { ...(existing || { batchYear: filter.batchYear }), ...(update.$set || {}) };
          store.set(filter.batchYear, next);
          return next;
        },
      };
    },
    async deleteOne(filter) {
      store.delete(filter.batchYear);
      return { deletedCount: 1 };
    },
  };
}

describe("Batch Soft-Delete (5-Minute Grace Window & Persistent Deadlines)", () => {
  it("schedules deletion with a 5-minute MongoDB-persisted deadline and hides batch", async () => {
    const t0 = new Date("2026-12-27T10:00:00.000Z");
    const BatchModel = createMockBatchModel([{ batchYear: 2026, label: "2026-2030", archived: false, deletionStatus: "none" }]);

    const updated = await scheduleBatchDeletion(2026, { now: t0, BatchModel });
    assert.equal(updated.deletionStatus, "pending_deletion");
    assert.equal(updated.archived, true);
    assert.equal(
      new Date(updated.deletionDeadline).getTime() - t0.getTime(),
      BATCH_DELETION_GRACE_MS
    );
  });

  it("restores a pending-deletion batch before the 5-minute deadline expires", async () => {
    const t0 = new Date("2026-12-27T10:00:00.000Z");
    const BatchModel = createMockBatchModel([{ batchYear: 2026, label: "2026-2030", archived: false, deletionStatus: "none" }]);
    await scheduleBatchDeletion(2026, { now: t0, BatchModel });

    const res = await restorePendingBatch(2026, {
      now: new Date(t0.getTime() + 2 * 60 * 1000), // 2 min elapsed
      BatchModel,
    });
    assert.equal(res.ok, true);
    assert.equal(res.batch.deletionStatus, "none");
    assert.equal(res.batch.archived, false);
    assert.equal(res.batch.deletionDeadline, null);
  });

  it("rejects restoration with 410 and permanently deletes expired batch on wake-up", async () => {
    const t0 = new Date("2026-12-27T10:00:00.000Z");
    const BatchModel = createMockBatchModel([{ batchYear: 2026, label: "2026-2030", archived: false, deletionStatus: "none" }]);
    await scheduleBatchDeletion(2026, { now: t0, BatchModel });

    const droppedCollections = [];
    const mockDb = {
      listCollections: ({ name }) => ({
        toArray: async () => (name === "2026-2030" ? [{ name: "2026-2030" }] : []),
      }),
      collection: (name) => ({
        drop: async () => { droppedCollections.push(name); },
      }),
    };

    const res = await restorePendingBatch(2026, {
      now: new Date(t0.getTime() + 6 * 60 * 1000), // 6 min elapsed (> 5 min)
      BatchModel,
      db: mockDb,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 410);
    assert.deepEqual(droppedCollections, ["2026-2030"]);
    assert.equal(BatchModel.store.has(2026), false);
  });

  it("cleans up expired pending batches lazily without deleting active or archived batches", async () => {
    const t0 = new Date("2026-12-27T10:00:00.000Z");
    const BatchModel = createMockBatchModel([
      { batchYear: 2022, label: "2022-2026", archived: true, deletionStatus: "none" }, // legacy archived — MUST stay untouched
      { batchYear: 2023, label: "2023-2027", archived: false, deletionStatus: "none" }, // active
      { batchYear: 2025, label: "2025-2029", archived: true, deletionStatus: "pending_deletion", deletionDeadline: new Date(t0.getTime() - 1000) }, // expired
    ]);

    const dropped = [];
    const mockDb = {
      listCollections: ({ name }) => ({ toArray: async () => [{ name }] }),
      collection: (name) => ({ drop: async () => { dropped.push(name); } }),
    };

    const result = await processExpiredBatchDeletions({ now: t0, BatchModel, db: mockDb });
    assert.equal(result.deletedCount, 1);
    assert.deepEqual(dropped, ["2025-2029"]);
    assert.equal(BatchModel.store.has(2022), true); // legacy archived preserved
    assert.equal(BatchModel.store.has(2023), true); // active preserved
    assert.equal(BatchModel.store.has(2025), false); // expired deleted
  });
});
