import React, { useState, useEffect, useMemo, useCallback } from "react";
import { motion as Motion } from "framer-motion";
import { Trophy, X, RefreshCw, ExternalLink } from "lucide-react";
import api from "../../api";
import { classifyPlacementApiError } from "../../utils/apiErrors";

function fmtNum(v) {
  return typeof v === "number" ? v.toLocaleString("en-IN") : "N/A";
}

export default function PlacementRankingsModal({
  isOpen,
  onClose,
  groupSlug,
  companyLabel,
  staffToken,
  onAuthExpired,
}) {
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState(null);
  const [rows, setRows] = useState([]);

  const loadRankings = useCallback(async () => {
    if (!groupSlug) return;
    setLoading(true);
    setErrorInfo(null);
    const headers = staffToken ? { "x-staff-token": staffToken } : {};
    try {
      const res = await api.get(`/api/groups/${groupSlug}/leaderboard`, { headers });
      setRows(res.data?.leaderboard || []);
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
    if (isOpen && groupSlug) loadRankings();
  }, [isOpen, groupSlug, loadRankings]);

  // Rank strictly by lifetime total LeetCode problems solved descending (academic tie convention)
  const rankedRows = useMemo(() => {
    const sorted = [...rows].sort((a, b) => {
      const at = a.current?.total ?? null;
      const bt = b.current?.total ?? null;
      if (at === null && bt === null) return a.displayName.localeCompare(b.displayName);
      if (at === null) return 1;
      if (bt === null) return -1;
      if (bt !== at) return bt - at;
      return a.displayName.localeCompare(b.displayName);
    });

    let lastTotal = null;
    let lastRank = 0;
    return sorted.map((r, idx) => {
      const val = r.current?.total ?? null;
      if (val === null) return { ...r, displayRank: null };
      if (lastTotal === null || val !== lastTotal) {
        lastRank = idx + 1;
        lastTotal = val;
      }
      return { ...r, displayRank: lastRank };
    });
  }, [rows]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-md p-2 sm:p-4">
      <Motion.div
        initial={{ opacity: 0, y: 18, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.22 }}
        className="w-full max-w-[96vw] bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
      >
        <div className="px-6 sm:px-8 py-5 border-b border-gray-100 bg-gray-50/70 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-blue-100 p-2.5 rounded-2xl text-blue-600">
              <Trophy size={22} />
            </div>
            <h2 className="text-2xl font-extrabold text-gray-900">
              {companyLabel} Rankings
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close rankings modal"
            className="p-2 hover:bg-gray-200 rounded-full text-gray-400 hover:text-gray-900 transition"
          >
            <X size={22} />
          </button>
        </div>

        <div className="p-5 sm:p-7 overflow-y-auto">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-20">
              <div className="w-10 h-10 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mb-3" />
              <p className="text-sm font-bold text-gray-500">Loading rankings...</p>
            </div>
          ) : errorInfo ? (
            <div className="rounded-2xl bg-red-50 border border-red-200 p-8 text-center">
              <p className="text-sm font-bold text-red-700">{errorInfo.message}</p>
              <button
                onClick={loadRankings}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gray-900 text-white text-sm font-bold"
              >
                <RefreshCw size={15} /> Retry
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto ring-1 ring-gray-200 rounded-2xl">
              <table className="min-w-full divide-y divide-gray-200 text-sm sm:text-[15px]">
                <thead className="bg-gray-100 text-gray-700 uppercase tracking-wide text-xs font-bold">
                  <tr>
                    <th className="px-4 py-3 text-center">Rank</th>
                    <th className="px-4 py-3 text-left">Student Name</th>
                    <th className="px-4 py-3 text-center">Easy</th>
                    <th className="px-4 py-3 text-center">Medium</th>
                    <th className="px-4 py-3 text-center">Hard</th>
                    <th className="px-4 py-3 text-center">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {rankedRows.map((row) => (
                    <tr key={row.memberId} className="hover:bg-blue-50/40 transition-colors">
                      <td className="px-4 py-3.5 text-center font-extrabold text-gray-900">
                        {row.displayRank ?? "-"}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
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
                      <td className="px-4 py-3.5 text-center text-emerald-700 font-semibold">
                        {fmtNum(row.current?.easy)}
                      </td>
                      <td className="px-4 py-3.5 text-center text-amber-700 font-semibold">
                        {fmtNum(row.current?.medium)}
                      </td>
                      <td className="px-4 py-3.5 text-center text-red-700 font-semibold">
                        {fmtNum(row.current?.hard)}
                      </td>
                      <td className="px-4 py-3.5 text-center font-extrabold text-gray-900">
                        {fmtNum(row.current?.total)}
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
