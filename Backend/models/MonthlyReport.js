import mongoose from "mongoose";
import { monthlyDB } from "../config/db.js";
import { getISTDateParts } from "../utils/dateUtils.js";

const monthlyReportSchema = new mongoose.Schema({
    rollNo: { type: String, required: true },
    registerNo: { type: String, required: true },
    name: { type: String, required: true },
    leetcodeLink: { type: String, default: null },
    className: { type: String, required: true },
    batchYear: { type: Number, required: true },
    month: {
        type: String,
        required: true,
        default: () => getISTDateParts().monthLabel
    },
    startTotal: { type: Number, default: 0 }, // Total solved at the start of the month
    reportDate: { type: Date, default: Date.now },
    weeklyPerformance: [
        {
            weekNumber: { type: Number, required: true }, // 1 to 5
            date: { type: Date, default: Date.now },
            solved: {
                easy: { type: Number, default: 0 },
                medium: { type: Number, default: 0 },
                hard: { type: Number, default: 0 },
                total: { type: Number, default: 0 },
            },
            statsUnavailable: { type: Boolean, default: false },
            performanceCategory: {
                type: String,
                enum: ["Consistent", "Average", "Low"],
                required: true,
            },
        },
    ],
    overallStatus: {
        type: String,
        enum: ["Consistent", "Average", "Low", null],
        default: null
    },
}, { autoCreate: false, autoIndex: false });

// Dynamic model factory for Monthly Reports
export function getMonthlyReportModel(batchYear) {
    const collectionName = `${batchYear}-${batchYear + 4}`;
    const modelName = `Report_${collectionName}`;

    // Check if model already exists on the monthlyDB connection
    if (monthlyDB.models[modelName]) {
        return monthlyDB.models[modelName];
    }

    return monthlyDB.model(modelName, monthlyReportSchema, collectionName);
}

export { monthlyReportSchema };
