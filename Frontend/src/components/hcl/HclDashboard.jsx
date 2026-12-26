import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  Users,
  CheckCircle2,
  AlertTriangle,
  TrendingUp,
  Clock,
  Download,
  RefreshCw,
  Search,
  ArrowUpDown,
  Shield,
  BarChart3,
  ExternalLink,
  Calendar,
  Lock,
} from "lucide-react";
import api from "../../api";
import HclMemberDetailModal from "./HclMemberDetailModal";

const DEFAULT_SLUG = "hcl-2026";

function formatIST(dateStr) {
  if (!dateStr) return "Not synced yet";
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

function CohortTrendSvg({ series }) {
  if (!series || series.length < 2) {
    return (
      <div className="flex flex-col items-center justify-center h-48 rounded-2xl border-2 border-dashed border-gray-200 bg-gray-50 text-center px-4">
        <Calendar size={24} className="text-gray-300 mb-2" />
        <p className="text-xs font-bold text-gray-500">No multi-day trend data yet</p>
        <p className="text-[11px] text-gray-400 mt-1">
          Historical charts populate only from real recorded snapshots (never fabricated).
        </p>
      </div>
    );
  }

  const w = 640;
  const h = 190;
  const px = 44;
  const py = 24;
  const vals = series.map((d) => d.improvementTotal);
  const minV = Math.min(0, ...vals);
  const maxV = Math.max(1, ...vals);
  const span = Math.max(maxV - minV, 1);

  const pts = series.map((d, i) => ({
    x: px + (i / (series.length - 1)) * (w - px * 2),
    y: h - py - ((d.improvementTotal - minV) / span) * (h - py * 2),
    ...d,
  }));
  const poly = pts.map((p) => `${p.x},${p.y}`).join(" ");

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-48" role="img" aria-label="Cohort improvement over time">
      <line x1={px} y1={h - py} x2={w - px} y2={h - py} stroke="#E5E7EB" strokeWidth="1" />
      <line x1={px} y1={py} x2={w - px} y2={py} stroke="#F3F4F6" strokeWidth="1" strokeDasharray="4 4" />
      <polyline fill="none" stroke="#1D4ED8" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" points={poly} />
      {pts.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r="4" fill="#1D4ED8" stroke="#FFFFFF" strokeWidth="2">
          <title>{`${p.date}: ${p.improvementTotal >= 0 ? "+" : ""}${p.improvementTotal} total gain (${p.memberCount} students)`}</title>
        </circle>
      ))}
      <text x={px} y={py - 6} fontSize="10" fill="#6B7280">{maxV}</text>
      <text x={px} y={h - 7} fontSize="10" fill="#6B7280">{minV}</text>
      <text x={px} y={h - 7} dx="20" fontSize="9" fill="#9CA3AF">{pts[0].date}</text>
      <text x={w - px} y={h - 7} textAnchor="end" fontSize="9" fill="#9CA3AF">{pts[pts.length - 1].date}</text>
    </svg>
  );
}

export default function HclDashboard({ groupSlug = DEFAULT_SLUG, onNotify }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [authRequired, setAuthRequired] = useState(false);

  // Separate in-memory-only tokens (NEVER stored in localStorage, sessionStorage, or env bundles)
  const [readTokenInput, setReadTokenInput] = useState("");
  const [activeReadToken, setActiveReadToken] = useState("");
  const [adminKeyInput, setAdminKeyInput] = useState("");
  const [activeAdminKey, setActiveAdminKey] = useState("");
  const [showAdminPanel, setShowAdminPanel] = useState(false);

  const [group, setGroup] = useState(null);
  const [summary, setSummary] = useState(null);
  const [leaderboard, setLeaderboard] = useState([]);
  const [analytics, setAnalytics] = useState(null);

  // Table search & sort state
  const [searchQuery, setSearchQuery] = useState("");
  const [sortField, setSortField] = useState("progressTotal");
  const [sortDir, setSortDir] = useState("desc");

  // Report controls
  const [reportType, setReportType] = useState("cohort");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  // Detail modal
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);
  const [detailData, setDetailData] = useState(null);

  const readHeaders = useMemo(() => {
    const h = {};
    if (activeReadToken) h["x-read-token"] = activeReadToken;
    if (activeAdminKey) h["x-admin-secret"] = activeAdminKey;
    return h;
  }, [activeReadToken, activeAdminKey]);

  const authHeaders = useMemo(
    () => (activeAdminKey ? { "x-admin-secret": activeAdminKey } : {}),
    [activeAdminKey]
  );

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    setAuthRequired(false);
    try {
      const [gRes, sRes, lRes, aRes] = await Promise.all([
        api.get(`/api/groups/${groupSlug}`, { headers: readHeaders }),
        api.get(`/api/groups/${groupSlug}/summary`, { headers: readHeaders }),
        api.get(`/api/groups/${groupSlug}/leaderboard`, { headers: readHeaders }),
        api.get(`/api/groups/${groupSlug}/analytics`, { headers: readHeaders }),
      ]);
      setGroup(gRes.data);
      setSummary(sRes.data);
      setLeaderboard(lRes.data?.leaderboard || []);
      setAnalytics(aRes.data);
    } catch (err) {
      const status = err.response?.status;
      if (status === 401 || status === 503) {
        setAuthRequired(true);
        setError(
          status === 503
            ? "Server requires GROUPS_READ_TOKEN or ADMIN_TRIGGER_SECRET to be configured before accessing placement cohort data."
            : "This cohort is protected. Enter a read-only viewer token (not the shared automation secret) to view HCL data."
        );
      } else if (status === 404) {
        setGroup(null);
        setSummary(null);
        setLeaderboard([]);
        setAnalytics(null);
        setError("HCL cohort (hcl-2026) has not been initialized in the database yet.");
      } else {
        setError(err.response?.data?.message || "Failed to load HCL dashboard data.");
      }
    } finally {
      setLoading(false);
    }
  }, [groupSlug, readHeaders]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const notify = (message, type = "info") => {
    if (onNotify) onNotify(message, type);
  };

  const handleReadUnlock = (e) => {
    e.preventDefault();
    setActiveReadToken(readTokenInput.trim());
    setReadTokenInput("");
  };

  const handleUnlock = (e) => {
    e.preventDefault();
    setActiveAdminKey(adminKeyInput.trim());
    setAdminKeyInput("");
  };

  const handleSort = (field) => {
    if (sortField === field) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir(field === "displayName" || field === "rank" ? "asc" : "desc");
    }
  };

  const filteredAndSorted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? leaderboard.filter(
          (r) =>
            r.displayName?.toLowerCase().includes(q) ||
            r.leetcodeUsername?.toLowerCase().includes(q)
        )
      : leaderboard;

    const getValue = (r) => {
      switch (sortField) {
        case "rank":
          return r.rank ?? 9999;
        case "displayName":
          return r.displayName?.toLowerCase() || "";
        case "lifetimeEasy":
          return r.current?.easy ?? null;
        case "lifetimeMedium":
          return r.current?.medium ?? null;
        case "lifetimeHard":
          return r.current?.hard ?? null;
        case "lifetimeTotal":
          return r.current?.total ?? null;
        case "baselineTotal":
          return r.baseline?.total ?? null;
        case "gainEasy":
          return r.progress?.easy ?? null;
        case "gainMedium":
          return r.progress?.medium ?? null;
        case "gainHard":
          return r.progress?.hard ?? null;
        case "daily":
          return r.dailyProgress?.hasData ? r.dailyProgress.total : null;
        case "weekly":
          return r.weeklyProgress?.hasData ? r.weeklyProgress.total : null;
        case "monthly":
          return r.monthlyProgress?.hasData ? r.monthlyProgress.total : null;
        case "progressTotal":
        default:
          return r.progressTotal ?? null;
      }
    };

    return [...list].sort((a, b) => {
      const av = getValue(a);
      const bv = getValue(b);
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (typeof av === "string" && typeof bv === "string") {
        return sortDir === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
      }
      return sortDir === "asc" ? av - bv : bv - av;
    });
  }, [leaderboard, searchQuery, sortField, sortDir]);

  const openMemberDetail = async (memberId) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    setDetailData(null);
    try {
      const res = await api.get(`/api/groups/${groupSlug}/members/${memberId}/history`, {
        headers: readHeaders,
      });
      setDetailData(res.data);
    } catch (err) {
      setDetailError(err.response?.data?.message || "Failed to load student details.");
    } finally {
      setDetailLoading(false);
    }
  };

  const handleDownloadReport = async () => {
    setDownloading(true);
    try {
      const params = new URLSearchParams({ type: reportType });
      if (reportType === "custom") {
        if (customStart) params.set("startDate", customStart);
        if (customEnd) params.set("endDate", customEnd);
      }
      const res = await api.get(`/api/groups/${groupSlug}/report?${params.toString()}`, {
        headers: readHeaders,
        responseType: "blob",
      });
      const blob = new Blob([res.data], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${groupSlug}_${reportType}_report.xlsx`;
      link.click();
      window.URL.revokeObjectURL(url);
      notify("HCL Excel report downloaded.", "success");
    } catch (err) {
      notify(err.response?.data?.message || "Failed to download report.", "error");
    } finally {
      setDownloading(false);
    }
  };

  const handleInitBaseline = async () => {
    if (!activeAdminKey) return;
    setActionBusy(true);
    try {
      const res = await api.post(`/api/groups/${groupSlug}/baseline`, {}, { headers: authHeaders });
      notify(`Baseline processed: ${res.data.established} established, ${res.data.alreadyEstablished} existing, ${res.data.unavailable} unavailable.`, "success");
      await loadDashboard();
    } catch (err) {
      notify(err.response?.data?.message || "Baseline initialization failed.", "error");
    } finally {
      setActionBusy(false);
    }
  };

  const handleRefreshCohort = async () => {
    if (!activeAdminKey) return;
    setActionBusy(true);
    try {
      const res = await api.post(
        `/api/groups/${groupSlug}/refresh`,
        { periodType: "daily" },
        { headers: authHeaders }
      );
      notify(`Cohort refreshed: ${res.data.updated} updated, ${res.data.unavailable} unavailable.`, "success");
      await loadDashboard();
    } catch (err) {
      notify(err.response?.data?.message || "Cohort refresh failed.", "error");
    } finally {
      setActionBusy(false);
    }
  };

  const handleRefreshMember = async (memberId) => {
    if (!activeAdminKey) return;
    try {
      await api.post(
        `/api/groups/${groupSlug}/members/${memberId}/refresh`,
        { periodType: "manual" },
        { headers: authHeaders }
      );
      notify("Student stats refreshed.", "success");
      await openMemberDetail(memberId);
      await loadDashboard();
    } catch (err) {
      notify(err.response?.data?.message || "Failed to refresh student.", "error");
    }
  };

  if (loading) {
    return (
      <div className="w-full max-w-7xl mx-auto space-y-6 animate-pulse">
        <div className="h-24 bg-white rounded-3xl border border-gray-100" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-white rounded-2xl border border-gray-100" />
          ))}
        </div>
        <div className="h-96 bg-white rounded-3xl border border-gray-100" />
      </div>
    );
  }

  if (authRequired) {
    return (
      <div className="w-full max-w-lg mx-auto bg-white border border-gray-200 rounded-3xl shadow-xl p-8 text-center">
        <div className="w-14 h-14 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center mx-auto mb-4">
          <Lock size={28} />
        </div>
        <h2 className="text-xl font-extrabold text-gray-900">Protected Placement Cohort</h2>
        <p className="text-sm text-gray-500 mt-2">{error}</p>
        <form onSubmit={handleReadUnlock} className="mt-6 space-y-3">
          <input
            type="password"
            value={readTokenInput}
            onChange={(e) => setReadTokenInput(e.target.value)}
            placeholder="Enter read-only viewer token (memory only)"
            className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm font-medium focus:outline-none focus:border-blue-500 focus:bg-white"
            required
          />
          <button
            type="submit"
            className="w-full rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold py-3 text-sm transition"
          >
            View HCL Dashboard (Read-Only)
          </button>
        </form>
        <p className="text-[11px] text-gray-400 mt-3">
          Keys are held strictly in React memory for this view and never saved to browser storage.
        </p>
      </div>
    );
  }

  if (error && !group) {
    return (
      <div className="w-full max-w-2xl mx-auto bg-white border border-gray-200 rounded-3xl shadow-lg p-10 text-center">
        <AlertTriangle size={34} className="text-amber-500 mx-auto mb-3" />
        <h2 className="text-xl font-extrabold text-gray-900">HCL Cohort Unavailable</h2>
        <p className="text-sm text-gray-500 mt-2">{error}</p>
        <button
          onClick={loadDashboard}
          className="mt-6 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 text-white font-bold text-sm hover:bg-blue-700 transition"
        >
          <RefreshCw size={16} /> Retry
        </button>
      </div>
    );
  }

  const difficultyCards = [
    { label: "Easy", lifetime: summary?.totalLifetime?.easy ?? 0, gain: summary?.totalImprovement?.easy ?? 0, color: "emerald" },
    { label: "Medium", lifetime: summary?.totalLifetime?.medium ?? 0, gain: summary?.totalImprovement?.medium ?? 0, color: "amber" },
    { label: "Hard", lifetime: summary?.totalLifetime?.hard ?? 0, gain: summary?.totalImprovement?.hard ?? 0, color: "red" },
    { label: "Total", lifetime: summary?.totalLifetime?.total ?? 0, gain: summary?.totalImprovement?.total ?? 0, color: "blue" },
  ];

  const topPerformers = analytics?.topPerformers || [];
  const maxTopGain = Math.max(1, ...topPerformers.map((p) => Math.max(0, p.progressTotal ?? 0)));

  return (
    <div className="w-full max-w-7xl mx-auto space-y-6">
      {/* Header Banner */}
      <div className="bg-white border border-gray-100 rounded-3xl shadow-sm p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-extrabold uppercase tracking-wide mb-2">
            Placement Tracking · {group?.company || "HCL"}
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-900 tracking-tight">
            {group?.name || "HCL Performance Tracker"}
          </h2>
          <p className="text-xs text-gray-500 mt-1 flex items-center gap-1.5">
            <Clock size={14} className="text-blue-500" />
            Last synced: <strong className="text-gray-700">{formatIST(summary?.lastSyncedAt)}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={loadDashboard}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-gray-200 bg-white text-gray-700 text-xs font-bold hover:bg-gray-50 transition"
          >
            <RefreshCw size={14} /> Refresh View
          </button>
          <button
            onClick={() => setShowAdminPanel((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-gray-200 bg-gray-900 text-white text-xs font-bold hover:bg-black transition"
          >
            <Shield size={14} /> Admin Controls
          </button>
        </div>
      </div>

      {/* Collapsible Admin Controls Panel */}
      {showAdminPanel && (
        <div className="bg-gray-900 text-white rounded-3xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-extrabold uppercase tracking-wider text-blue-300">
                Administrator Actions
              </h3>
              <p className="text-xs text-gray-400 mt-0.5">
                Schedule status: <strong className="text-white">{group?.scheduleConfig?.enabled ? "Enabled" : "Disabled (Manual Only)"}</strong> · Frequency: {group?.scheduleConfig?.frequency || "manual"}
              </p>
            </div>
            {!activeAdminKey && (
              <form onSubmit={handleUnlock} className="flex gap-2">
                <input
                  type="password"
                  value={adminKeyInput}
                  onChange={(e) => setAdminKeyInput(e.target.value)}
                  placeholder="Admin key (in-memory only)"
                  className="rounded-xl bg-gray-800 border border-gray-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-blue-400"
                />
                <button type="submit" className="px-3 py-2 rounded-xl bg-blue-600 text-xs font-bold hover:bg-blue-500">
                  Authorize
                </button>
              </form>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              disabled={!activeAdminKey || actionBusy}
              onClick={handleInitBaseline}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-bold transition"
            >
              Initialize Missing Baselines
            </button>
            <button
              disabled={!activeAdminKey || actionBusy}
              onClick={handleRefreshCohort}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-bold transition"
            >
              Refresh Complete Cohort
            </button>
          </div>
          <p className="text-[11px] text-gray-400">
            Production emails and automated cron schedules remain disabled until approved. Never store secrets in frontend env bundles or browser storage.
          </p>
        </div>
      )}

      {/* Cohort Overview KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-gray-100 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between text-gray-500 text-xs font-bold uppercase tracking-wide">
            <span>Enrolled Students</span>
            <Users size={16} className="text-blue-500" />
          </div>
          <p className="text-3xl font-extrabold text-gray-900 mt-2">{summary?.totalMembers ?? 0}</p>
          <p className="text-[11px] text-gray-400 mt-1">{summary?.activeMembers ?? 0} active</p>
        </div>

        <div className="bg-white border border-gray-100 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between text-gray-500 text-xs font-bold uppercase tracking-wide">
            <span>Baselines Ready</span>
            <CheckCircle2 size={16} className="text-emerald-500" />
          </div>
          <p className="text-3xl font-extrabold text-gray-900 mt-2">
            {summary?.membersWithBaseline ?? 0}
            <span className="text-base font-semibold text-gray-400"> / {summary?.totalMembers ?? 0}</span>
          </p>
          <p className="text-[11px] text-gray-400 mt-1">
            {summary?.membersPendingBaseline ?? 0} pending · {summary?.membersUnavailable ?? 0} unavailable
          </p>
        </div>

        <div className="bg-white border border-gray-100 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between text-gray-500 text-xs font-bold uppercase tracking-wide">
            <span>HCL Period Gain</span>
            <TrendingUp size={16} className="text-indigo-500" />
          </div>
          <p className="text-3xl font-extrabold text-indigo-700 mt-2">
            +{summary?.totalImprovement?.total ?? 0}
          </p>
          <p className="text-[11px] text-gray-400 mt-1">
            Avg {summary?.averageImprovement?.total ?? 0} / student
          </p>
        </div>

        <div className="bg-white border border-gray-100 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between text-gray-500 text-xs font-bold uppercase tracking-wide">
            <span>Lifetime Solved</span>
            <BarChart3 size={16} className="text-purple-500" />
          </div>
          <p className="text-3xl font-extrabold text-gray-900 mt-2">{summary?.totalLifetime?.total ?? 0}</p>
          <p className="text-[11px] text-gray-400 mt-1">
            {summary?.negativeDeltaCount ? (
              <span className="text-red-600 font-semibold">{summary.negativeDeltaCount} anomaly flag(s)</span>
            ) : (
              "All deltas nominal"
            )}
          </p>
        </div>
      </div>

      {/* Difficulty-wise Breakdown */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {difficultyCards.map((d) => (
          <div key={d.label} className="bg-white border border-gray-100 rounded-2xl p-4 shadow-sm">
            <p className="text-xs font-extrabold uppercase tracking-wider text-gray-500">{d.label}</p>
            <div className="mt-2 flex items-baseline justify-between">
              <div>
                <p className="text-[11px] text-gray-400 font-medium">Lifetime</p>
                <p className="text-xl font-extrabold text-gray-900">{d.lifetime}</p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-gray-400 font-medium">HCL Gain</p>
                <p className="text-xl font-extrabold text-emerald-700">{fmtDelta(d.gain)}</p>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Analytics Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-gray-100 rounded-3xl p-6 shadow-sm">
          <h3 className="text-base font-extrabold text-gray-900 mb-3">Overall Progress Over Time</h3>
          <CohortTrendSvg series={analytics?.trendSeries || []} />
        </div>

        <div className="bg-white border border-gray-100 rounded-3xl p-6 shadow-sm">
          <h3 className="text-base font-extrabold text-gray-900 mb-3">Top Performers (Gain)</h3>
          {topPerformers.length === 0 ? (
            <div className="h-44 flex items-center justify-center text-xs text-gray-400 bg-gray-50 rounded-2xl border border-dashed border-gray-200 px-4 text-center">
              Top performers appear once baselines and snapshots are captured.
            </div>
          ) : (
            <div className="space-y-3">
              {topPerformers.map((p) => (
                <div key={p.memberId}>
                  <div className="flex items-center justify-between text-xs font-bold mb-1">
                    <span className="text-gray-800 truncate">
                      #{p.rank} {p.displayName}
                    </span>
                    <span className="text-emerald-700 ml-2">{fmtDelta(p.progressTotal)}</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-gray-100 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 rounded-full transition-all"
                      style={{ width: `${Math.max(4, ((Math.max(0, p.progressTotal ?? 0)) / maxTopGain) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Report Export Toolbar */}
      <div className="bg-white border border-gray-100 rounded-3xl p-5 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-extrabold text-gray-900">HCL Excel Reports</h3>
          <p className="text-xs text-gray-500">Independent from academic Excel report formats.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={reportType}
            onChange={(e) => setReportType(e.target.value)}
            className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-xs font-bold text-gray-800"
          >
            <option value="cohort">Complete Cohort Report</option>
            <option value="daily">Daily Progress Report</option>
            <option value="weekly">Weekly Progress Report</option>
            <option value="monthly">Monthly Progress Report</option>
            <option value="custom">Custom Date Range</option>
          </select>
          {reportType === "custom" && (
            <>
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="rounded-xl border border-gray-200 bg-gray-50 px-2.5 py-2 text-xs"
                aria-label="Start date"
              />
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="rounded-xl border border-gray-200 bg-gray-50 px-2.5 py-2 text-xs"
                aria-label="End date"
              />
            </>
          )}
          <button
            disabled={downloading}
            onClick={handleDownloadReport}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold transition"
          >
            <Download size={14} /> {downloading ? "Generating..." : "Download Excel"}
          </button>
        </div>
      </div>

      {/* Student Performance Table */}
      <div className="bg-white border border-gray-100 rounded-3xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h3 className="text-base font-extrabold text-gray-900">Student Performance Table</h3>
          <div className="relative w-full sm:w-72">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search student or username..."
              className="w-full rounded-xl border border-gray-200 bg-gray-50 pl-9 pr-3 py-2 text-xs font-medium focus:outline-none focus:border-blue-500 focus:bg-white"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-xs">
            <thead className="bg-gray-50 text-gray-500 uppercase tracking-wider font-bold">
              <tr>
                {[
                  { key: "rank", label: "Rank" },
                  { key: "displayName", label: "Student", align: "left" },
                  { key: "lifetimeEasy", label: "E" },
                  { key: "lifetimeMedium", label: "M" },
                  { key: "lifetimeHard", label: "H" },
                  { key: "lifetimeTotal", label: "Total" },
                  { key: "baselineTotal", label: "Baseline" },
                  { key: "gainEasy", label: "+E" },
                  { key: "gainMedium", label: "+M" },
                  { key: "gainHard", label: "+H" },
                  { key: "progressTotal", label: "+Total" },
                  { key: "daily", label: "1d" },
                  { key: "weekly", label: "7d" },
                  { key: "monthly", label: "30d" },
                ].map((col) => (
                  <th
                    key={col.key}
                    onClick={() => handleSort(col.key)}
                    className={`px-3 py-3 cursor-pointer hover:bg-gray-100 select-none whitespace-nowrap ${
                      col.align === "left" ? "text-left" : "text-center"
                    }`}
                  >
                    <span className="inline-flex items-center gap-1">
                      {col.label}
                      <ArrowUpDown size={11} className={sortField === col.key ? "text-blue-600" : "text-gray-300"} />
                    </span>
                  </th>
                ))}
                <th className="px-3 py-3 text-center whitespace-nowrap">Last Sync</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white">
              {filteredAndSorted.length === 0 ? (
                <tr>
                  <td colSpan={15} className="px-4 py-12 text-center text-gray-400 font-semibold">
                    No matching cohort members found.
                  </td>
                </tr>
              ) : (
                filteredAndSorted.map((row) => (
                  <tr key={row.memberId} className="hover:bg-blue-50/40 transition-colors">
                    <td className="px-3 py-3 text-center font-extrabold text-gray-700">
                      {row.rank ?? "-"}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <button
                        onClick={() => openMemberDetail(row.memberId)}
                        className="font-bold text-gray-900 hover:text-blue-600 text-left block"
                      >
                        {row.displayName}
                      </button>
                      <a
                        href={row.leetcodeLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-gray-400 hover:text-blue-600"
                      >
                        @{row.leetcodeUsername}
                        <ExternalLink size={10} />
                      </a>
                    </td>
                    <td className="px-3 py-3 text-center text-gray-600">{fmtNum(row.current?.easy)}</td>
                    <td className="px-3 py-3 text-center text-gray-600">{fmtNum(row.current?.medium)}</td>
                    <td className="px-3 py-3 text-center text-gray-600">{fmtNum(row.current?.hard)}</td>
                    <td className="px-3 py-3 text-center font-bold text-gray-900">{fmtNum(row.current?.total)}</td>
                    <td className="px-3 py-3 text-center text-gray-500">{fmtNum(row.baseline?.total)}</td>
                    <td className="px-3 py-3 text-center font-semibold text-emerald-700">{fmtDelta(row.progress?.easy)}</td>
                    <td className="px-3 py-3 text-center font-semibold text-amber-700">{fmtDelta(row.progress?.medium)}</td>
                    <td className="px-3 py-3 text-center font-semibold text-red-700">{fmtDelta(row.progress?.hard)}</td>
                    <td className="px-3 py-3 text-center font-extrabold whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${
                          typeof row.progress?.total === "number"
                            ? row.progress.total < 0
                              ? "bg-red-100 text-red-700"
                              : row.progress.total > 0
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-gray-100 text-gray-700"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {row.hasNegativeDelta && <AlertTriangle size={11} />}
                        {fmtDelta(row.progress?.total)}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-center text-gray-600">
                      {row.dailyProgress?.hasData ? fmtDelta(row.dailyProgress.total) : "N/A"}
                    </td>
                    <td className="px-3 py-3 text-center text-gray-600">
                      {row.weeklyProgress?.hasData ? fmtDelta(row.weeklyProgress.total) : "N/A"}
                    </td>
                    <td className="px-3 py-3 text-center text-gray-600">
                      {row.monthlyProgress?.hasData ? fmtDelta(row.monthlyProgress.total) : "N/A"}
                    </td>
                    <td className="px-3 py-3 text-center text-[11px] text-gray-400 whitespace-nowrap">
                      {formatIST(row.lastSyncedAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Member Detail Modal */}
      <HclMemberDetailModal
        isOpen={detailOpen}
        onClose={() => setDetailOpen(false)}
        data={detailData}
        loading={detailLoading}
        error={detailError}
        onRefreshMember={handleRefreshMember}
        canAdminAction={Boolean(activeAdminKey)}
      />
    </div>
  );
}
