import React, { useState, useEffect, useCallback } from "react";
import { motion as Motion } from "framer-motion";
import CustomSelect from "../CustomSelect";
import {
  X,
  Lock,
  Layers,
  Users,
  Building2,
  Mail,
  History,
  Download,
  Upload,
  Plus,
  Trash2,
  Archive,
  Play,
  Pause,
  RefreshCw,
  Search,
  Pencil,
  ArrowLeft,
  ChevronRight,
} from "lucide-react";
import api from "../../api";

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function formatIST(dateStr) {
  if (!dateStr) return "-";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function AdminPanel({ isOpen, onClose, adminToken = "", onNotify, onCatalogChanged, onBatchesChanged }) {
  const [tab, setTab] = useState("batches");
  const [busy, setBusy] = useState(false);
  const [batchDragActive, setBatchDragActive] = useState(false);
  const [batchUploadFileName, setBatchUploadFileName] = useState("");
  const [deleteTargetBatch, setDeleteTargetBatch] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Data
  const [batches, setBatches] = useState([]);
  const [selectedBatch, setSelectedBatch] = useState("");
  const [students, setStudents] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [selectedCompany, setSelectedCompany] = useState("");
  const [activeCompanyView, setActiveCompanyView] = useState(null);
  const [companyModalOpen, setCompanyModalOpen] = useState(false);
  const [companyMembers, setCompanyMembers] = useState([]);
  const [historyData, setHistoryData] = useState(null);

  // Forms
  const [newBatchYear, setNewBatchYear] = useState("");
  const [newBatchSections, setNewBatchSections] = useState("A,B,C,D");
  const [studentForm, setStudentForm] = useState({ rollNo: "", registerNo: "", name: "", className: "A", leetcodeLink: "" });
  const [studentSearch, setStudentSearch] = useState("");
  const [studentSectionFilter, setStudentSectionFilter] = useState("ALL");
  const [studentSort, setStudentSort] = useState("rollNo_asc");
  const [studentModalOpen, setStudentModalOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState(null);
  const [studentFormError, setStudentFormError] = useState("");
  const [companyForm, setCompanyForm] = useState({ name: "", slug: "", company: "", description: "" });
  const [extMemberForm, setExtMemberForm] = useState({ name: "", leetcodeLink: "" });
  const [importPreview, setImportPreview] = useState(null);
  const [importKind, setImportKind] = useState(null); // "academic" | "placement"
  const [recipientDrafts, setRecipientDrafts] = useState({});

  const headers = adminToken ? { "x-admin-token": adminToken } : {};

  const notify = (msg, type = "info") => {
    if (onNotify) onNotify(msg, type);
  };

  const loadBatches = useCallback(async () => {
    if (!adminToken) return;
    const res = await api.get("/api/admin/manage/batches", { headers: { "x-admin-token": adminToken } });
    const list = res.data?.batches || [];
    setBatches(list);
    if (!selectedBatch && list.length > 0) setSelectedBatch(String(list[0].batchYear));
  }, [adminToken, selectedBatch]);

  const loadStudents = useCallback(async () => {
    if (!adminToken || !selectedBatch) return;
    const res = await api.get(`/api/admin/manage/students?batchYear=${selectedBatch}`, {
      headers: { "x-admin-token": adminToken },
    });
    setStudents(res.data?.students || []);
  }, [adminToken, selectedBatch]);

  const loadCompanies = useCallback(async () => {
    if (!adminToken) return;
    const res = await api.get("/api/admin/manage/companies", {
      headers: { "x-admin-token": adminToken },
    });
    const list = res.data?.companies || [];
    setCompanies(list);
    const drafts = {};
    list.forEach((c) => {
      drafts[c.slug] = (c.emailAutomation?.recipients || []).join(", ");
    });
    setRecipientDrafts(drafts);
    if (!selectedCompany && list.length > 0) setSelectedCompany(list[0].slug);
  }, [adminToken, selectedCompany]);

  const loadCompanyMembers = useCallback(async () => {
    if (!adminToken || !selectedCompany) return;
    const res = await api.get(`/api/admin/manage/companies/${selectedCompany}/members`, {
      headers: { "x-admin-token": adminToken },
    });
    setCompanyMembers(res.data?.members || []);
  }, [adminToken, selectedCompany]);

  const loadHistory = useCallback(async () => {
    if (!adminToken) return;
    const res = await api.get("/api/admin/manage/automation-history", {
      headers: { "x-admin-token": adminToken },
    });
    setHistoryData(res.data);
  }, [adminToken]);

  useEffect(() => {
    if (!isOpen || !adminToken) return;
    if (tab === "batches") loadBatches();
    else if (tab === "students") { loadBatches(); loadStudents(); }
    else if (tab === "companies") { loadCompanies(); loadCompanyMembers(); }
    else if (tab === "email") loadCompanies();
    else if (tab === "history") loadHistory();
  }, [isOpen, adminToken, tab, loadBatches, loadStudents, loadCompanies, loadCompanyMembers, loadHistory]);

  // Display-only 1-second tick for Pending Deletion countdown (deadline enforced on backend)
  const hasPendingDeletion = batches.some((b) => b.deletionStatus === "pending_deletion");
  useEffect(() => {
    if (!isOpen || tab !== "batches" || !hasPendingDeletion) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isOpen, tab, hasPendingDeletion]);

  const downloadTemplate = async (kind) => {
    try {
      const path = kind === "academic" ? "academic-students" : "placement-students";
      const res = await api.get(`/api/admin/manage/templates/${path}`, {
        headers,
        responseType: "blob",
      });
      const blob = new Blob([res.data], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${path}_template.xlsx`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      notify(err.response?.data?.message || "Failed to download template.", "error");
    }
  };

  const handleFilePreview = async (file, kind) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      notify("Please upload an .xlsx Excel file.", "error");
      return;
    }
    setBusy(true);
    try {
      const fileBase64 = await fileToBase64(file);
      const isBatchTab = kind === "batch";
      const targetYear = isBatchTab ? Number(newBatchYear) || null : Number(selectedBatch) || null;
      const endpoint =
        kind === "academic" || isBatchTab
          ? "/api/admin/manage/students/import/preview"
          : `/api/admin/manage/companies/${selectedCompany}/members/import/preview`;
      const res = await api.post(
        endpoint,
        kind === "academic" || isBatchTab
          ? { fileBase64, batchYear: targetYear }
          : { fileBase64 },
        { headers }
      );
      setImportKind(kind);
      setImportPreview(res.data);
      if (isBatchTab) {
        setBatchUploadFileName(file.name);
        if (!newBatchYear && res.data?.validRows?.[0]?.batchYear) {
          setNewBatchYear(String(res.data.validRows[0].batchYear));
        }
        if (Array.isArray(res.data?.sectionsDetected) && res.data.sectionsDetected.length > 0) {
          setNewBatchSections(res.data.sectionsDetected.join(","));
        }
      }
    } catch (err) {
      notify(err.response?.data?.message || "Failed to parse Excel file.", "error");
    } finally {
      setBusy(false);
    }
  };

  const commitBatchImport = async () => {
    if (!importPreview?.validRows?.length) return;
    const yr = Number(newBatchYear || importPreview.validRows[0]?.batchYear);
    if (!Number.isInteger(yr) || yr < 2015 || yr > 2050) {
      notify("Please enter a valid Batch Year before importing.", "error");
      return;
    }
    setBusy(true);
    try {
      const sections = newBatchSections
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const res = await api.post(
        "/api/admin/manage/batches/import-commit",
        { batchYear: yr, sections, rows: importPreview.validRows },
        { headers }
      );
      notify(
        `Batch ${res.data?.batch?.label || yr} ready: ${res.data.inserted} imported, ${res.data.skipped} skipped.`,
        "success"
      );
      setImportPreview(null);
      setImportKind(null);
      setBatchUploadFileName("");
      setNewBatchYear("");
      await loadBatches();
      if (onBatchesChanged) onBatchesChanged();
    } catch (err) {
      notify(err.response?.data?.message || "Batch import failed.", "error");
    } finally {
      setBusy(false);
    }
  };

  const commitImport = async () => {
    if (!importPreview?.validRows?.length) return;
    setBusy(true);
    try {
      const endpoint =
        importKind === "academic"
          ? "/api/admin/manage/students/import/commit"
          : `/api/admin/manage/companies/${selectedCompany}/members/import/commit`;
      const res = await api.post(endpoint, { rows: importPreview.validRows }, { headers });
      notify(`Imported: ${res.data.inserted ?? res.data.insertedCount ?? 0} added, ${res.data.skipped ?? res.data.skippedCount ?? 0} skipped.`, "success");
      setImportPreview(null);
      if (importKind === "academic") loadStudents();
      else loadCompanyMembers();
    } catch (err) {
      notify(err.response?.data?.message || "Import failed.", "error");
    } finally {
      setBusy(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-2 sm:p-4">
      <Motion.div
        initial={{ opacity: 0, y: 16, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.2 }}
        className="w-full max-w-[96vw] bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[94vh]"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/70 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="bg-gray-900 text-white p-2 rounded-xl">
              <Lock size={18} />
            </div>
            <div>
              <h2 className="text-xl font-extrabold text-gray-900">Admin Panel</h2>
              <p className="text-xs text-gray-500">Manage batches, students, companies, email automation & schedules</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Close admin panel" className="p-2 rounded-full text-gray-400 hover:bg-gray-200 hover:text-gray-900">
            <X size={20} />
          </button>
        </div>

        {!adminToken ? (
          <div className="p-10 max-w-md mx-auto w-full text-center">
            <h3 className="text-lg font-extrabold text-gray-900 mb-1">Administrator Verification Required</h3>
            <p className="text-xs text-gray-500">Please close and reopen Admin to verify with your staff credentials.</p>
          </div>
        ) : (
          <>
            {/* Module Tabs — Sliding Segmented Bar */}
            <div className="px-6 py-3 border-b border-gray-100 bg-white">
              {(() => {
                const adminTabs = [
                  { id: "batches", label: "Batches", icon: Layers },
                  { id: "students", label: "Students", icon: Users },
                  { id: "companies", label: "Companies", icon: Building2 },
                  { id: "email", label: "Email Automation", icon: Mail },
                  { id: "history", label: "Automation History", icon: History },
                ];
                const activeIdx = Math.max(0, adminTabs.findIndex((t) => t.id === tab));
                return (
                  <div
                    role="tablist"
                    aria-label="Admin Modules"
                    className="relative grid grid-cols-5 w-full bg-gray-100/90 border border-gray-200/70 p-1 rounded-xl shadow-inner"
                  >
                    <Motion.div
                      initial={false}
                      animate={{ x: `${activeIdx * 100}%` }}
                      transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
                      className="hidden lg:block absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/5)] bg-white rounded-lg shadow-sm border border-gray-200/60 pointer-events-none"
                    />
                    {adminTabs.map((t) => {
                      const Icon = t.icon;
                      const active = tab === t.id;
                      return (
                        <button
                          key={t.id}
                          role="tab"
                          aria-selected={active}
                          onClick={() => { setTab(t.id); setImportPreview(null); }}
                          className={`relative z-10 inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg text-sm transition-colors duration-200 cursor-pointer ${
                            active
                              ? "text-gray-900 font-bold bg-white shadow-sm border border-gray-200/60 lg:bg-transparent lg:shadow-none lg:border-transparent"
                              : "text-gray-500 font-semibold hover:text-gray-800"
                          }`}
                        >
                          <Icon size={16} className={`shrink-0 transition-colors duration-200 ${active ? "text-gray-900" : "text-gray-400"}`} />
                          <span className="truncate hidden sm:inline">{t.label}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
            </div>

            {/* Body */}
            <div className="p-6 overflow-y-auto space-y-5 flex-1">
              {/* 1. BATCHES */}
              {tab === "batches" && (
                <div className="space-y-4">
                  {/* Create New Batch & Excel Import Card */}
                  <div className="bg-gray-50 p-4 rounded-2xl border border-gray-200 space-y-4">
                    <div className="flex flex-wrap items-end gap-3">
                      <div>
                        <label className="text-[11px] font-bold text-gray-600 block mb-1">Batch Year</label>
                        <input
                          type="number"
                          placeholder="e.g. 2026"
                          value={newBatchYear}
                          onChange={(e) => setNewBatchYear(e.target.value)}
                          className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs w-32 font-semibold"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-bold text-gray-600 block mb-1">Sections</label>
                        <input
                          type="text"
                          value={newBatchSections}
                          onChange={(e) => setNewBatchSections(e.target.value)}
                          className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs w-36 font-semibold"
                        />
                      </div>
                      <button
                        onClick={async () => {
                          try {
                            await api.post("/api/admin/manage/batches", {
                              batchYear: Number(newBatchYear),
                              sections: newBatchSections.split(",").map((s) => s.trim()).filter(Boolean),
                            }, { headers });
                            setNewBatchYear("");
                            notify("Batch created.", "success");
                            loadBatches();
                            if (onBatchesChanged) onBatchesChanged();
                          } catch (err) {
                            notify(err.response?.data?.message || "Failed to create batch.", "error");
                          }
                        }}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gray-900 hover:bg-black text-white text-sm font-semibold shadow-sm hover:shadow-md transition-all cursor-pointer"
                      >
                        <Plus size={14} /> Add Batch
                      </button>
                      <button
                        onClick={() => downloadTemplate("academic")}
                        className="ml-auto inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-green-600 hover:bg-green-700 text-white text-xs font-bold"
                      >
                        <Download size={14} /> Download Sample Template
                      </button>
                    </div>

                    {/* Drag-and-drop Excel Upload Zone */}
                    <div
                      onDragOver={(e) => { e.preventDefault(); setBatchDragActive(true); }}
                      onDragLeave={() => setBatchDragActive(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setBatchDragActive(false);
                        const file = e.dataTransfer.files?.[0];
                        handleFilePreview(file, "batch");
                      }}
                      className={`rounded-2xl border-2 border-dashed p-5 text-center transition ${
                        batchDragActive
                          ? "border-blue-500 bg-blue-50"
                          : "border-gray-300 bg-white hover:border-blue-400"
                      }`}
                    >
                      <Upload size={22} className="mx-auto text-blue-600 mb-1.5" />
                      <p className="text-xs font-bold text-gray-800">
                        {batchUploadFileName
                          ? `Loaded: ${batchUploadFileName}`
                          : "Drag and drop an Excel (.xlsx) file here to create or import into a batch"}
                      </p>
                      <p className="text-[11px] text-gray-500 mt-0.5 mb-2.5">
                        Required headings: rollNo, registerNo, name, className, batchYear, leetcodeLink
                      </p>
                      <label className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer">
                        <Upload size={14} /> Browse Excel File
                        <input
                          type="file"
                          accept=".xlsx"
                          className="hidden"
                          onChange={(e) => {
                            handleFilePreview(e.target.files?.[0], "batch");
                            e.target.value = "";
                          }}
                        />
                      </label>
                    </div>

                    {/* Validation & Preview Panel */}
                    {importPreview && importKind === "batch" && (
                      <div className="rounded-2xl border border-blue-200 bg-white p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                            <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800">
                              Valid: {importPreview.validRows.length}
                            </span>
                            <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800">
                              Duplicates: {importPreview.duplicateRows.length}
                            </span>
                            <span className="px-2.5 py-1 rounded-full bg-red-100 text-red-700">
                              Invalid: {importPreview.invalidRows.length}
                            </span>
                            {importPreview.sectionsDetected?.length > 0 && (
                              <span className="px-2.5 py-1 rounded-full bg-blue-100 text-blue-800">
                                Sections: {importPreview.sectionsDetected.join(", ")}
                              </span>
                            )}
                          </div>
                          <div className="flex gap-2">
                            <button
                              onClick={() => { setImportPreview(null); setBatchUploadFileName(""); }}
                              className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs font-bold text-gray-600"
                            >
                              Cancel
                            </button>
                            <button
                              disabled={!importPreview.canCommit || busy}
                              onClick={commitBatchImport}
                              className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-40"
                            >
                              {busy ? "Importing..." : `Create Batch & Import (${importPreview.validRows.length})`}
                            </button>
                          </div>
                        </div>

                        {importPreview.validRows.length > 0 && (
                          <div className="overflow-x-auto border border-gray-200 rounded-xl max-h-48">
                            <table className="min-w-full divide-y divide-gray-100 text-xs">
                              <thead className="bg-gray-50 font-bold text-gray-500 uppercase sticky top-0">
                                <tr>
                                  <th className="px-3 py-2 text-left">Roll No</th>
                                  <th className="px-3 py-2 text-left">Register No</th>
                                  <th className="px-3 py-2 text-left">Student Name</th>
                                  <th className="px-3 py-2 text-center">Section</th>
                                  <th className="px-3 py-2 text-left">LeetCode</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-gray-100">
                                {importPreview.validRows.slice(0, 50).map((r) => (
                                  <tr key={`${r.rowNumber}-${r.rollNo}`}>
                                    <td className="px-3 py-1.5 font-semibold">{r.rollNo}</td>
                                    <td className="px-3 py-1.5 text-gray-600">{r.registerNo}</td>
                                    <td className="px-3 py-1.5 font-bold text-gray-900">{r.name}</td>
                                    <td className="px-3 py-1.5 text-center font-bold">{r.className}</td>
                                    <td className="px-3 py-1.5 text-gray-500">{r.leetcodeUsername || "-"}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        {importPreview.duplicateRows.length > 0 && (
                          <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-1 max-h-32 overflow-y-auto">
                            <p className="font-bold">Skipped Duplicates:</p>
                            {importPreview.duplicateRows.map((d, i) => (
                              <p key={i}>Row {d.rowNumber}: {d.name || d.rollNo} ({d.reason.replace(/_/g, " ")})</p>
                            ))}
                          </div>
                        )}

                        {importPreview.invalidRows.length > 0 && (
                          <div className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-800 space-y-1 max-h-32 overflow-y-auto">
                            <p className="font-bold">Invalid Rows:</p>
                            {importPreview.invalidRows.map((inv, i) => (
                              <p key={i}>Row {inv.rowNumber}: {inv.name || inv.rollNo || "(empty)"} — {inv.errors.join(", ")}</p>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="overflow-x-auto border border-gray-200 rounded-2xl">
                    <table className="min-w-full divide-y divide-gray-200 text-sm">
                      <thead className="bg-gray-50 text-xs font-bold text-gray-500 uppercase">
                        <tr>
                          <th className="px-4 py-2.5 text-left">Batch</th>
                          <th className="px-4 py-2.5 text-center">Sections</th>
                          <th className="px-4 py-2.5 text-center">Students</th>
                          <th className="px-4 py-2.5 text-center">Status</th>
                          <th className="px-4 py-2.5 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {batches.map((b) => {
                          const isPending = b.deletionStatus === "pending_deletion";
                          const remainingMs =
                            isPending && b.deletionDeadline
                              ? Math.max(0, new Date(b.deletionDeadline).getTime() - nowMs)
                              : 0;
                          const mm = String(Math.floor(remainingMs / 60000)).padStart(2, "0");
                          const ss = String(Math.floor((remainingMs % 60000) / 1000)).padStart(2, "0");

                          return (
                            <tr key={b.batchYear}>
                              <td className="px-4 py-3 font-bold text-gray-900">{b.label}</td>
                              <td className="px-4 py-3 text-center text-gray-600">{(b.sections || []).join(", ")}</td>
                              <td className="px-4 py-3 text-center font-semibold">{b.studentCount}</td>
                              <td className="px-4 py-3 text-center">
                                {isPending ? (
                                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-red-100 text-red-700">
                                    Pending Deletion ({mm}:{ss})
                                  </span>
                                ) : b.archived ? (
                                  <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-gray-100 text-gray-600">
                                    Archived
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700">
                                    Active
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                {isPending ? (
                                  <button
                                    onClick={async () => {
                                      try {
                                        await api.post(`/api/admin/manage/batches/${b.batchYear}/restore`, {}, { headers });
                                        notify(`Batch ${b.label} restored.`, "success");
                                        await loadBatches();
                                        if (onBatchesChanged) onBatchesChanged();
                                      } catch (err) {
                                        notify(err.response?.data?.message || "Restore failed.", "error");
                                        await loadBatches();
                                        if (onBatchesChanged) onBatchesChanged();
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                                  >
                                    <RefreshCw size={12} /> Restore
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => setDeleteTargetBatch(b)}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-100 hover:bg-red-200 text-red-700 text-xs font-bold"
                                  >
                                    <Trash2 size={12} /> Delete Batch
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Delete Batch Confirmation Popup */}
                  {deleteTargetBatch && (
                    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
                      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl p-6 space-y-4">
                        <h3 className="text-lg font-extrabold text-gray-900">
                          Delete Batch {deleteTargetBatch.label}?
                        </h3>
                        <div className="rounded-2xl bg-red-50 border border-red-200 p-4 text-xs text-red-900 space-y-1.5">
                          <p>
                            <strong>Batch Year:</strong> {deleteTargetBatch.label}
                          </p>
                          <p>
                            <strong>Affected Students:</strong> {deleteTargetBatch.studentCount}
                          </p>
                          <p className="pt-1">
                            This batch will be hidden immediately and permanently deleted after <strong>5 minutes</strong> unless you click <strong>Restore</strong> before the countdown ends.
                          </p>
                          <p className="text-red-700">
                            Historical monthly reports and independent Placement memberships will be preserved.
                          </p>
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            onClick={() => setDeleteTargetBatch(null)}
                            className="px-4 py-2 rounded-xl border border-gray-200 text-sm font-bold text-gray-700 hover:bg-gray-50"
                          >
                            Cancel
                          </button>
                          <button
                            onClick={async () => {
                              try {
                                await api.post(
                                  `/api/admin/manage/batches/${deleteTargetBatch.batchYear}/delete`,
                                  { confirm: true },
                                  { headers }
                                );
                                notify(
                                  `Batch ${deleteTargetBatch.label} scheduled for deletion in 5 minutes.`,
                                  "success"
                                );
                                setDeleteTargetBatch(null);
                                await loadBatches();
                                if (onBatchesChanged) onBatchesChanged();
                              } catch (err) {
                                notify(err.response?.data?.message || "Failed to delete batch.", "error");
                              }
                            }}
                            className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold"
                          >
                            Confirm Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 2. STUDENTS */}
              {tab === "students" && (() => {
                const q = studentSearch.trim().toLowerCase();
                const filteredStudents = students
                  .filter((s) => {
                    if (studentSectionFilter !== "ALL" && String(s.className).toUpperCase() !== studentSectionFilter) {
                      return false;
                    }
                    if (!q) return true;
                    const username = String(s.leetcodeLink || "")
                      .split("?")[0]
                      .replace(/\/+$/, "")
                      .split("/")
                      .pop()
                      ?.toLowerCase() || "";
                    return (
                      String(s.name || "").toLowerCase().includes(q) ||
                      String(s.rollNo || "").toLowerCase().includes(q) ||
                      String(s.registerNo || "").toLowerCase().includes(q) ||
                      username.includes(q)
                    );
                  })
                  .sort((a, b) => {
                    const opts = { numeric: true, sensitivity: "base" };
                    if (studentSort === "rollNo_desc") return String(b.rollNo || "").localeCompare(String(a.rollNo || ""), undefined, opts);
                    if (studentSort === "name_asc") return String(a.name || "").localeCompare(String(b.name || ""), undefined, opts);
                    if (studentSort === "name_desc") return String(b.name || "").localeCompare(String(a.name || ""), undefined, opts);
                    if (studentSort === "registerNo_asc") return String(a.registerNo || "").localeCompare(String(b.registerNo || ""), undefined, opts);
                    if (studentSort === "registerNo_desc") return String(b.registerNo || "").localeCompare(String(a.registerNo || ""), undefined, opts);
                    return String(a.rollNo || "").localeCompare(String(b.rollNo || ""), undefined, opts);
                  });

                return (
                  <div className="space-y-4">
                    {/* Top Actions Bar */}
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        onClick={() => {
                          setEditingStudent(null);
                          setStudentForm({ rollNo: "", registerNo: "", name: "", className: "A", leetcodeLink: "" });
                          setStudentFormError("");
                          setStudentModalOpen(true);
                        }}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gray-900 hover:bg-black text-white text-sm font-semibold shadow-sm hover:shadow-md transition-all cursor-pointer"
                      >
                        <Plus size={16} /> Add Student
                      </button>
                      <button
                        onClick={() => downloadTemplate("academic")}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-sm hover:shadow-md transition-all cursor-pointer"
                      >
                        <Download size={16} /> Sample Template
                      </button>
                      <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold shadow-sm hover:shadow-md transition-all cursor-pointer">
                        <Upload size={16} /> Import Excel
                        <input type="file" accept=".xlsx" className="hidden" onChange={(e) => { handleFilePreview(e.target.files?.[0], "academic"); e.target.value = ""; }} />
                      </label>
                      <span className="ml-auto text-sm font-medium text-gray-500">
                        Showing <span className="font-bold text-gray-800">{filteredStudents.length}</span> of {students.length} students
                      </span>
                    </div>

                    {/* Search, Filters & Sort Controls */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 bg-gray-50 p-3 rounded-2xl border border-gray-200">
                      <div className="relative lg:col-span-2">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                        <input
                          type="text"
                          value={studentSearch}
                          onChange={(e) => setStudentSearch(e.target.value)}
                          placeholder="Search name, roll no, register no, username..."
                          className="w-full rounded-xl border border-gray-200 bg-white pl-9 pr-3 py-2.5 text-sm font-medium focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <CustomSelect
                        value={selectedBatch}
                        onChange={(val) => setSelectedBatch(val)}
                        placeholder="Select Batch"
                        ariaLabel="Filter by batch year"
                        accent="blue"
                        options={batches.map((b) => ({ value: b.batchYear, label: b.label }))}
                      />
                      <CustomSelect
                        value={studentSectionFilter}
                        onChange={(val) => setStudentSectionFilter(val)}
                        placeholder="All Sections"
                        ariaLabel="Filter by section"
                        accent="purple"
                        options={[
                          { value: "ALL", label: "All Sections" },
                          ...["A", "B", "C", "D"].map((s) => ({ value: s, label: `Section ${s}` })),
                        ]}
                      />
                      <div className="flex gap-2">
                        <CustomSelect
                          value={studentSort}
                          onChange={(val) => setStudentSort(val)}
                          placeholder="Sort Students"
                          ariaLabel="Sort students"
                          accent="blue"
                          className="flex-1 min-w-0"
                          options={[
                            { value: "rollNo_asc", label: "Roll No (Asc)" },
                            { value: "rollNo_desc", label: "Roll No (Desc)" },
                            { value: "name_asc", label: "Name (A–Z)" },
                            { value: "name_desc", label: "Name (Z–A)" },
                            { value: "registerNo_asc", label: "Register No (Asc)" },
                            { value: "registerNo_desc", label: "Register No (Desc)" },
                          ]}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setStudentSearch("");
                            setStudentSectionFilter("ALL");
                            setStudentSort("rollNo_asc");
                          }}
                          className="px-3.5 py-2.5 rounded-xl border border-gray-200 bg-white hover:bg-gray-100 text-sm font-semibold text-gray-700 whitespace-nowrap cursor-pointer"
                        >
                          Clear
                        </button>
                      </div>
                    </div>

                    {importPreview && importKind === "academic" && (
                      <div className="rounded-2xl border border-blue-200 bg-blue-50/60 p-4 text-xs space-y-2">
                        <p className="font-bold text-blue-900">
                          Preview: {importPreview.validRows.length} valid · {importPreview.duplicateRows.length} duplicate · {importPreview.invalidRows.length} invalid
                        </p>
                        <button disabled={!importPreview.canCommit || busy} onClick={commitImport} className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-bold disabled:opacity-40">
                          Confirm Import ({importPreview.validRows.length})
                        </button>
                      </div>
                    )}

                    <div className="overflow-x-auto border border-gray-200 rounded-2xl max-h-[58vh]">
                      <table className="min-w-full divide-y divide-gray-200 text-sm">
                        <thead className="bg-gray-50 font-bold text-gray-600 text-xs uppercase tracking-wider sticky top-0 z-10">
                          <tr>
                            <th className="px-4 py-3.5 text-left">Roll No</th>
                            <th className="px-4 py-3.5 text-left">Register No</th>
                            <th className="px-4 py-3.5 text-left">Name</th>
                            <th className="px-4 py-3.5 text-center">Sec</th>
                            <th className="px-4 py-3.5 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 bg-white">
                          {filteredStudents.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="px-4 py-10 text-center text-gray-400 font-semibold">
                                No students match the current search or filters.
                              </td>
                            </tr>
                          ) : (
                            filteredStudents.map((s) => (
                              <tr key={s._id} className="hover:bg-blue-50/30 transition-colors">
                                <td className="px-4 py-3.5 font-semibold whitespace-nowrap">{s.rollNo}</td>
                                <td className="px-4 py-3.5 text-gray-600 whitespace-nowrap">{s.registerNo}</td>
                                <td className="px-4 py-3.5 font-bold text-gray-900">{s.name}</td>
                                <td className="px-4 py-3.5 text-center font-semibold">{s.className}</td>
                                <td className="px-4 py-3.5 text-right whitespace-nowrap">
                                  <button
                                    onClick={() => {
                                      setEditingStudent(s);
                                      setStudentForm({
                                        rollNo: s.rollNo || "",
                                        registerNo: s.registerNo || "",
                                        name: s.name || "",
                                        className: s.className || "A",
                                        leetcodeLink: s.leetcodeLink || "",
                                      });
                                      setStudentFormError("");
                                      setStudentModalOpen(true);
                                    }}
                                    aria-label={`Edit ${s.name}`}
                                    className="text-blue-600 hover:text-blue-800 p-1 mr-1"
                                  >
                                    <Pencil size={14} />
                                  </button>
                                  <button
                                    onClick={async () => {
                                      if (!window.confirm(`Remove ${s.name} (${s.rollNo})? Historical reports will be preserved.`)) return;
                                      await api.delete(`/api/admin/manage/students/${selectedBatch}/${s._id}?confirm=true`, { headers });
                                      notify("Student removed.", "success");
                                      loadStudents();
                                    }}
                                    aria-label={`Remove ${s.name}`}
                                    className="text-red-600 hover:text-red-800 p-1"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* Add / Edit Student Popup Modal */}
                    {studentModalOpen && (
                      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
                        <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl p-6 space-y-4">
                          <div className="flex items-center justify-between">
                            <h3 className="text-lg font-extrabold text-gray-900">
                              {editingStudent ? "Edit Student" : "Add Student"}
                            </h3>
                            <button
                              onClick={() => setStudentModalOpen(false)}
                              className="p-1.5 rounded-full text-gray-400 hover:bg-gray-100"
                              aria-label="Close student modal"
                            >
                              <X size={18} />
                            </button>
                          </div>

                          <form
                            onSubmit={async (e) => {
                              e.preventDefault();
                              setStudentFormError("");
                              if (!studentForm.rollNo.trim() || !studentForm.registerNo.trim() || !studentForm.name.trim()) {
                                setStudentFormError("Roll No, Register No, and Name are required.");
                                return;
                              }
                              setBusy(true);
                              try {
                                if (editingStudent) {
                                  await api.patch(
                                    `/api/admin/manage/students/${selectedBatch}/${editingStudent._id}`,
                                    {
                                      name: studentForm.name.trim(),
                                      registerNo: studentForm.registerNo.trim(),
                                      className: studentForm.className,
                                      leetcodeLink: studentForm.leetcodeLink.trim() || null,
                                    },
                                    { headers }
                                  );
                                  notify("Student updated.", "success");
                                } else {
                                  await api.post(
                                    "/api/admin/manage/students",
                                    { ...studentForm, batchYear: Number(selectedBatch) },
                                    { headers }
                                  );
                                  notify("Student added.", "success");
                                }
                                setStudentModalOpen(false);
                                setEditingStudent(null);
                                await loadStudents();
                              } catch (err) {
                                setStudentFormError(err.response?.data?.message || "Failed to save student.");
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="space-y-3"
                          >
                            <div>
                              <label className="text-xs font-bold text-gray-600 block mb-1">Roll No *</label>
                              <input
                                value={studentForm.rollNo}
                                onChange={(e) => setStudentForm({ ...studentForm, rollNo: e.target.value })}
                                disabled={Boolean(editingStudent)}
                                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm disabled:opacity-60"
                                required
                              />
                            </div>
                            <div>
                              <label className="text-xs font-bold text-gray-600 block mb-1">Register No *</label>
                              <input
                                value={studentForm.registerNo}
                                onChange={(e) => setStudentForm({ ...studentForm, registerNo: e.target.value })}
                                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm"
                                required
                              />
                            </div>
                            <div>
                              <label className="text-xs font-bold text-gray-600 block mb-1">Student Name *</label>
                              <input
                                value={studentForm.name}
                                onChange={(e) => setStudentForm({ ...studentForm, name: e.target.value })}
                                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm"
                                required
                              />
                            </div>
                            <div>
                              <label className="text-xs font-bold text-gray-600 block mb-1">Section *</label>
                              <CustomSelect
                                value={studentForm.className}
                                onChange={(val) => setStudentForm({ ...studentForm, className: val })}
                                placeholder="Select Section"
                                ariaLabel="Select Section"
                                accent="purple"
                                options={["A", "B", "C", "D"].map((s) => ({ value: s, label: s }))}
                              />
                            </div>
                            <div>
                              <label className="text-xs font-bold text-gray-600 block mb-1">LeetCode Profile URL</label>
                              <input
                                value={studentForm.leetcodeLink}
                                onChange={(e) => setStudentForm({ ...studentForm, leetcodeLink: e.target.value })}
                                placeholder="https://leetcode.com/u/username/"
                                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm"
                              />
                            </div>
                            {studentFormError && (
                              <p className="text-xs font-bold text-red-600">{studentFormError}</p>
                            )}
                            <div className="flex justify-end gap-2 pt-2">
                              <button
                                type="button"
                                onClick={() => setStudentModalOpen(false)}
                                className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm font-bold text-gray-700 hover:bg-gray-50"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                disabled={busy}
                                className="px-5 py-2.5 rounded-xl bg-gray-900 hover:bg-black text-white text-sm font-bold disabled:opacity-50"
                              >
                                {editingStudent ? "Save Changes" : "Add Student"}
                              </button>
                            </div>
                          </form>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 3. PLACEMENT COMPANIES */}
              {tab === "companies" && (() => {
                const activeCompanyObj = companies.find((c) => c.slug === activeCompanyView);
                return (
                  <div className="space-y-5">
                    {!activeCompanyObj ? (
                      <>
                        {/* Companies List Header */}
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <h3 className="text-lg font-extrabold text-gray-900">Placement Companies</h3>
                            <p className="text-sm text-gray-500">Click any company card to view and manage its students.</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setCompanyForm({ name: "", slug: "", company: "", description: "" });
                              setCompanyModalOpen(true);
                            }}
                            className="inline-flex items-center gap-2 rounded-xl bg-gray-900 hover:bg-black text-white text-sm font-semibold py-2.5 px-5 shadow-sm hover:shadow-md transition-all cursor-pointer"
                          >
                            <Plus size={16} /> Create Company
                          </button>
                        </div>

                        {/* Clickable Company Cards Grid */}
                        {companies.length === 0 ? (
                          <div className="rounded-2xl border border-dashed border-gray-300 bg-gray-50/70 p-12 text-center space-y-3">
                            <Building2 size={32} className="mx-auto text-gray-300" />
                            <p className="text-sm font-semibold text-gray-500">No placement companies yet.</p>
                            <button
                              type="button"
                              onClick={() => setCompanyModalOpen(true)}
                              className="inline-flex items-center gap-2 rounded-xl bg-gray-900 hover:bg-black text-white text-sm font-semibold py-2.5 px-5 cursor-pointer"
                            >
                              <Plus size={16} /> Create Your First Company
                            </button>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                            {companies.map((c) => (
                              <div
                                key={c.slug}
                                role="button"
                                tabIndex={0}
                                onClick={() => {
                                  setSelectedCompany(c.slug);
                                  setActiveCompanyView(c.slug);
                                  setImportPreview(null);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    setSelectedCompany(c.slug);
                                    setActiveCompanyView(c.slug);
                                    setImportPreview(null);
                                  }
                                }}
                                className="group rounded-2xl border border-gray-200 bg-white hover:border-blue-300 hover:bg-blue-50/30 p-5 shadow-xs hover:shadow-md transition-all duration-200 cursor-pointer flex flex-col justify-between gap-4"
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div className="flex items-center gap-3 min-w-0">
                                    <div className="bg-blue-50 group-hover:bg-blue-100 text-blue-600 p-3 rounded-xl shrink-0 transition-colors">
                                      <Building2 size={22} />
                                    </div>
                                    <div className="min-w-0">
                                      <h4 className="text-lg font-extrabold text-gray-900 truncate">{c.company}</h4>
                                      <p className="text-xs font-medium text-gray-500 truncate">{c.name || c.slug}</p>
                                    </div>
                                  </div>
                                  <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-600 shrink-0 mt-1 transition-colors" />
                                </div>
                                <div className="flex items-center justify-between pt-3 border-t border-gray-100">
                                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-700">
                                    <Users size={15} className="text-gray-400" />
                                    {c.memberCount} {c.memberCount === 1 ? "student" : "students"}
                                  </span>
                                  <span className="text-xs font-semibold text-blue-600 group-hover:underline">
                                    View Students
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        {/* Selected Company Detail View */}
                        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-gray-100">
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => {
                                setActiveCompanyView(null);
                                setImportPreview(null);
                              }}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-sm font-semibold text-gray-700 transition-colors cursor-pointer"
                            >
                              <ArrowLeft size={16} /> Back
                            </button>
                            <div>
                              <h3 className="text-xl font-extrabold text-gray-900 flex items-center gap-2">
                                {activeCompanyObj.company}
                                <span className="text-xs font-bold bg-blue-50 text-blue-700 px-2.5 py-1 rounded-full">
                                  {companyMembers.length} {companyMembers.length === 1 ? "student" : "students"}
                                </span>
                              </h3>
                              <p className="text-xs text-gray-500">{activeCompanyObj.name || activeCompanyObj.slug}</p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2.5">
                            <button
                              onClick={() => downloadTemplate("placement")}
                              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-sm hover:shadow-md transition-all cursor-pointer"
                            >
                              <Download size={16} /> Sample Template
                            </button>
                            <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold shadow-sm hover:shadow-md transition-all cursor-pointer">
                              <Upload size={16} /> Import Excel
                              <input type="file" accept=".xlsx" className="hidden" onChange={(e) => { handleFilePreview(e.target.files?.[0], "placement"); e.target.value = ""; }} />
                            </label>
                          </div>
                        </div>

                        {/* Add External Student Row */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 bg-gray-50 p-4 rounded-2xl border border-gray-200">
                          <input
                            placeholder="External Student Name"
                            value={extMemberForm.name}
                            onChange={(e) => setExtMemberForm({ ...extMemberForm, name: e.target.value })}
                            className="rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm bg-white focus:outline-none focus:border-blue-500"
                          />
                          <input
                            placeholder="LeetCode Profile URL"
                            value={extMemberForm.leetcodeLink}
                            onChange={(e) => setExtMemberForm({ ...extMemberForm, leetcodeLink: e.target.value })}
                            className="rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm bg-white focus:outline-none focus:border-blue-500"
                          />
                          <button
                            onClick={async () => {
                              try {
                                await api.post(`/api/admin/manage/companies/${selectedCompany}/members/external`, extMemberForm, { headers });
                                setExtMemberForm({ name: "", leetcodeLink: "" });
                                notify("Student added to cohort.", "success");
                                loadCompanyMembers();
                                loadCompanies();
                              } catch (err) {
                                notify(err.response?.data?.message || "Failed to add student.", "error");
                              }
                            }}
                            className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold py-2.5 px-4 shadow-sm hover:shadow-md transition-all cursor-pointer"
                          >
                            <Plus size={16} /> Add External Student
                          </button>
                        </div>

                        {importPreview && importKind === "placement" && (
                          <div className="rounded-2xl border border-blue-200 bg-blue-50/60 p-4 text-sm space-y-2">
                            <p className="font-bold text-blue-900">
                              Preview: {importPreview.validRows.length} valid · {importPreview.duplicateRows.length} duplicate · {importPreview.invalidRows.length} invalid
                            </p>
                            <button disabled={!importPreview.canCommit || busy} onClick={commitImport} className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold disabled:opacity-40 cursor-pointer">
                              Confirm Import ({importPreview.validRows.length})
                            </button>
                          </div>
                        )}

                        {/* Company Students Table */}
                        <div className="overflow-x-auto border border-gray-200 rounded-2xl max-h-[52vh]">
                          <table className="min-w-full divide-y divide-gray-200 text-sm">
                            <thead className="bg-gray-50 font-bold text-gray-600 text-xs uppercase tracking-wider sticky top-0 z-10">
                              <tr>
                                <th className="px-4 py-3.5 text-left">S.No</th>
                                <th className="px-4 py-3.5 text-left">Student Name</th>
                                <th className="px-4 py-3.5 text-left">LeetCode Username</th>
                                <th className="px-4 py-3.5 text-right">Remove</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100 bg-white">
                              {companyMembers.length === 0 ? (
                                <tr>
                                  <td colSpan={4} className="px-4 py-10 text-center text-gray-400 font-semibold">
                                    No students in this company yet. Add one above or import via Excel.
                                  </td>
                                </tr>
                              ) : (
                                companyMembers.map((m, idx) => (
                                  <tr key={m._id} className="hover:bg-blue-50/30 transition-colors">
                                    <td className="px-4 py-3.5 text-gray-400 font-semibold">{idx + 1}</td>
                                    <td className="px-4 py-3.5 font-bold text-gray-900">{m.displayName}</td>
                                    <td className="px-4 py-3.5 text-gray-600">{m.leetcodeUsername}</td>
                                    <td className="px-4 py-3.5 text-right">
                                      <button
                                        onClick={async () => {
                                          if (!window.confirm(`Remove ${m.displayName} from ${selectedCompany}? Academic record is NOT deleted.`)) return;
                                          await api.delete(`/api/admin/manage/companies/${selectedCompany}/members/${m._id}?confirm=true`, { headers });
                                          notify("Removed from company.", "success");
                                          loadCompanyMembers();
                                          loadCompanies();
                                        }}
                                        aria-label={`Remove ${m.displayName}`}
                                        className="text-red-600 hover:text-red-800 p-1.5 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
                                      >
                                        <Trash2 size={16} />
                                      </button>
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}

                    {/* Separate Create Company Popup Modal */}
                    {companyModalOpen && (
                      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                        <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl overflow-hidden">
                          <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
                            <h3 className="text-lg font-extrabold text-gray-900">Create New Company</h3>
                            <button
                              type="button"
                              onClick={() => setCompanyModalOpen(false)}
                              className="p-1.5 rounded-full hover:bg-gray-200 text-gray-500 cursor-pointer"
                            >
                              <X size={18} />
                            </button>
                          </div>
                          <form
                            onSubmit={async (e) => {
                              e.preventDefault();
                              try {
                                await api.post("/api/admin/manage/companies", companyForm, { headers });
                                setCompanyForm({ name: "", slug: "", company: "", description: "" });
                                setCompanyModalOpen(false);
                                notify("Company created (email automation disabled by default).", "success");
                                loadCompanies();
                                if (onCatalogChanged) onCatalogChanged();
                              } catch (err) {
                                notify(err.response?.data?.message || "Failed to create company.", "error");
                              }
                            }}
                            className="p-6 space-y-4"
                          >
                            <div>
                              <label className="text-xs font-bold text-gray-600 block mb-1.5">Company Name *</label>
                              <input
                                placeholder="e.g. TCS"
                                value={companyForm.company}
                                onChange={(e) => setCompanyForm({ ...companyForm, company: e.target.value })}
                                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-2.5 text-sm focus:bg-white focus:border-blue-500 focus:outline-none"
                                required
                              />
                            </div>
                            <div>
                              <label className="text-xs font-bold text-gray-600 block mb-1.5">Display Name *</label>
                              <input
                                placeholder="e.g. TCS Digital Cohort"
                                value={companyForm.name}
                                onChange={(e) => setCompanyForm({ ...companyForm, name: e.target.value })}
                                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-2.5 text-sm focus:bg-white focus:border-blue-500 focus:outline-none"
                                required
                              />
                            </div>
                            <div>
                              <label className="text-xs font-bold text-gray-600 block mb-1.5">Slug *</label>
                              <input
                                placeholder="e.g. tcs-2027"
                                value={companyForm.slug}
                                onChange={(e) => setCompanyForm({ ...companyForm, slug: e.target.value })}
                                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-2.5 text-sm focus:bg-white focus:border-blue-500 focus:outline-none"
                                required
                              />
                            </div>
                            <div className="flex justify-end gap-2.5 pt-2">
                              <button
                                type="button"
                                onClick={() => setCompanyModalOpen(false)}
                                className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm font-semibold text-gray-700 hover:bg-gray-50 cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                className="px-5 py-2.5 rounded-xl bg-gray-900 hover:bg-black text-white text-sm font-semibold shadow-sm hover:shadow-md cursor-pointer"
                              >
                                Create Company
                              </button>
                            </div>
                          </form>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 4. EMAIL AUTOMATION */}
              {tab === "email" && (
                <div className="space-y-4">
                  <p className="text-xs text-gray-500">
                    Fixed schedule: <strong>4:00 PM IST</strong> snapshot capture · <strong>4:15 PM IST</strong> email delivery (uses stored snapshots only). Independent of Academic monthly emails.
                  </p>
                  <div className="space-y-3">
                    {companies.map((c) => {
                      const isEnabled =
                        typeof c.emailAutomation?.enabled === "boolean"
                          ? c.emailAutomation.enabled
                          : c.slug === "hcl-2026";
                      return (
                        <div key={c.slug} className="rounded-2xl border border-gray-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="space-y-1 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-extrabold text-gray-900">{c.company}</span>
                              <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${isEnabled ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-800"}`}>
                                {isEnabled ? "Active" : "Paused / Off"}
                              </span>
                            </div>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                value={recipientDrafts[c.slug] ?? ""}
                                onChange={(e) => setRecipientDrafts({ ...recipientDrafts, [c.slug]: e.target.value })}
                                placeholder={c.slug === "hcl-2026" ? "Default: bmk@vcet.ac.in" : "recipient@vcet.ac.in"}
                                className="rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs flex-1"
                              />
                              <button
                                onClick={async () => {
                                  await api.patch(`/api/admin/manage/companies/${c.slug}/email-automation`, {
                                    recipients: recipientDrafts[c.slug] || "",
                                  }, { headers });
                                  notify(`Recipients updated for ${c.company}.`, "success");
                                  loadCompanies();
                                }}
                                className="px-3 py-1.5 rounded-lg bg-gray-900 text-white text-xs font-bold"
                              >
                                Save
                              </button>
                            </div>
                          </div>
                          <div className="flex gap-2">
                            {isEnabled ? (
                              <button
                                onClick={async () => {
                                  await api.post(`/api/admin/manage/companies/${c.slug}/email-automation/pause`, {}, { headers });
                                  notify(`${c.company} email automation paused.`, "success");
                                  loadCompanies();
                                }}
                                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-amber-100 text-amber-800 text-xs font-bold"
                              >
                                <Pause size={14} /> Pause
                              </button>
                            ) : (
                              <button
                                onClick={async () => {
                                  await api.post(`/api/admin/manage/companies/${c.slug}/email-automation/resume`, {}, { headers });
                                  notify(`${c.company} email automation enabled.`, "success");
                                  loadCompanies();
                                }}
                                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold"
                              >
                                <Play size={14} /> Enable / Resume
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 5. AUTOMATION HISTORY */}
              {tab === "history" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-extrabold text-gray-900">Upcoming Schedules</h3>
                    <button onClick={loadHistory} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border text-xs font-bold">
                      <RefreshCw size={12} /> Refresh
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(historyData?.upcomingSchedules || []).map((s) => (
                      <div key={s.label} className="rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-2.5 text-xs">
                        <p className="font-bold text-gray-900">{s.label}</p>
                        <p className="text-gray-500">{s.timeIST}</p>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={async () => {
                        try {
                          await api.post("/api/admin/manage/automation-history/retry", { job: "placement-capture" }, { headers });
                          notify("Placement capture triggered.", "success");
                          loadHistory();
                        } catch (err) {
                          notify(err.response?.data?.message || "Retry failed.", "error");
                        }
                      }}
                      className="px-3 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-bold"
                    >
                      Retry Placement Capture
                    </button>
                    <button
                      onClick={async () => {
                        try {
                          await api.post("/api/admin/manage/automation-history/retry", { job: "placement-email" }, { headers });
                          notify("Placement email retry triggered (skips already accepted).", "success");
                          loadHistory();
                        } catch (err) {
                          notify(err.response?.data?.message || "Retry failed.", "error");
                        }
                      }}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold"
                    >
                      Retry Placement Email
                    </button>
                  </div>

                  <div className="overflow-x-auto border border-gray-200 rounded-2xl max-h-60">
                    <table className="min-w-full divide-y divide-gray-200 text-xs">
                      <thead className="bg-gray-50 font-bold text-gray-500 uppercase">
                        <tr>
                          <th className="px-3 py-2 text-left">Job</th>
                          <th className="px-3 py-2 text-left">Month / Period</th>
                          <th className="px-3 py-2 text-center">Status</th>
                          <th className="px-3 py-2 text-right">Time (IST)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 bg-white">
                        {(historyData?.recentRuns || []).length === 0 ? (
                          <tr><td colSpan={4} className="px-3 py-6 text-center text-gray-400">No automation runs recorded yet.</td></tr>
                        ) : (
                          historyData.recentRuns.map((r) => (
                            <tr key={r._id}>
                              <td className="px-3 py-2 font-bold">{r.jobType}</td>
                              <td className="px-3 py-2 text-gray-600">{r.targetMonth || "-"}</td>
                              <td className="px-3 py-2 text-center font-semibold">{r.status}</td>
                              <td className="px-3 py-2 text-right text-gray-500">{formatIST(r.startedAt)}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </Motion.div>
    </div>
  );
}
