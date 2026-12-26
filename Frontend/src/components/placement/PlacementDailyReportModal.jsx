import React, { useState, useEffect, useCallback } from "react";
import { motion as Motion } from "framer-motion";
import { Calendar, Download, X, RefreshCw, ExternalLink } from "lucide-react";
import api from "../../api";
import { classifyPlacementApiError } from "../../utils/apiErrors";

function formatDDMMYYYY(dateKey) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey || "N/A";
  const [y, m, d] = dateKey.split("-");
  return `${d}-${m}-${y}`;
}

function fmtNum(v) {
  return typeof v === "number" ? v.toLocaleString("en-IN") : "N/A";
}

function fmtDelta(v) {
  if (typeof v !== "number") return "N/A";
  return v > 0 ? `+${v}` : String(v);
}

export default function PlacementDailyReportModal({
  isOpen,
  onClose,
  groupSlug,
  companyLabel,
  staffToken,
  onAuthExpired,
  onNotify,
}) {
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState(null);
  const [selectedDate, setSelectedDate] = useState("");
  const [report, setReport] = useState(null);
  const [downloading, setDownloading] = useState(false);

  // Strictly reads stored historical snapshots (never fetches live stats)
  const loadDaily = useCallback(async () => {
    if (!groupSlug) return;
    setLoading(true);
    setErrorInfo(null);
    const headers = staffToken ? { "x-staff-token": staffToken } : {};
    const params = new URLSearchParams();
    if (selectedDate) params.set("date", selectedDate);

    try {
      const res = await api.get(`/api/groups/${groupSlug}/daily-report?${params.toString()}`, { headers });
      setReport(res.data);
      if (!selectedDate && res.data?.reportingDate) {
        setSelectedDate(res.data.reportingDate);
      }
    } catch (err) {
      const classified = classifyPlacementApiError(err, groupSlug);
      if (classified.kind === "unauthorized" && onAuthExpired) {
        onAuthExpired();
      }
      setErrorInfo(classified);
    } finally {
      setLoading(false);
    }
  }, [groupSlug, staffToken, selectedDate, onAuthExpired]);

  useEffect(() => {
    if (isOpen && groupSlug) loadDaily();
  }, [isOpen, groupSlug, loadDaily]);

  const handleExportDaily = async () => {
    if (!report?.reportingDate) return;
    setDownloading(true);
    const headers = staffToken ? { "x-staff-token": staffToken } : {};
    try {
      const res = await api.get(
        `/api/groups/${groupSlug}/daily-report/export?date=${report.reportingDate}`,
        { headers, responseType: "blob" }
      );
      const blob = new Blob([res.data], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${companyLabel}_LeetCode_Report_${formatDDMMYYYY(report.reportingDate)}.xlsx`;
      link.click();
      window.URL.revokeObjectURL(url);
      if (onNotify) onNotify(`${companyLabel} Daily Report downloaded.`, "success");
    } catch (err) {
      if (onNotify) onNotify(classifyPlacementApiError(err, groupSlug).message, "error");
    } finally {
      setDownloading(false);
    }
  };

  if (!isOpen) return null;

  const availableDates = report?.availableDates || [];
  const rows = report?.rows || [];
  const totals = report?.totals || {};
  const prevLabel = formatDDMMYYYY(report?.previousDate);
  const currLabel = formatDDMMYYYY(report?.reportingDate);
  const hasComparable = (totals.comparableCount ?? 0) > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-md p-4">
      <Motion.div
        initial={{ opacity: 0, y: 18, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.22 }}
        className="w-full max-w-7xl bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
      >
        {/* Header */}
        <div className="px-6 sm:px-8 py-5 border-b border-gray-100 bg-gray-50/70 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-2xl font-extrabold text-gray-900 tracking-tight">
              {companyLabel} Daily Report
              {rows.length > 0 && (
                <span className="ml-3 text-sm font-semibold text-gray-500">
                  ({rows.length} students)
                </span>
              )}
            </h2>
            {report && (totals.missingPreviousCount ?? 0) > 0 && (
              <p className="text-xs text-gray-500 mt-1">
                Previous day&apos;s report ({prevLabel}) is unavailable.
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleExportDaily}
              disabled={downloading || rows.length === 0}
              className="inline-flex items-center gap-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-200 disabled:text-gray-400 text-white text-sm font-bold py-2.5 px-4 rounded-xl transition shadow-sm"
            >
              <Download size={16} />
              {downloading ? "Downloading..." : "Download Excel"}
            </button>
            <button
              onClick={onClose}
              aria-label="Close daily report modal"
              className="p-2 hover:bg-gray-200 rounded-full text-gray-400 hover:text-gray-900 transition"
            >
              <X size={22} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 sm:p-7 overflow-y-auto space-y-5">
          <div className="max-w-xs">
            <label className="flex items-center text-sm font-bold text-gray-700 mb-2">
              <Calendar size={16} className="mr-2 text-purple-500" />
              Report Date
            </label>
            <select
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="w-full rounded-2xl border-2 border-gray-100 bg-gray-50 px-4 py-3 text-sm font-semibold text-gray-900 focus:border-purple-500 focus:bg-white focus:outline-none"
            >
              {availableDates.length === 0 ? (
                <option value="">No reports available</option>
              ) : (
                availableDates.map((d) => (
                  <option key={d} value={d}>{formatDDMMYYYY(d)}</option>
                ))
              )}
            </select>
          </div>

          {loading ? (
            <div className="flex flex-col items-center justify-center py-16">
              <div className="w-10 h-10 border-4 border-purple-600 border-t-transparent rounded-full animate-spin mb-3" />
              <p className="text-sm font-bold text-gray-500">Loading report...</p>
            </div>
          ) : errorInfo ? (
            <div className="rounded-2xl bg-red-50 border border-red-200 p-8 text-center">
              <p className="text-sm font-bold text-red-700">{errorInfo.message}</p>
              <button
                onClick={loadDaily}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gray-900 text-white text-sm font-bold"
              >
                <RefreshCw size={15} /> Retry
              </button>
            </div>
          ) : rows.length === 0 ? (
            <div className="rounded-2xl bg-gray-50 border-2 border-dashed border-gray-200 p-12 text-center">
              <p className="text-sm font-bold text-gray-500">No report available for the selected date.</p>
            </div>
          ) : (
            <div className="overflow-x-auto ring-1 ring-gray-200 rounded-2xl">
              <table className="min-w-full divide-y divide-gray-200 text-sm sm:text-[15px]">
                <thead className="bg-gray-100 text-gray-700 font-bold">
                  <tr>
                    <th rowSpan={2} className="px-3 py-3 text-center border-r border-gray-200 whitespace-nowrap">
                      S.No.
                    </th>
                    <th rowSpan={2} className="px-4 py-3 text-left border-r border-gray-200 whitespace-nowrap">
                      Student Name
                    </th>
                    <th colSpan={4} className="px-3 py-2.5 text-center border-r border-gray-200 bg-gray-100">
                      Previous Report ({prevLabel})
                    </th>
                    <th colSpan={4} className="px-3 py-2.5 text-center border-r border-gray-200 bg-blue-50 text-blue-900">
                      Current Report ({currLabel})
                    </th>
                    <th rowSpan={2} className="px-4 py-3 text-center bg-emerald-50 text-emerald-900 whitespace-nowrap">
                      Improvement
                    </th>
                  </tr>
                  <tr className="bg-gray-50 text-xs uppercase tracking-wide text-gray-600">
                    <th className="px-3 py-2 text-center">Easy</th>
                    <th className="px-3 py-2 text-center">Medium</th>
                    <th className="px-3 py-2 text-center">Hard</th>
                    <th className="px-3 py-2 text-center border-r border-gray-200">Total</th>
                    <th className="px-3 py-2 text-center bg-blue-50/40">Easy</th>
                    <th className="px-3 py-2 text-center bg-blue-50/40">Medium</th>
                    <th className="px-3 py-2 text-center bg-blue-50/40">Hard</th>
                    <th className="px-3 py-2 text-center bg-blue-50/40 border-r border-gray-200">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {rows.map((row, idx) => (
                    <tr key={row.memberId} className="hover:bg-purple-50/30 transition-colors">
                      <td className="px-3 py-3.5 text-center font-semibold text-gray-600 border-r border-gray-100">
                        {idx + 1}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap border-r border-gray-100">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-gray-900">{row.displayName}</span>
                          <a
                            href={row.leetcodeLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`${row.displayName} LeetCode profile`}
                            className="text-gray-400 hover:text-blue-600"
                          >
                            <ExternalLink size={14} />
                          </a>
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-center text-gray-600">{fmtNum(row.previous?.easy)}</td>
                      <td className="px-3 py-3.5 text-center text-gray-600">{fmtNum(row.previous?.medium)}</td>
                      <td className="px-3 py-3.5 text-center text-gray-600">{fmtNum(row.previous?.hard)}</td>
                      <td className="px-3 py-3.5 text-center font-semibold text-gray-700 border-r border-gray-100">
                        {fmtNum(row.previous?.total)}
                      </td>
                      <td className="px-3 py-3.5 text-center text-gray-800 bg-blue-50/15">{fmtNum(row.current?.easy)}</td>
                      <td className="px-3 py-3.5 text-center text-gray-800 bg-blue-50/15">{fmtNum(row.current?.medium)}</td>
                      <td className="px-3 py-3.5 text-center text-gray-800 bg-blue-50/15">{fmtNum(row.current?.hard)}</td>
                      <td className="px-3 py-3.5 text-center font-bold text-gray-900 bg-blue-50/15 border-r border-gray-100">
                        {fmtNum(row.current?.total)}
                      </td>
                      <td
                        className={`px-4 py-3.5 text-center font-extrabold ${
                          typeof row.improvement?.total === "number"
                            ? row.improvement.total < 0
                              ? "text-red-600"
                              : row.improvement.total > 0
                                ? "text-emerald-700"
                                : "text-gray-700"
                            : "text-gray-500 font-medium"
                        }`}
                      >
                        {fmtDelta(row.improvement?.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-blue-50/60 border-t-2 border-gray-200 font-extrabold text-gray-900">
                  <tr>
                    <td className="px-3 py-3.5 text-center border-r border-gray-200" />
                    <td className="px-4 py-3.5 text-left border-r border-gray-200">Total</td>
                    <td className="px-3 py-3.5 text-center">{hasComparable ? fmtNum(totals.previous?.easy) : "N/A"}</td>
                    <td className="px-3 py-3.5 text-center">{hasComparable ? fmtNum(totals.previous?.medium) : "N/A"}</td>
                    <td className="px-3 py-3.5 text-center">{hasComparable ? fmtNum(totals.previous?.hard) : "N/A"}</td>
                    <td className="px-3 py-3.5 text-center border-r border-gray-200">
                      {hasComparable ? fmtNum(totals.previous?.total) : "N/A"}
                    </td>
                    <td className="px-3 py-3.5 text-center">{fmtNum(totals.current?.easy)}</td>
                    <td className="px-3 py-3.5 text-center">{fmtNum(totals.current?.medium)}</td>
                    <td className="px-3 py-3.5 text-center">{fmtNum(totals.current?.hard)}</td>
                    <td className="px-3 py-3.5 text-center border-r border-gray-200">{fmtNum(totals.current?.total)}</td>
                    <td className="px-4 py-3.5 text-center text-emerald-700">
                      {hasComparable ? fmtDelta(totals.improvement?.total) : "N/A"}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </Motion.div>
    </div>
  );
}
