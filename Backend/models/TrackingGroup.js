import mongoose from "mongoose";

/**
 * 1. tracking_groups — Cohort metadata & tracking schedule configuration.
 */
const trackingGroupSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    },
    company: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    startDate: { type: Date, default: null },
    endDate: { type: Date, default: null },
    scheduleConfig: {
      frequency: {
        type: String,
        enum: ["manual", "daily", "weekly", "monthly"],
        default: "daily",
      },
      timezone: { type: String, default: "Asia/Kolkata" },
      captureTimeIST: { type: String, default: "16:00" }, // Fixed 4:00 PM IST
      emailTimeIST: { type: String, default: "16:15" },   // Fixed 4:15 PM IST
      dayOfWeek: { type: Number, min: 0, max: 6, default: null },
      dayOfMonth: { type: Number, min: 1, max: 28, default: null },
      hourIST: { type: Number, min: 0, max: 23, default: 16 },
      enabled: { type: Boolean, default: true },
    },
    emailAutomation: {
      // New companies MUST stay disabled until explicitly enabled by an admin
      enabled: { type: Boolean, default: false },
      recipients: { type: [String], default: [] },
      pausedAt: { type: Date, default: null },
      updatedAt: { type: Date, default: null },
    },
    archived: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false }
);

trackingGroupSchema.index({ company: 1, active: 1 });

/**
 * 2. group_memberships — Cohort roster reusing existing student identities where matched,
 *    and storing independent external profiles when not in the academic DB.
 */
const groupMembershipSchema = new mongoose.Schema(
  {
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "TrackingGroup",
      required: true,
      index: true,
    },
    studentRef: {
      batchYear: { type: Number, default: null },
      rollNo: { type: String, default: null },
      className: { type: String, default: null },
    },
    source: {
      type: String,
      enum: ["existing", "external"],
      required: true,
      default: "external",
    },
    externalProfile: {
      name: { type: String, default: null },
      leetcodeLink: { type: String, default: null },
      leetcodeUsername: { type: String, default: null },
    },
    displayName: { type: String, required: true, trim: true },
    leetcodeUsername: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    leetcodeLink: { type: String, required: true, trim: true },
    membershipStatus: {
      type: String,
      enum: ["active", "inactive", "removed"],
      default: "active",
    },
    joinedAt: { type: Date, default: Date.now },
    baselineStatus: {
      type: String,
      enum: ["pending", "established", "unavailable"],
      default: "pending",
    },
    matchMeta: {
      matchedBy: {
        type: String,
        enum: ["username", "profile_url", "roll_no", "register_no", "name", "none"],
        default: "none",
      },
      ambiguous: { type: Boolean, default: false },
    },
  },
  { timestamps: true, versionKey: false }
);

// Prevent duplicate LeetCode username within the same tracking group
groupMembershipSchema.index({ groupId: 1, leetcodeUsername: 1 }, { unique: true });

// Prevent duplicate academic student reference within the same tracking group
groupMembershipSchema.index(
  { groupId: 1, "studentRef.batchYear": 1, "studentRef.rollNo": 1 },
  {
    unique: true,
    partialFilterExpression: {
      "studentRef.batchYear": { $type: "number" },
      "studentRef.rollNo": { $type: "string" },
    },
  }
);

/**
 * 3. group_baselines — Immutable initial training baseline captured from live LeetCode stats.
 */
const groupBaselineSchema = new mongoose.Schema(
  {
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "TrackingGroup",
      required: true,
      index: true,
    },
    memberId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "GroupMembership",
      required: true,
    },
    capturedAt: { type: Date, required: true, default: Date.now },
    easy: { type: Number, default: null },
    medium: { type: Number, default: null },
    hard: { type: Number, default: null },
    total: { type: Number, default: null },
    availabilityStatus: {
      type: String,
      enum: ["available", "unavailable"],
      required: true,
    },
    errorMessage: { type: String, default: null },
  },
  { timestamps: true, versionKey: false }
);

// Strictly one immutable baseline record per member per group
groupBaselineSchema.index({ groupId: 1, memberId: 1 }, { unique: true });

/**
 * 4. group_snapshots — Time-series snapshots with deltas from baseline and previous valid snapshot.
 */
const deltaSchema = new mongoose.Schema(
  {
    easy: { type: Number, default: null },
    medium: { type: Number, default: null },
    hard: { type: Number, default: null },
    total: { type: Number, default: null },
  },
  { _id: false }
);

const groupSnapshotSchema = new mongoose.Schema(
  {
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "TrackingGroup",
      required: true,
      index: true,
    },
    memberId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "GroupMembership",
      required: true,
      index: true,
    },
    periodType: {
      type: String,
      enum: ["daily", "weekly", "monthly", "manual"],
      required: true,
      default: "daily",
    },
    periodKey: {
      type: String,
      required: true,
      trim: true,
    },
    capturedAt: { type: Date, required: true, default: Date.now },
    easy: { type: Number, default: null },
    medium: { type: Number, default: null },
    hard: { type: Number, default: null },
    total: { type: Number, default: null },
    deltaFromBaseline: { type: deltaSchema, default: () => ({}) },
    deltaFromPrevious: { type: deltaSchema, default: () => ({}) },
    hasNegativeDelta: { type: Boolean, default: false },
    availabilityStatus: {
      type: String,
      enum: ["available", "unavailable"],
      required: true,
    },
    errorMessage: { type: String, default: null },
  },
  { timestamps: true, versionKey: false }
);

// Snapshot idempotency per member & period slot
groupSnapshotSchema.index(
  { groupId: 1, memberId: 1, periodType: 1, periodKey: 1 },
  { unique: true }
);
groupSnapshotSchema.index({ groupId: 1, capturedAt: -1 });

export const TrackingGroup =
  mongoose.models.TrackingGroup ||
  mongoose.model("TrackingGroup", trackingGroupSchema, "tracking_groups");

export const GroupMembership =
  mongoose.models.GroupMembership ||
  mongoose.model("GroupMembership", groupMembershipSchema, "group_memberships");

export const GroupBaseline =
  mongoose.models.GroupBaseline ||
  mongoose.model("GroupBaseline", groupBaselineSchema, "group_baselines");

export const GroupSnapshot =
  mongoose.models.GroupSnapshot ||
  mongoose.model("GroupSnapshot", groupSnapshotSchema, "group_snapshots");

export {
  trackingGroupSchema,
  groupMembershipSchema,
  groupBaselineSchema,
  groupSnapshotSchema,
};
