import mongoose from "mongoose";

/**
 * Metadata registry for academic batches.
 * Existing YYYY-YYYY student collections and Monthly historical reports remain untouched.
 */
const batchSchema = new mongoose.Schema(
  {
    batchYear: { type: Number, required: true, unique: true },
    label: { type: String, required: true, trim: true }, // e.g. "2023-2027"
    sections: {
      type: [String],
      default: ["A", "B", "C"],
    },
    description: { type: String, default: "", trim: true },
    archived: { type: Boolean, default: false },
    deletionStatus: {
      type: String,
      enum: ["none", "pending_deletion"],
      default: "none",
    },
    deletionScheduledAt: { type: Date, default: null },
    deletionDeadline: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false }
);

export const AcademicBatch =
  mongoose.models.AcademicBatch ||
  mongoose.model("AcademicBatch", batchSchema, "academic_batches");

export { batchSchema };
