import React, { useState, useEffect, useMemo, useCallback } from "react";
import { motion as Motion } from "framer-motion";
import { Calendar, Download, X, AlertTriangle, RefreshCw } from "lucide-react";
import api from "../../api";
import { classifyPlacementApiError } from "../../utils/apiErrors";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function fmtDelta(v) {
  if (typeof v !== "number") return "N/A";
  return v > 0 ? `+${v}` : String(v);
}

function fmtNum(v) {
  return typeof v === "number" ? v : "N/A";
}

export default function PlacementMonthlyReportModal({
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
  const [members, setMembers] = useState([]);
  const [snapshots, setSnapshots] = useState([]);
  const [selectedMonthKey, setSelectedMonthKey] = useState("");
  const [downloading, setDownloading] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!groupSlug) return;
    setLoading(true);
    setErrorInfo(null);
    const headers = staffToken ? { "x-staff-token": staffToken } : {};
    try {
      const [mRes, hRes] = await Promise.all([
        api.get(`/api/groups/${groupSlug}/members`, { headers }),
        api.get(`/api/groups/${groupSlug}/history?limit=1000`, { headers }),
      ]);
      const memberList = mRes.data?.members || [];
      const snapList = hRes.data?.snapshots || [];
      setMembers(memberList);
      setSnapshots(snapList);

      // Compute distinct available YYYY-MM months from real snapshots
      const months = Array.from(
        new Set(
          snapList
            .filter((s) => s.capturedAt)
            .map((s) => {
              const d = new Date(s.capturedAt);
              return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
            })
        )
      ).sort((a, b) => b.localeCompare(a));

      if (months.length > 0) {
        setSelectedMonthKey((prev) => (prev && months.includes(prev) ? prev : months[0]));
      } else {
        const now = new Date();
        setSelectedMonthKey(`${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`);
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
  }, [groupSlug, staffToken, onAuthExpired]);

  useEffect(() => {
    if (isOpen && groupSlug) loadHistory();
  }, [isOpen, groupSlug, loadHistory]);

  const availableMonths = useMemo(() => {
    const set = new Set(
      snapshots
        .filter((s) => s.capturedAt)
        .map((s) => {
          const d = new Date(s.capturedAt);
          return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
        })
    );
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [snapshots]);

  const monthRows = useMemo(() => {
    if (!selectedMonthKey) return [];
    const monthSnaps = snapshots.filter((s) => {
      if (!s.capturedAt) return false;
      const d = new Date(s.capturedAt);
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      return key === selectedMonthKey;
    });

    return members.map((m) => {
      const mSnaps = monthSnaps
        .filter((s) => String(s.memberId) === String(m.id))
        .sort((a, b) => new Date(b.capturedAt).getTime() - new Date(a.capturedAt).getTime());
      const latest = mSnaps[0] || null;
      return {
        id: m.id,
        displayName: m.displayName,
        leetcodeUsername: m.leetcodeUsername,
        baselineTotal: m.baseline?.availabilityStatus === "available" ? m.baseline.total : null,
        monthLatest: latest?.availabilityStatus === "available" ? latest : null,
        gainEasy: latest?.deltaFromBaseline?.easy ?? null,
        gainMedium: latest?.deltaFromBaseline?.medium ?? null,
        gainHard: latest?.deltaFromBaseline?.hard ?? null,
        gainTotal: latest?.deltaFromBaseline?.total ?? null,
        hasData: Boolean(latest && latest.availabilityStatus === "available"),
      };
    });
  }, [members, snapshots, selectedMonthKey]);

  const formatMonthLabel = (ym) => {
    if (!ym || !ym.includes("-")) return ym;
    const [y, m] = ym.split("-");
    return `${MONTH_NAMES[parseInt(m, 10) - 1] || m} ${y}`;
  };

  const handleExport = async () => {
    if (!selectedMonthKey) return;
    setDownloading(true);
    const headers = staffToken ? { "x-staff-token": staffToken } : {};
    try {
      const [y, m] = selectedMonthKey.split("-").map(Number);
      const startDate = `${selectedMonthKey}-01`;
      const lastDay = new Date(y, m, 0).getDate();
      const endDate = `${selectedMonthKey}-${String(lastDay).padStart(2, "0")}`;

      const res = await api.get(
        `/api/groups/${groupSlug}/report?type=custom&startDate=${startDate}&endDate=${endDate}`,
        { headers, responseType: "blob" }
      );
      const blob = new Blob([res.data], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${groupSlug}_monthly_${selectedMonthKey}.xlsx`;
      link.click();
      window.URL.revokeObjectURL(url);
      if (onNotify) onNotify(`${companyLabel} monthly Excel report downloaded.`, "success");
    } catch (err) {
      if (onNotify) onNotify(classifyPlacementApiError(err, groupSlug).message, "error");
    } finally {
      setDownloading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-md p-4">
      <Motion.div
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.25 }}
        className="w-full max-w-6xl bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-6 sm:px-8 py-5 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
          <div>
            <h2 className="text-xl sm:text-2xl font-extrabold text-gray-900 tracking-tight">
              {companyLabel} Monthly Performance Report
              {selectedMonthKey && (
                <span className="text-purple-600 ml-2">— {formatMonthLabel(selectedMonthKey)}</span>
              )}
            </h2>
            <p className="text-xs sm:text-sm text-gray-500 mt-1 font-medium">
              Independent placement cohort history (unavailable periods shown as N/A)
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close monthly report modal"
            className="p-2 hover:bg-gray-200 rounded-full transition-colors text-gray-400 hover:text-gray-900"
          >
            <X size={24} />
          </button>
        </div>

        <div className="p-6 sm:p-8 overflow-y-auto space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="flex items-center text-sm font-bold text-gray-700 mb-2 ml-1">
                <Calendar size={16} className="mr-2 text-purple-500" />
                Month & Year
              </label>
              <select
                className="w-full appearance-none rounded-2xl border-2 border-gray-100 bg-gray-50 px-4 py-3 text-sm font-semibold text-gray-900 focus:border-purple-500 focus:bg-white focus:outline-none"
                value={selectedMonthKey}
                onChange={(e) => setSelectedMonthKey(e.target.value)}
              >
                {availableMonths.length === 0 ? (
                  <option value={selectedMonthKey}>{formatMonthLabel(selectedMonthKey)} (No snapshots)</option>
                ) : (
                  availableMonths.map((ym) => (
                    <option key={ym} value={ym}>
                      {formatMonthLabel(ym)}
                    </option>
                  ))
                )}
              </select>
            </div>
            <div className="flex items-end">
              <button
                onClick={handleExport}
                disabled={downloading || monthRows.filter((r) => r.hasData).length === 0}
                className="w-full flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-200 disabled:text-gray-400 text-white text-sm font-bold py-3 px-6 rounded-2xl transition shadow-sm"
              >
                <Download size={18} />
                {downloading ? "Exporting..." : "Export to Excel"}
              </button>
            </div>
          </div>

          {loading ? (
            <div className="flex flex-col items-center justify-center py-20">
              <div className="w-10 h-10 border-4 border-purple-500 border-t-transparent rounded-full animate-spin mb-3" />
              <p className="text-sm font-bold text-gray-500">Loading monthly snapshots...</p>
            </div>
          ) : errorInfo ? (
            <div className="rounded-2xl bg-red-50 border border-red-200 p-8 text-center">
              <AlertTriangle size={28} className="text-red-500 mx-auto mb-2" />
              <p className="text-sm font-bold text-red-700">{errorInfo.message}</p>
              <button
                onClick={loadHistory}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gray-900 text-white text-xs font-bold"
              >
                <RefreshCw size={14} /> Retry
              </button>
            </div>
          ) : monthRows.length === 0 ? (
            <div className="text-center py-16 bg-gray-50 rounded-3xl border-2 border-dashed border-gray-200">
              <p className="text-gray-500 font-bold">No historical snapshots available for this month.</p>
            </div>
          ) : (
            <div className="overflow-x-auto ring-1 ring-gray-200 rounded-2xl">
              <table className="min-w-full divide-y divide-gray-200 text-xs">
                <thead className="bg-gray-50 text-gray-500 uppercase tracking-wider font-bold">
                  <tr>
                    <th className="px-4 py-3 text-left">Student Name</th>
                    <th className="px-3 py-3 text-center">Baseline</th>
                    <th className="px-3 py-3 text-center">Current Total</th>
                    <th className="px-3 py-3 text-center">+Easy</th>
                    <th className="px-3 py-3 text-center">+Med</th>
                    <th className="px-3 py-3 text-center">+Hard</th>
                    <th className="px-3 py-3 text-center">+Total</th>
                    <th className="px-3 py-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {monthRows.map((r) => (
                    <tr key={r.id} className="hover:bg-purple-50/30 transition-colors">
                      <td className="px-4 py-3 font-bold text-gray-900 whitespace-nowrap">{r.displayName}</td>
                      <td className="px-3 py-3 text-center text-gray-600">{fmtNum(r.baselineTotal)}</td>
                      <td className="px-3 py-3 text-center font-bold text-gray-900">{fmtNum(r.monthLatest?.total)}</td>
                      <td className="px-3 py-3 text-center text-emerald-700 font-semibold">{fmtDelta(r.gainEasy)}</td>
                      <td className="px-3 py-3 text-center text-amber-700 font-semibold">{fmtDelta(r.gainMedium)}</td>
                      <td className="px-3 py-3 text-center text-red-700 font-semibold">{fmtDelta(r.gainHard)}</td>
                      <td className="px-3 py-3 text-center font-extrabold text-indigo-700">{fmtDelta(r.gainTotal)}</td>
                      <td className="px-3 py-3 text-center">
                        {r.hasData ? (
                          <span className="px-2.5 py-0.5 rounded-full bg-green-100 text-green-700 font-bold text-[11px]">
                            Available
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[11px]">
                            N/A
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Motion.div>
    </div>
  );
}
