import React from "react";
import { motion as Motion } from "framer-motion";
import {
  X,
  ExternalLink,
  TrendingUp,
  AlertTriangle,
  Clock,
  Calendar,
  RefreshCw,
} from "lucide-react";

function formatIST(dateStr) {
  if (!dateStr) return "Not synced";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return "N/A";
  return d.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtNum(v) {
  return typeof v === "number" ? v : "N/A";
}

function fmtDelta(v) {
  if (typeof v !== "number") return "N/A";
  return v > 0 ? `+${v}` : String(v);
}

function TrendLineChart({ snapshots }) {
  const valid = [...(snapshots || [])]
    .filter((s) => s.availabilityStatus === "available" && typeof s.total === "number")
    .sort((a, b) => new Date(a.capturedAt).getTime() - new Date(b.capturedAt).getTime());

  if (valid.length < 2) {
    return (
      <div className="flex flex-col items-center justify-center h-40 rounded-2xl border-2 border-dashed border-gray-200 bg-gray-50 text-center px-4">
        <Calendar size={22} className="text-gray-300 mb-2" />
        <p className="text-xs font-semibold text-gray-500">
          Insufficient historical snapshots for a trend chart yet.
        </p>
        <p className="text-[11px] text-gray-400 mt-0.5">
          Trend points appear automatically once at least 2 valid snapshots exist.
        </p>
      </div>
    );
  }

  const width = 640;
  const height = 160;
  const padX = 36;
  const padY = 20;
  const values = valid.map((s) => s.total);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(maxVal - minVal, 1);

  const points = valid.map((s, idx) => {
    const x = padX + (idx / (valid.length - 1)) * (width - padX * 2);
    const y = height - padY - ((s.total - minVal) / span) * (height - padY * 2);
    return { x, y, total: s.total, date: s.capturedAt };
  });

  const polyline = points.map((p) => `${p.x},${p.y}`).join(" ");

  return (
    <div className="w-full overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-44" role="img" aria-label="Student progress trend chart">
        <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="#E5E7EB" strokeWidth="1" />
        <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="#F3F4F6" strokeWidth="1" strokeDasharray="4 4" />
        <polyline fill="none" stroke="#2563EB" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" points={polyline} />
        {points.map((p, i) => (
          <g key={i}>
            <circle cx={p.x} cy={p.y} r="4" fill="#2563EB" stroke="#FFFFFF" strokeWidth="2">
              <title>{`${formatIST(p.date)}: ${p.total} solved`}</title>
            </circle>
          </g>
        ))}
        <text x={padX} y={padY - 5} fontSize="10" fill="#6B7280">{maxVal}</text>
        <text x={padX} y={height - 6} fontSize="10" fill="#6B7280">{minVal}</text>
      </svg>
    </div>
  );
}

export default function HclMemberDetailModal({
  isOpen,
  onClose,
  data,
  loading,
  error,
  onRefreshMember,
  canAdminAction,
}) {
  if (!isOpen) return null;

  const member = data?.member;
  const baseline = data?.baseline;
  const snapshots = data?.snapshots || [];
  const latest = snapshots[0] || null;
  const progress = data?.progress || {};

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-4">
      <Motion.div
        initial={{ opacity: 0, y: 18, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.22 }}
        className="w-full max-w-4xl bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="px-6 py-5 border-b border-gray-100 bg-gray-50/70 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-extrabold text-gray-900">
              {member?.displayName || "Student Performance"}
            </h2>
            {member?.leetcodeLink && (
              <a
                href={member.leetcodeLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-600 hover:text-blue-800 mt-1"
              >
                @{member.leetcodeUsername}
                <ExternalLink size={14} />
              </a>
            )}
          </div>
          <div className="flex items-center gap-2">
            {canAdminAction && member?.id && (
              <button
                onClick={() => onRefreshMember(member.id)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 transition"
              >
                <RefreshCw size={14} />
                Refresh
              </button>
            )}
            <button
              onClick={onClose}
              aria-label="Close detail modal"
              className="p-2 rounded-full text-gray-400 hover:text-gray-800 hover:bg-gray-200 transition"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          {loading ? (
            <div className="space-y-4 animate-pulse">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[1, 2, 3, 4].map((k) => (
                  <div key={k} className="h-20 bg-gray-100 rounded-2xl" />
                ))}
              </div>
              <div className="h-44 bg-gray-100 rounded-2xl" />
            </div>
          ) : error ? (
            <div className="rounded-2xl bg-red-50 border border-red-200 p-6 text-center">
              <AlertTriangle size={24} className="text-red-600 mx-auto mb-2" />
              <p className="text-sm font-bold text-red-700">{error}</p>
            </div>
          ) : (
            <>
              {/* Availability & Sync */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
                <span className="inline-flex items-center gap-1.5">
                  <Clock size={14} className="text-blue-500" />
                  Last synced: <strong className="text-gray-800">{formatIST(latest?.capturedAt)}</strong>
                </span>
                <span
                  className={`px-2.5 py-1 rounded-full font-bold uppercase tracking-wide text-[11px] ${
                    latest?.availabilityStatus === "available"
                      ? "bg-green-100 text-green-700"
                      : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {latest?.availabilityStatus === "available" ? "Stats Available" : "Stats Unavailable"}
                </span>
              </div>

              {/* Baseline vs Latest Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-gray-200 p-4 bg-gray-50/50">
                  <p className="text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">
                    Training Baseline
                  </p>
                  <p className="text-2xl font-extrabold text-gray-900">
                    {baseline?.availabilityStatus === "available" ? baseline.total : "Pending / N/A"}
                  </p>
                  <div className="flex gap-4 mt-2 text-xs font-semibold text-gray-600">
                    <span className="text-emerald-700">Easy: {fmtNum(baseline?.easy)}</span>
                    <span className="text-amber-700">Med: {fmtNum(baseline?.medium)}</span>
                    <span className="text-red-700">Hard: {fmtNum(baseline?.hard)}</span>
                  </div>
                  <p className="text-[11px] text-gray-400 mt-2">
                    Captured: {formatIST(baseline?.capturedAt)}
                  </p>
                </div>

                <div className="rounded-2xl border border-blue-200 p-4 bg-blue-50/40">
                  <p className="text-xs font-bold uppercase tracking-wider text-blue-600 mb-2 flex items-center gap-1">
                    <TrendingUp size={14} /> Current / Training Gain
                  </p>
                  <div className="flex items-baseline gap-3">
                    <span className="text-2xl font-extrabold text-gray-900">
                      {latest?.availabilityStatus === "available" ? latest.total : "N/A"}
                    </span>
                    <span
                      className={`text-sm font-extrabold ${
                        typeof latest?.deltaFromBaseline?.total === "number"
                          ? latest.deltaFromBaseline.total < 0
                            ? "text-red-600"
                            : "text-emerald-700"
                          : "text-gray-400"
                      }`}
                    >
                      {fmtDelta(latest?.deltaFromBaseline?.total)} since baseline
                    </span>
                  </div>
                  <div className="flex gap-4 mt-2 text-xs font-semibold">
                    <span className="text-emerald-700">Easy: {fmtDelta(latest?.deltaFromBaseline?.easy)}</span>
                    <span className="text-amber-700">Med: {fmtDelta(latest?.deltaFromBaseline?.medium)}</span>
                    <span className="text-red-700">Hard: {fmtDelta(latest?.deltaFromBaseline?.hard)}</span>
                  </div>
                  {latest?.hasNegativeDelta && (
                    <p className="text-[11px] text-red-600 font-semibold mt-2 flex items-center gap-1">
                      <AlertTriangle size={12} /> Negative delta flagged for review.
                    </p>
                  )}
                </div>
              </div>

              {/* Rolling Window Progress */}
              <div className="grid grid-cols-3 gap-3">
                {[
                  { label: "Daily (24h)", data: progress.daily },
                  { label: "Weekly (7d)", data: progress.weekly },
                  { label: "Monthly (30d)", data: progress.monthly },
                ].map((win) => (
                  <div key={win.label} className="rounded-2xl border border-gray-200 p-3 text-center">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500">{win.label}</p>
                    <p className="text-lg font-extrabold text-gray-900 mt-1">
                      {win.data?.hasData ? fmtDelta(win.data.total) : "N/A"}
                    </p>
                  </div>
                ))}
              </div>

              {/* Progress Chart */}
              <div>
                <h3 className="text-sm font-extrabold text-gray-800 mb-2">Progress Trend</h3>
                <TrendLineChart snapshots={snapshots} />
              </div>

              {/* Historical Snapshots Table */}
              <div>
                <h3 className="text-sm font-extrabold text-gray-800 mb-2">Snapshot History</h3>
                {snapshots.length === 0 ? (
                  <p className="text-xs text-gray-500 bg-gray-50 rounded-xl p-4 text-center">
                    No snapshots recorded yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto border border-gray-200 rounded-2xl">
                    <table className="min-w-full divide-y divide-gray-200 text-xs">
                      <thead className="bg-gray-50 text-gray-500 uppercase tracking-wider font-bold">
                        <tr>
                          <th className="px-4 py-2.5 text-left">Captured (IST)</th>
                          <th className="px-3 py-2.5 text-center">Period</th>
                          <th className="px-3 py-2.5 text-center">Easy</th>
                          <th className="px-3 py-2.5 text-center">Med</th>
                          <th className="px-3 py-2.5 text-center">Hard</th>
                          <th className="px-3 py-2.5 text-center">Total</th>
                          <th className="px-3 py-2.5 text-center">Gain</th>
                          <th className="px-3 py-2.5 text-center">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 bg-white">
                        {snapshots.map((s, idx) => (
                          <tr key={s._id || idx} className="hover:bg-gray-50">
                            <td className="px-4 py-2 font-medium text-gray-800 whitespace-nowrap">
                              {formatIST(s.capturedAt)}
                            </td>
                            <td className="px-3 py-2 text-center capitalize text-gray-600">{s.periodType}</td>
                            <td className="px-3 py-2 text-center text-gray-700">{fmtNum(s.easy)}</td>
                            <td className="px-3 py-2 text-center text-gray-700">{fmtNum(s.medium)}</td>
                            <td className="px-3 py-2 text-center text-gray-700">{fmtNum(s.hard)}</td>
                            <td className="px-3 py-2 text-center font-bold text-gray-900">{fmtNum(s.total)}</td>
                            <td className="px-3 py-2 text-center font-bold text-emerald-700">
                              {fmtDelta(s.deltaFromBaseline?.total)}
                            </td>
                            <td className="px-3 py-2 text-center">
                              {s.availabilityStatus === "available" ? (
                                <span className="text-green-700 font-semibold">OK</span>
                              ) : (
                                <span className="text-amber-700 font-semibold">N/A</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </Motion.div>
    </div>
  );
}
