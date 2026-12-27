import { useState, useEffect } from "react";
import { motion as Motion } from "framer-motion";
import { Download, Calendar, Users, ShieldCheck, Trophy, FileText, X, LayoutGrid, Building2, Eye, EyeOff } from "lucide-react";
import * as XLSX from "xlsx";
import api from "./api";
import MonthlyReportModal from "./components/MonthlyReportModal";
import StaffVerificationModal from "./components/StaffVerificationModal";
import SnapshotWeekModal from "./components/SnapshotWeekModal";
import PlacementReportModal from "./components/placement/PlacementReportModal";
import PlacementRankingsModal from "./components/placement/PlacementRankingsModal";
import PlacementDailyReportModal from "./components/placement/PlacementDailyReportModal";
import Loader from "./components/Loader";
import Toast from "./components/Toast";
import AboutUsModal from "./components/AboutUsModal";
import AdminPanel from "./components/admin/AdminPanel";
import CustomSelect from "./components/CustomSelect";
import './select.css';

export default function App() {
  const [studentStats, setStudentStats] = useState([]);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState({ message: "", type: "info", visible: false });
  const [popupOpen, setPopupOpen] = useState(false);
  const [roundsOpen, setRoundsOpen] = useState(false);
  const [monthlyReportOpen, setMonthlyReportOpen] = useState(false);
  const [selectedClassName, setSelectedClassName] = useState("");
  const [selectedBatchYear, setSelectedBatchYear] = useState("");
  const [reportBatchYear, setReportBatchYear] = useState("");
  const [reportClassName, setReportClassName] = useState("");
  const [rankings, setRankings] = useState([]);
  const [loadingRankings, setLoadingRankings] = useState(false);
  const [distinctBatchYears, setDistinctBatchYears] = useState([]);
  const [classOptions, setClassOptions] = useState([]);
  const [reportClassOptions, setReportClassOptions] = useState([]);

  // Verification State (server-side short-lived session token kept in memory only)
  const [verificationOpen, setVerificationOpen] = useState(false);
  const [snapshotModalOpen, setSnapshotModalOpen] = useState(false);
  const [verificationError, setVerificationError] = useState("");
  const [isVerified, setIsVerified] = useState(false);
  const [staffSessionToken, setStaffSessionToken] = useState("");
  const [pendingAction, setPendingAction] = useState(null); // "academic-report" | "placement-report" | "placement-rankings" | "placement-monthly"
  const [aboutUsOpen, setAboutUsOpen] = useState(false);
  const [adminPanelOpen, setAdminPanelOpen] = useState(false);
  const [adminSessionToken, setAdminSessionToken] = useState("");

  // Unified Tracking Mode ("academic" | "placement" | "admin")
  const [trackingMode, setTrackingMode] = useState("academic");
  const [adminStaffName, setAdminStaffName] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [adminLoginError, setAdminLoginError] = useState("");
  const [adminLoggingIn, setAdminLoggingIn] = useState(false);
  const [placementCompanies, setPlacementCompanies] = useState([]);
  const [selectedCompanySlug, setSelectedCompanySlug] = useState("");
  const [placementReportOpen, setPlacementReportOpen] = useState(false);
  const [placementRankingsOpen, setPlacementRankingsOpen] = useState(false);
  const [placementMonthlyOpen, setPlacementMonthlyOpen] = useState(false);

  // Load placement company options (public metadata only; no student data)
  useEffect(() => {
    let active = true;
    api.get("/api/groups/catalog")
      .then((res) => {
        if (active && Array.isArray(res.data?.groups)) {
          setPlacementCompanies(res.data.groups);
        }
      })
      .catch(() => {
        if (active) setPlacementCompanies([]);
      });
    return () => { active = false; };
  }, []);

  const selectedCompany = placementCompanies.find((c) => c.slug === selectedCompanySlug);
  const selectedCompanyLabel = selectedCompany?.company || selectedCompany?.name || "Placement";


  // Rankings fetch
  useEffect(() => {
    const loadRankings = async () => {
      // Only run if rounds modal is open AND a batch/year is selected
      if (!roundsOpen || !selectedBatchYear || selectedBatchYear === "") {
        setRankings([]);
        return;
      }

      try {
        setLoadingRankings(true);

        const classParam =
          selectedClassName === "" || selectedClassName === "all"
            ? undefined
            : selectedClassName;
        const batchParam =
          selectedBatchYear === "" || selectedBatchYear === "all"
            ? undefined
            : selectedBatchYear;

        // Build URL only if at least one param exists
        let url = "/rounds?";
        if (batchParam) url += `batchYear=${batchParam}&`;
        if (classParam) url += `className=${classParam}`;

        const res = await api.get(url);
        const students = res.data || [];

        const rows = students
          .map((student) => {
            let easy = 0, medium = 0, hard = 0, total = 0;
            if (student.statsHistory?.length) {
              const last = student.statsHistory[student.statsHistory.length - 1];
              easy = last.easy;
              medium = last.medium;
              hard = last.hard;
              total = last.total;
            }
            return {
              rollNo: student.rollNo,
              name: student.name,
              leetcodeLink: student.leetcodeLink || "-",
              easy,
              medium,
              hard,
              total,
            };
          })
          .sort((a, b) => b.total - a.total)
          .map((row, idx) => ({ ...row, rank: idx + 1 }));

        setRankings(rows);
      } catch (err) {
        console.error("Error loading rankings:", err);
        setRankings([]);
      } finally {
        setLoadingRankings(false);
      }
    };

    loadRankings();
  }, [roundsOpen, selectedClassName, selectedBatchYear]);



  // Reset class when batch changes (for View Rankings)
  useEffect(() => {
    setSelectedClassName("");
    let classes = [];
    if (selectedBatchYear === "" || selectedBatchYear === "all") {
      classes = ['A', 'B', 'C', 'D'];
    } else if (parseInt(selectedBatchYear) >= 2025) {
      classes = ['A', 'B', 'C', 'D'];
    } else {
      classes = ['A', 'B', 'C'];
    }
    setClassOptions(classes);
  }, [selectedBatchYear]);

  // Reset class when report batch changes
  useEffect(() => {
    setReportClassName("");
    let classes = [];
    if (reportBatchYear === "") {
      classes = [];
    } else if (parseInt(reportBatchYear) >= 2025) {
      classes = ['A', 'B', 'C', 'D'];
    } else {
      classes = ['A', 'B', 'C'];
    }
    setReportClassOptions(classes);
  }, [reportBatchYear]);


  // Distinct batch years fetch
  useEffect(() => {
    const fetchDistinct = async () => {
      try {
        setLoading(true);
        const res = await api.get("/staffs/distinct");
        setDistinctBatchYears(res.data?.batchYears || []);
      } catch (err) {
        console.error("Error fetching distinct staff values:", err);
        setToast({ message: "Failed to load batch years", type: "error", visible: true });
      } finally {
        setLoading(false);
      }
    };
    fetchDistinct();
  }, []);



  // Fetch student stats
  const fetchStudentStats = async () => {
    if (!reportBatchYear && !reportClassName) {
      setToast({ message: "Please select a batch year and section", type: "error", visible: true });
      return;
    }
    if (!reportBatchYear) {
      setToast({ message: "Please select a batch year", type: "error", visible: true });
      return;
    }
    if (!reportClassName) {
      setToast({ message: "Please select a section", type: "error", visible: true });
      return;
    }

    // Check verification
    if (!isVerified) {
      setVerificationOpen(true);
      return;
    }

    setLoading(true);
    try {
      const res = await api.get(`/report/${reportBatchYear}/${reportClassName}`);
      const students = res.data;
      const stats = students.map((student, index) => {
        let prev = { easy: "-", medium: "-", hard: "-", total: "-", date: "-" };
        let curr = { easy: "-", medium: "-", hard: "-", total: "-", date: "-" };
        if (student.statsHistory && student.statsHistory.length > 0) {
          const history = student.statsHistory;
          if (history.length === 1) {
            curr = {
              easy: history[0].easy,
              medium: history[0].medium,
              hard: history[0].hard,
              total: history[0].total,
              date: new Date(history[0].date).toLocaleDateString(),
            };
          } else if (history.length >= 2) {
            prev = {
              easy: history[history.length - 2].easy,
              medium: history[history.length - 2].medium,
              hard: history[history.length - 2].hard,
              total: history[history.length - 2].total,
              date: new Date(
                history[history.length - 2].date
              ).toLocaleDateString(),
            };
            curr = {
              easy: history[history.length - 1].easy,
              medium: history[history.length - 1].medium,
              hard: history[history.length - 1].hard,
              total: history[history.length - 1].total,
              date: new Date(
                history[history.length - 1].date
              ).toLocaleDateString(),
            };
          }
        }
        return {
          sNo: index + 1,
          rollNo: student.rollNo,
          registerNo: student.registerNo,
          name: student.name,
          leetcodeLink: student.leetcodeLink || "-",
          prev,
          curr,
          improvement: prev.total !== "-" ? curr.total - prev.total : "-",
        };
      });
      setStudentStats(stats);
      setPopupOpen(true);
    } catch (err) {
      console.error("Error fetching stats:", err);
      setToast({ message: "Failed to fetch student stats", type: "error", visible: true });
    } finally {
      setLoading(false);
    }
  };

  // Handle Server-Side Verification (reused for Academic, Placement, and Admin Panel)
  const handleVerification = async (selectedVerifier, verifierPassword) => {
    try {
      if (pendingAction === "admin-panel") {
        const res = await api.post("/api/admin/login", {
          staffName: selectedVerifier,
          password: verifierPassword,
        });
        if (res.data?.authenticated && res.data?.token) {
          setAdminSessionToken(res.data.token);
          setVerificationOpen(false);
          setVerificationError("");
          setPendingAction(null);
          setAdminPanelOpen(true);
        } else {
          setVerificationError("Invalid credentials");
        }
        return;
      }

      const res = await api.post("/staffs/verify", {
        staffName: selectedVerifier,
        password: verifierPassword,
      });
      if (res.data?.verified && res.data?.token) {
        setStaffSessionToken(res.data.token);
        setIsVerified(true);
        setVerificationOpen(false);
        setVerificationError("");

        const actionToRun = pendingAction;
        setPendingAction(null);

        if (actionToRun === "placement-report") {
          setPlacementReportOpen(true);
        } else if (actionToRun === "placement-rankings") {
          setPlacementRankingsOpen(true);
        } else if (actionToRun === "placement-monthly") {
          setPlacementMonthlyOpen(true);
        } else if (reportBatchYear && reportClassName) {
          fetchStudentStatsCore();
        }
      } else {
        setVerificationError("Invalid credentials");
      }
    } catch (err) {
      setVerificationError(err.response?.data?.message || "Invalid credentials");
    }
  };

  const handleInlineAdminLogin = async (e) => {
    e.preventDefault();
    if (!adminStaffName || !adminPassword) {
      setAdminLoginError("Please select a staff member and enter password");
      return;
    }
    try {
      setAdminLoggingIn(true);
      setAdminLoginError("");
      const res = await api.post("/api/admin/login", {
        staffName: adminStaffName,
        password: adminPassword,
      });
      if (res.data?.authenticated && res.data?.token) {
        setAdminSessionToken(res.data.token);
        setAdminPassword("");
        setAdminLoginError("");
        setAdminPanelOpen(true);
      } else {
        setAdminLoginError("Invalid credentials");
      }
    } catch (err) {
      setAdminLoginError(err.response?.data?.message || "Invalid credentials");
    } finally {
      setAdminLoggingIn(false);
    }
  };

  const handlePlacementAction = (action) => {
    if (!selectedCompanySlug) return;
    if (!staffSessionToken) {
      setPendingAction(action);
      setVerificationError("");
      setVerificationOpen(true);
      return;
    }
    if (action === "placement-report") setPlacementReportOpen(true);
    else if (action === "placement-rankings") setPlacementRankingsOpen(true);
    else if (action === "placement-monthly") setPlacementMonthlyOpen(true);
  };

  const fetchStudentStatsCore = async () => {
    setLoading(true);
    try {
      const res = await api.get(`/report/${reportBatchYear}/${reportClassName}`);
      const students = res.data;
      const stats = students.map((student, index) => {
        let prev = { easy: "-", medium: "-", hard: "-", total: "-", date: "-" };
        let curr = { easy: "-", medium: "-", hard: "-", total: "-", date: "-" };
        if (student.statsHistory && student.statsHistory.length > 0) {
          const history = student.statsHistory;
          if (history.length === 1) {
            curr = {
              easy: history[0].easy,
              medium: history[0].medium,
              hard: history[0].hard,
              total: history[0].total,
              date: new Date(history[0].date).toLocaleDateString(),
            };
          } else if (history.length >= 2) {
            prev = {
              easy: history[history.length - 2].easy,
              medium: history[history.length - 2].medium,
              hard: history[history.length - 2].hard,
              total: history[history.length - 2].total,
              date: new Date(
                history[history.length - 2].date
              ).toLocaleDateString(),
            };
            curr = {
              easy: history[history.length - 1].easy,
              medium: history[history.length - 1].medium,
              hard: history[history.length - 1].hard,
              total: history[history.length - 1].total,
              date: new Date(
                history[history.length - 1].date
              ).toLocaleDateString(),
            };
          }
        }
        return {
          sNo: index + 1,
          rollNo: student.rollNo,
          registerNo: student.registerNo,
          name: student.name,
          leetcodeLink: student.leetcodeLink || "-",
          prev,
          curr,
          improvement: prev.total !== "-" ? curr.total - prev.total : "-",
        };
      });
      setStudentStats(stats);
      setPopupOpen(true);
    } catch (err) {
      console.error("Error fetching stats:", err);
      setToast({ message: "Failed to fetch student stats", type: "error", visible: true });
    } finally {
      setLoading(false);
    }
  };

  const getRomanYear = (batchYear) => {
    const currentYear = new Date().getFullYear();
    const currentMonth = new Date().getMonth();
    const joinYear = parseInt(batchYear);
    if (isNaN(joinYear)) return "";

    let studyYear = currentYear - joinYear;
    if (currentMonth >= 5) {
      studyYear += 1;
    }

    const numerals = ["", "I", "II", "III", "IV"];
    return numerals[Math.min(Math.max(studyYear, 1), 4)];
  };

  const formatDate = (date) => {
    const d = new Date(date);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}.${month}.${year}`;
  };

  // Download Excel
  const handleDownload = () => {
    if (!reportBatchYear || !reportClassName || studentStats.length === 0) return;
    const prevDate = studentStats[0]?.prev.date || "-";
    const currDate = studentStats[0]?.curr.date || "-";
    const header1 = [
      "S.No.",
      "Roll No.",
      "Register No.",
      "Name",
      "LeetCode Link",
      `Previous Report (${prevDate})`,
      "",
      "",
      "",
      `Current Report (${currDate})`,
      "",
      "",
      "",
      "Improvement",
    ];
    const header2 = [
      "",
      "",
      "",
      "",
      "",
      "Easy",
      "Medium",
      "Hard",
      "Total",
      "Easy",
      "Medium",
      "Hard",
      "Total",
      "",
    ];
    const sheetData = [
      header1,
      header2,
      ...studentStats.map((s) => [
        s.sNo,
        s.rollNo,
        s.registerNo,
        s.name,
        s.leetcodeLink,
        s.prev.easy,
        s.prev.medium,
        s.prev.hard,
        s.prev.total,
        s.curr.easy,
        s.curr.medium,
        s.curr.hard,
        s.curr.total,
        s.improvement,
      ]),
    ];
    for (let i = 0; i < 5; i++) sheetData.push([]);
    const signatureRowIndex = sheetData.length;
    sheetData.push([
      "",
      "Placement Coordinator Signature",
      "",
      "",
      "Head of the Department Signature",
      "",
    ]);
    const worksheet = XLSX.utils.aoa_to_sheet(sheetData);
    worksheet["!merges"] = [
      { s: { r: 0, c: 5 }, e: { r: 0, c: 8 } },
      { s: { r: 0, c: 9 }, e: { r: 0, c: 12 } },
      { s: { r: signatureRowIndex, c: 1 }, e: { r: signatureRowIndex, c: 3 } },
      { s: { r: signatureRowIndex, c: 4 }, e: { r: signatureRowIndex, c: 6 } },
    ];
    worksheet["!cols"] = Array(header2.length).fill({ wch: 18 });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "LeetCode Stats");

    const romanYear = getRomanYear(reportBatchYear);
    const formattedDate = formatDate(new Date());
    const fileName = `${romanYear} CSE ${reportClassName} LeetCode Status - ${formattedDate}.xlsx`;
    XLSX.writeFile(workbook, fileName);
  };

  const handleStoreSnapshot = async (week) => {
    setSnapshotModalOpen(false);

    const today = new Date();
    const monthNames = [
      "January", "February", "March", "April", "May", "June",
      "July", "August", "September", "October", "November", "December"
    ];
    let reportMonthIndex = today.getMonth();
    let reportYear = today.getFullYear();

    // Week 5 logic: if it's week 5 (triggered on 2nd), it belongs to the previous month
    if (parseInt(week) === 5) {
      reportMonthIndex = reportMonthIndex - 1;
      if (reportMonthIndex < 0) {
        reportMonthIndex = 11;
        reportYear = reportYear - 1;
      }
    }
    const currentMonth = `${monthNames[reportMonthIndex]} ${reportYear}`;

    try {
      setLoading(true);
      const res = await api.post(`/monthly-report/generate/${reportBatchYear}/${reportClassName}`, {
        weekNumber: parseInt(week),
        month: currentMonth
      });
      setToast({ message: res.data.message || "Monthly snapshot stored successfully!", type: "success", visible: true });
    } catch (err) {
      console.error("Error storing monthly snapshot:", err);
      setToast({ message: err.response?.data?.message || "Failed to store monthly snapshot", type: "error", visible: true });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 via-white to-gray-100/70 flex flex-col px-4 py-4 sm:px-6 lg:px-8 sm:py-6">
      <header className="w-full mb-8">
        <div className="grid grid-cols-[auto_1fr_auto] items-start gap-3 sm:gap-6">
          <img
            src="/vcet-logo.jpg"
            alt="VCET Logo"
            className="h-14 sm:h-16 md:h-[72px] w-auto object-contain shrink-0"
          />
          <div className="text-center min-w-0">
            <h1 className="text-xl sm:text-3xl lg:text-[34px] font-extrabold text-gray-900 leading-tight tracking-tight">
              Velammal College of Engineering and Technology
            </h1>
            <p className="text-xs sm:text-base font-medium text-gray-600 mt-2.5">
              Department of Computer Science & Engineering
            </p>
          </div>
          <img
            src="/cse-logo.jpg"
            alt="CSE Logo"
            className="h-14 sm:h-16 md:h-[72px] w-auto object-contain shrink-0"
          />
        </div>

        {/* Centered LeetCode Stats Report heading */}
        <div className="w-full max-w-[580px] mx-auto mt-5 flex items-center justify-center">
          <div className="inline-flex items-center justify-center gap-3">
            <div className="bg-black p-1.5 rounded-xl shrink-0 shadow-md shadow-black/15">
              <img
                src="/leetcode-logo.png"
                alt="LeetCode Logo"
                className="w-7 h-7 sm:w-8 sm:h-8 object-contain"
              />
            </div>
            <h2 className="text-xl sm:text-[30px] font-extrabold text-gray-900 tracking-tight leading-tight">
              LeetCode Stats Report
            </h2>
          </div>
        </div>
      </header>

      {/* Global Loader & Toast */}
      {loading && <Loader />}
      {toast.visible && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast((prev) => ({ ...prev, visible: false }))}
        />
      )}
      <div className="flex-1 w-full flex flex-col items-center justify-center pb-6 gap-4 sm:gap-5">
        <Motion.div
          layout
          initial={{ opacity: 0, scale: 0.98, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.25, ease: "easeOut" }}
          className="w-full max-w-[580px] bg-white border border-gray-100 rounded-2xl shadow-xl shadow-gray-200/75 p-7 sm:p-8 flex flex-col items-center justify-center"
        >
          {/* Sliding Segmented Control: Academic | Placement | Admin */}
          <div
            role="tablist"
            aria-label="Tracking Mode"
            className="relative grid grid-cols-3 w-full bg-gray-100/90 border border-gray-200/70 p-1 rounded-xl mb-5 shadow-inner"
          >
            <Motion.div
              initial={false}
              animate={{
                x:
                  trackingMode === "academic"
                    ? "0%"
                    : trackingMode === "placement"
                    ? "100%"
                    : "200%",
              }}
              transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
              className="absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/3)] bg-white rounded-lg shadow-sm border border-gray-200/60 pointer-events-none"
            />
            <button
              type="button"
              role="tab"
              aria-selected={trackingMode === "academic"}
              onClick={() => setTrackingMode("academic")}
              className={`relative z-10 py-2.5 text-sm rounded-lg transition-colors duration-200 cursor-pointer ${
                trackingMode === "academic"
                  ? "text-gray-900 font-bold"
                  : "text-gray-500 font-semibold hover:text-gray-800"
              }`}
            >
              Academic
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={trackingMode === "placement"}
              onClick={() => setTrackingMode("placement")}
              className={`relative z-10 py-2.5 text-sm rounded-lg transition-colors duration-200 cursor-pointer ${
                trackingMode === "placement"
                  ? "text-gray-900 font-bold"
                  : "text-gray-500 font-semibold hover:text-gray-800"
              }`}
            >
              Placement
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={trackingMode === "admin"}
              onClick={() => {
                setAdminLoginError("");
                setTrackingMode("admin");
              }}
              className={`relative z-10 py-2.5 text-sm rounded-lg transition-colors duration-200 cursor-pointer ${
                trackingMode === "admin"
                  ? "text-gray-900 font-bold"
                  : "text-gray-500 font-semibold hover:text-gray-800"
              }`}
            >
              Admin
            </button>
          </div>

          <form
            onSubmit={trackingMode === "admin" ? handleInlineAdminLogin : (e) => e.preventDefault()}
            className="space-y-4 w-full flex flex-col items-stretch"
          >
            {trackingMode === "academic" ? (
              <>
                <div className="w-full relative group">
                  <label className="flex items-center text-sm font-semibold text-gray-700 mb-1.5 ml-0.5">
                    <Calendar size={15} className="mr-2 text-blue-500" />
                    Batch Year
                  </label>
                  <CustomSelect
                    value={reportBatchYear}
                    onChange={(val) => setReportBatchYear(val)}
                    placeholder="Select Batch Year"
                    ariaLabel="Select Batch Year"
                    accent="blue"
                    options={[...distinctBatchYears]
                      .filter(Boolean)
                      .sort((a, b) => a - b)
                      .map((yr) => ({ value: String(yr), label: String(yr) }))}
                  />
                </div>

                <div className="w-full relative group">
                  <label className="flex items-center text-sm font-semibold text-gray-700 mb-1.5 ml-0.5">
                    <Users size={15} className="mr-2 text-purple-500" />
                    Section
                  </label>
                  <CustomSelect
                    value={reportClassName}
                    onChange={(val) => setReportClassName(val)}
                    placeholder="Select Section"
                    ariaLabel="Select Section"
                    accent="purple"
                    disabled={!reportBatchYear}
                    options={reportClassOptions.map((cls) => ({ value: cls, label: cls }))}
                  />
                </div>

                <Motion.button
                  whileHover={{ scale: 1.015, y: -1 }}
                  whileTap={{ scale: 0.985 }}
                  type="button"
                  disabled={loading}
                  onClick={fetchStudentStats}
                  className="w-full flex items-center justify-center gap-2.5 rounded-xl bg-gray-900 hover:bg-black text-white py-3.5 text-sm font-semibold shadow-md shadow-gray-900/20 hover:shadow-lg hover:shadow-gray-900/25 disabled:opacity-50 transition-all duration-200 cursor-pointer"
                >
                  {loading ? (
                    <div className="flex items-center justify-center space-x-2">
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      <span>Generating...</span>
                    </div>
                  ) : (
                    <>
                      <FileText size={18} />
                      <span>Generate Report</span>
                    </>
                  )}
                </Motion.button>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full">
                  <Motion.button
                    whileHover={{ scale: 1.015, y: -1 }}
                    whileTap={{ scale: 0.985 }}
                    type="button"
                    onClick={() => setRoundsOpen(true)}
                    className="w-full flex items-center justify-center gap-2 rounded-xl bg-blue-600 text-white py-3.5 text-sm font-semibold hover:bg-blue-700 shadow-md shadow-blue-600/25 hover:shadow-lg hover:shadow-blue-600/30 transition-all duration-200 cursor-pointer"
                  >
                    <Trophy size={17} />
                    <span>View Rankings</span>
                  </Motion.button>

                  <Motion.button
                    whileHover={{ scale: 1.015, y: -1 }}
                    whileTap={{ scale: 0.985 }}
                    type="button"
                    onClick={() => setMonthlyReportOpen(true)}
                    className="w-full flex items-center justify-center gap-2 rounded-xl bg-purple-600 text-white py-3.5 text-sm font-semibold hover:bg-purple-700 shadow-md shadow-purple-600/25 hover:shadow-lg hover:shadow-purple-600/30 transition-all duration-200 cursor-pointer"
                  >
                    <Calendar size={17} />
                    <span>Monthly Report</span>
                  </Motion.button>
                </div>
              </>
            ) : trackingMode === "placement" ? (
              <>
                <div className="w-full relative group">
                  <label className="flex items-center text-sm font-semibold text-gray-700 mb-1.5 ml-0.5">
                    <Building2 size={15} className="mr-2 text-blue-500" />
                    Company
                  </label>
                  <CustomSelect
                    value={selectedCompanySlug}
                    onChange={(val) => setSelectedCompanySlug(val)}
                    placeholder="Select Company"
                    ariaLabel="Select Company"
                    accent="blue"
                    options={placementCompanies.map((c) => ({
                      value: c.slug,
                      label: c.company,
                    }))}
                  />
                </div>

                <Motion.button
                  whileHover={{ scale: selectedCompanySlug ? 1.015 : 1, y: selectedCompanySlug ? -1 : 0 }}
                  whileTap={{ scale: selectedCompanySlug ? 0.985 : 1 }}
                  type="button"
                  disabled={!selectedCompanySlug}
                  onClick={() => handlePlacementAction("placement-report")}
                  className="w-full flex items-center justify-center gap-2.5 rounded-xl bg-gray-900 hover:bg-black text-white py-3.5 text-sm font-semibold shadow-md shadow-gray-900/20 hover:shadow-lg hover:shadow-gray-900/25 disabled:opacity-40 disabled:shadow-none disabled:cursor-not-allowed transition-all duration-200 cursor-pointer"
                >
                  <FileText size={18} />
                  <span>Generate Report</span>
                </Motion.button>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full">
                  <Motion.button
                    whileHover={{ scale: selectedCompanySlug ? 1.015 : 1, y: selectedCompanySlug ? -1 : 0 }}
                    whileTap={{ scale: selectedCompanySlug ? 0.985 : 1 }}
                    type="button"
                    disabled={!selectedCompanySlug}
                    onClick={() => handlePlacementAction("placement-rankings")}
                    className="w-full flex items-center justify-center gap-2 rounded-xl bg-blue-600 text-white py-3.5 text-sm font-semibold hover:bg-blue-700 shadow-md shadow-blue-600/25 hover:shadow-lg hover:shadow-blue-600/30 disabled:opacity-40 disabled:shadow-none disabled:cursor-not-allowed transition-all duration-200 cursor-pointer"
                  >
                    <Trophy size={17} />
                    <span>View Rankings</span>
                  </Motion.button>

                  <Motion.button
                    whileHover={{ scale: selectedCompanySlug ? 1.015 : 1, y: selectedCompanySlug ? -1 : 0 }}
                    whileTap={{ scale: selectedCompanySlug ? 0.985 : 1 }}
                    type="button"
                    disabled={!selectedCompanySlug}
                    onClick={() => handlePlacementAction("placement-monthly")}
                    className="w-full flex items-center justify-center gap-2 rounded-xl bg-purple-600 text-white py-3.5 text-sm font-semibold hover:bg-purple-700 shadow-md shadow-purple-600/25 hover:shadow-lg hover:shadow-purple-600/30 disabled:opacity-40 disabled:shadow-none disabled:cursor-not-allowed transition-all duration-200 cursor-pointer"
                  >
                    <Calendar size={17} />
                    <span>Daily Report</span>
                  </Motion.button>
                </div>
              </>
            ) : (
              <>
                <div className="w-full relative group">
                  <label className="flex items-center text-sm font-semibold text-gray-700 mb-1.5 ml-0.5">
                    <Users size={15} className="mr-2 text-blue-500" />
                    Staff Name
                  </label>
                  <CustomSelect
                    value={adminStaffName}
                    onChange={(val) => {
                      setAdminStaffName(val);
                      if (adminLoginError) setAdminLoginError("");
                    }}
                    placeholder="Select Staff"
                    ariaLabel="Select Staff"
                    accent="blue"
                    options={[
                      { value: "Mr. G. Vinoth Chakkaravarthy", label: "Mr. G. Vinoth Chakkaravarthy" },
                      { value: "Mr. G. BalamuraliKrishnan", label: "Mr. G. BalamuraliKrishnan" },
                      { value: "Mrs. A. Benazir Begum", label: "Mrs. A. Benazir Begum" },
                      { value: "Mrs. R. Pavithra", label: "Mrs. R. Pavithra" },
                    ]}
                  />
                </div>

                <div className="w-full relative group">
                  <label className="flex items-center text-sm font-semibold text-gray-700 mb-1.5 ml-0.5">
                    <ShieldCheck size={15} className="mr-2 text-purple-500" />
                    Password
                  </label>
                  <div className="relative">
                    <input
                      type={showAdminPassword ? "text" : "password"}
                      placeholder="••••••••"
                      className="w-full rounded-xl border border-gray-200 hover:border-gray-300 bg-gray-50/70 px-4 py-3 text-sm font-medium text-gray-900 shadow-xs focus:border-purple-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-500/15 transition-all duration-200 pr-11"
                      value={adminPassword}
                      onChange={(e) => {
                        setAdminPassword(e.target.value);
                        if (adminLoginError) setAdminLoginError("");
                      }}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowAdminPassword((prev) => !prev)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors cursor-pointer"
                      aria-label={showAdminPassword ? "Hide password" : "Show password"}
                    >
                      {showAdminPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                {adminLoginError && (
                  <Motion.p
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="text-red-600 text-sm font-semibold flex items-center gap-2 bg-red-50 border border-red-100 px-3.5 py-2.5 rounded-xl"
                  >
                    <X size={16} />
                    {adminLoginError}
                  </Motion.p>
                )}

                <Motion.button
                  whileHover={{ scale: adminLoggingIn ? 1 : 1.015, y: adminLoggingIn ? 0 : -1 }}
                  whileTap={{ scale: adminLoggingIn ? 1 : 0.985 }}
                  type="submit"
                  disabled={adminLoggingIn}
                  className="w-full flex items-center justify-center gap-2.5 rounded-xl bg-gray-900 hover:bg-black text-white py-3.5 text-sm font-semibold shadow-md shadow-gray-900/20 hover:shadow-lg hover:shadow-gray-900/25 disabled:opacity-50 transition-all duration-200 cursor-pointer"
                >
                  {adminLoggingIn ? (
                    <div className="flex items-center justify-center space-x-2">
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      <span>Verifying...</span>
                    </div>
                  ) : (
                    <>
                      <ShieldCheck size={18} />
                      <span>Verify and Open Admin</span>
                    </>
                  )}
                </Motion.button>
              </>
            )}
          </form>
        </Motion.div>

        {/* Meet our Team Section */}
        <Motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15 }}
          className="w-full max-w-[580px] bg-white border border-gray-100 rounded-2xl shadow-lg shadow-gray-200/60 px-6 py-4 flex items-center justify-between"
        >
          <div className="flex items-center gap-3">
            <div className="bg-blue-50 p-2 rounded-lg text-blue-600">
              <Users size={18} />
            </div>
            <span className="text-sm font-semibold text-gray-700">Meet our Team</span>
          </div>
          <button
            onClick={() => setAboutUsOpen(true)}
            className="flex items-center gap-2 bg-gray-900 text-white px-4 py-2 rounded-xl text-sm font-semibold shadow-sm hover:shadow-md hover:bg-black transition-all duration-200 cursor-pointer"
          >
            About Us
          </button>
        </Motion.div>
      </div>

      <StaffVerificationModal
        isOpen={verificationOpen}
        onClose={() => {
          setVerificationOpen(false);
          setVerificationError("");
        }}
        onVerify={handleVerification}
        error={verificationError}
        setError={setVerificationError}
      />

      {popupOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-2 sm:p-4">
          <Motion.div
            initial={{ opacity: 0, scale: 0.9, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className="w-full max-w-[96vw] bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[94vh]"
          >
            <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <div className="flex items-center gap-3">
                <div className="bg-green-100 p-2 rounded-xl">
                  <FileText size={24} className="text-green-600" />
                </div>
                <div>
                  <h2 className="text-2xl font-extrabold text-gray-900 tracking-tight">Student Performance Report</h2>
                  <p className="text-sm text-gray-500 font-medium">Detailed breakdown of LeetCode progress</p>
                </div>
              </div>
              <div className="flex items-center gap-4">
                <button
                  onClick={handleDownload}
                  className="flex items-center gap-2 bg-green-600 text-white px-6 py-2.5 rounded-2xl font-bold hover:bg-green-700 shadow-lg shadow-green-600/20 transition-all active:scale-95"
                >
                  <Download size={18} /> Export to Excel
                </button>
                {isVerified && (
                  <button
                    onClick={() => setSnapshotModalOpen(true)}
                    title="Administrators can manually store a performance snapshot for a specific week if needed."
                    className="flex items-center gap-2 bg-purple-600 text-white px-6 py-2.5 rounded-2xl font-bold hover:bg-purple-700 shadow-lg shadow-purple-600/20 transition-all active:scale-95"
                  >
                    <Calendar size={18} /> Store Admin Snapshot
                  </button>
                )}
                <button
                  onClick={() => setPopupOpen(false)}
                  className="p-2 hover:bg-gray-200 rounded-full transition-colors text-gray-400 hover:text-gray-900"
                >
                  <X size={24} />
                </button>
              </div>
            </div>

            <div className="p-3 sm:p-5 overflow-x-auto custom-scrollbar">
              <div className="min-w-max ring-1 ring-gray-100 rounded-3xl overflow-hidden shadow-sm">
                <table className="min-w-full border-collapse">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-100">
                      <th rowSpan="2" className="px-6 py-5 text-left text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">S.No.</th>
                      <th rowSpan="2" className="px-6 py-5 text-left text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">Roll No.</th>
                      <th rowSpan="2" className="px-6 py-5 text-left text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">Register No.</th>
                      <th rowSpan="2" className="px-6 py-5 text-left text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">Name</th>
                      <th rowSpan="2" className="px-6 py-5 text-center text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">LeetCode</th>
                      <th colSpan="4" className="px-6 py-4 text-center text-xs font-bold text-gray-500 uppercase tracking-widest border-b border-gray-100 border-r border-gray-100 bg-gray-100/30 whitespace-nowrap">Previous Report ({studentStats[0]?.prev.date || "-"})</th>
                      <th colSpan="4" className="px-6 py-4 text-center text-xs font-bold text-gray-500 uppercase tracking-widest border-b border-gray-100 border-r border-gray-100 bg-gray-100/30 whitespace-nowrap">Current Report ({studentStats[0]?.curr.date || "-"})</th>
                      <th rowSpan="2" className="px-6 py-5 text-center text-xs font-bold text-gray-500 uppercase tracking-widest whitespace-nowrap">Improvement</th>
                    </tr>
                    <tr className="bg-gray-50/50">
                      <th className="px-4 py-3 text-center text-[10px] font-bold text-gray-400 uppercase tracking-wider border-r border-gray-100">Easy</th>
                      <th className="px-4 py-3 text-center text-[10px] font-bold text-gray-400 uppercase tracking-wider border-r border-gray-100">Med</th>
                      <th className="px-4 py-3 text-center text-[10px] font-bold text-gray-400 uppercase tracking-wider border-r border-gray-100">Hard</th>
                      <th className="px-4 py-3 text-center text-[10px] font-bold text-gray-600 uppercase tracking-wider border-r border-gray-100 bg-gray-100/50">Total</th>
                      <th className="px-4 py-3 text-center text-[10px] font-bold text-gray-400 uppercase tracking-wider border-r border-gray-100">Easy</th>
                      <th className="px-4 py-3 text-center text-[10px] font-bold text-gray-400 uppercase tracking-wider border-r border-gray-100">Med</th>
                      <th className="px-4 py-3 text-center text-[10px] font-bold text-gray-400 uppercase tracking-wider border-r border-gray-100">Hard</th>
                      <th className="px-4 py-3 text-center text-[10px] font-bold text-gray-600 uppercase tracking-wider border-r border-gray-100 bg-gray-100/50">Total</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-100">
                    {studentStats.map((s, idx) => (
                      <tr key={s.rollNo} className="hover:bg-blue-50/30 transition-colors group">
                        <td className="px-6 py-4 text-sm font-bold text-gray-400 border-r border-gray-50">{s.sNo}</td>
                        <td className="px-6 py-4 text-sm font-bold text-gray-900 border-r border-gray-50">{s.rollNo}</td>
                        <td className="px-6 py-4 text-sm font-medium text-gray-500 border-r border-gray-50">{s.registerNo}</td>
                        <td className="px-6 py-4 text-sm font-semibold text-gray-900 border-r border-gray-50">{s.name}</td>
                        <td className="px-6 py-4 text-sm text-center border-r border-gray-50">
                          {s.leetcodeLink !== "-" ? (
                            <a href={s.leetcodeLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 font-bold transition-colors">
                              View <LayoutGrid size={14} />
                            </a>
                          ) : (
                            <span className="text-gray-300">-</span>
                          )}
                        </td>
                        <td className="px-4 py-4 text-sm text-center text-gray-500 border-r border-gray-50">{s.prev.easy}</td>
                        <td className="px-4 py-4 text-sm text-center text-gray-500 border-r border-gray-50">{s.prev.medium}</td>
                        <td className="px-4 py-4 text-sm text-center text-gray-500 border-r border-gray-50">{s.prev.hard}</td>
                        <td className="px-4 py-4 text-sm text-center font-black text-gray-900 border-r border-gray-50 bg-gray-50/50">{s.prev.total}</td>
                        <td className="px-4 py-4 text-sm text-center text-gray-500 border-r border-gray-50">{s.curr.easy}</td>
                        <td className="px-4 py-4 text-sm text-center text-gray-500 border-r border-gray-50">{s.curr.medium}</td>
                        <td className="px-4 py-4 text-sm text-center text-gray-500 border-r border-gray-50">{s.curr.hard}</td>
                        <td className="px-4 py-4 text-sm text-center font-black text-gray-900 border-r border-gray-50 bg-gray-50/50">{s.curr.total}</td>
                        <td className="px-6 py-4 text-center whitespace-nowrap border-l border-gray-50">
                          <span className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-black ${s.improvement > 0 ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"
                            }`}>
                            {s.improvement > 0 ? `+${s.improvement}` : s.improvement}
                          </span>
                        </td>
                      </tr>))}
                  </tbody>
                </table>
              </div>
            </div>
          </Motion.div>
        </div>)}
      {roundsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-2 sm:p-4">
          <Motion.div
            initial={{ opacity: 0, scale: 0.9, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className="w-full max-w-[96vw] bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[94vh]"
          >
            <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <div className="flex items-center gap-3">
                <div className="bg-blue-100 p-2 rounded-xl">
                  <Trophy size={24} className="text-blue-600" />
                </div>
                <div>
                  <h2 className="text-2xl font-extrabold text-gray-900 tracking-tight">LeetCode Rankings</h2>
                  <p className="text-sm text-gray-500 font-medium">Top performers across batches and classes</p>
                </div>
              </div>
              <button
                onClick={() => setRoundsOpen(false)}
                className="p-2 hover:bg-gray-200 rounded-full transition-colors text-gray-400 hover:text-gray-900"
              >
                <X size={24} />
              </button>
            </div>

            <div className="p-3 sm:p-5 overflow-x-auto custom-scrollbar">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
                <div className="relative group">
                  <label className="flex items-center text-sm font-bold text-gray-700 mb-2 ml-1">
                    <Calendar size={16} className="mr-2 text-blue-500" />
                    Batch Year
                  </label>
                  <CustomSelect
                    value={selectedBatchYear}
                    onChange={(val) => setSelectedBatchYear(val)}
                    placeholder="Select Batch"
                    ariaLabel="Select Batch"
                    accent="blue"
                    options={[
                      { value: "all", label: "All Batches" },
                      ...[...distinctBatchYears]
                        .filter(Boolean)
                        .sort((a, b) => a - b)
                        .map((yr) => ({ value: String(yr), label: String(yr) })),
                    ]}
                  />
                </div>

                <div className="relative group">
                  <label className="flex items-center text-sm font-bold text-gray-700 mb-2 ml-1">
                    <Users size={16} className="mr-2 text-purple-500" />
                    Class
                  </label>
                  <CustomSelect
                    value={selectedClassName}
                    onChange={(val) => setSelectedClassName(val)}
                    placeholder="Select Class"
                    ariaLabel="Select Class"
                    accent="purple"
                    options={classOptions.map((cls) => ({
                      value: cls === "All Classes" ? "all" : cls,
                      label: cls,
                    }))}
                  />
                </div>
              </div>

              <div className="min-w-max ring-1 ring-gray-100 rounded-3xl overflow-hidden shadow-sm">
                <table className="min-w-full border-collapse">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-100">
                      <th className="px-6 py-5 text-left text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">Rank</th>
                      <th className="px-6 py-5 text-left text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">Roll No.</th>
                      <th className="px-6 py-5 text-left text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">Name</th>
                      <th className="px-6 py-5 text-center text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">LeetCode</th>
                      <th className="px-4 py-5 text-center text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">Easy</th>
                      <th className="px-4 py-5 text-center text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">Med</th>
                      <th className="px-4 py-5 text-center text-xs font-bold text-gray-500 uppercase tracking-widest border-r border-gray-100 whitespace-nowrap">Hard</th>
                      <th className="px-6 py-5 text-center text-xs font-bold text-gray-600 uppercase tracking-widest bg-gray-100/50 whitespace-nowrap">Total</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-100">
                    {loadingRankings ? (
                      <tr>
                        <td className="px-6 py-20 text-center" colSpan="8">
                          <div className="flex flex-col items-center justify-center">
                            <div className="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mb-4"></div>
                            <p className="text-gray-500 font-bold">Calculating rankings...</p>
                          </div>
                        </td>
                      </tr>
                    ) : rankings.length === 0 ? (
                      <tr>
                        <td className="px-6 py-20 text-center" colSpan="8">
                          <div className="flex flex-col items-center justify-center text-gray-400">
                            <LayoutGrid size={48} className="mb-4 opacity-20" />
                            <p className="font-bold">Select class and batch year to view rankings.</p>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      rankings.map((r) => (
                        <tr key={`${r.rollNo}-${r.rank}`} className="hover:bg-blue-50/30 transition-colors group">
                          <td className="px-6 py-4 border-r border-gray-50">
                            <span className={`inline-flex items-center justify-center w-8 h-8 rounded-full text-xs font-black ${r.rank === 1 ? "bg-yellow-100 text-yellow-700" :
                              r.rank === 2 ? "bg-gray-100 text-gray-600" :
                                r.rank === 3 ? "bg-orange-100 text-orange-700" :
                                  "bg-gray-50 text-gray-400"
                              }`}>
                              {r.rank}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-sm font-bold text-gray-900 border-r border-gray-50">{r.rollNo}</td>
                          <td className="px-6 py-4 text-sm font-semibold text-gray-900 border-r border-gray-50">{r.name}</td>
                          <td className="px-6 py-4 text-sm text-center border-r border-gray-50">
                            {r.leetcodeLink !== "-" ? (
                              <a href={r.leetcodeLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 font-bold transition-colors">
                                View <LayoutGrid size={14} />
                              </a>
                            ) : (
                              <span className="text-gray-300">-</span>
                            )}
                          </td>
                          <td className="px-4 py-4 text-sm text-center text-gray-500 border-r border-gray-50">{r.easy}</td>
                          <td className="px-4 py-4 text-sm text-center text-gray-500 border-r border-gray-50">{r.medium}</td>
                          <td className="px-4 py-4 text-sm text-center text-gray-500 border-r border-gray-50">{r.hard}</td>
                          <td className="px-6 py-4 text-sm text-center font-black text-gray-900 bg-gray-50/50">{r.total}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </Motion.div>
        </div>
      )}
      <SnapshotWeekModal
        isOpen={snapshotModalOpen}
        onClose={() => setSnapshotModalOpen(false)}
        onSelect={handleStoreSnapshot}
      />

      {monthlyReportOpen && (
        <MonthlyReportModal
          isOpen={monthlyReportOpen}
          onClose={() => {
            setMonthlyReportOpen(false);
          }}
          batchYear={reportBatchYear}
          className={reportClassName}
          batchYears={distinctBatchYears}
          isVerified={isVerified}
          setVerificationOpen={setVerificationOpen}
          setVerificationError={setVerificationError}
        />
      )}

      <AboutUsModal
        isOpen={aboutUsOpen}
        onClose={() => setAboutUsOpen(false)}
      />

      <AdminPanel
        isOpen={adminPanelOpen}
        adminToken={adminSessionToken}
        onClose={() => {
          setAdminPanelOpen(false);
          setTrackingMode("academic");
        }}
        onNotify={(message, type) => setToast({ message, type, visible: true })}
        onBatchesChanged={() => {
          api.get("/staffs/distinct")
            .then((res) => {
              if (Array.isArray(res.data?.batchYears)) setDistinctBatchYears(res.data.batchYears);
            })
            .catch(() => {});
        }}
        onCatalogChanged={() => {
          api.get("/api/groups/catalog")
            .then((res) => {
              if (Array.isArray(res.data?.groups)) setPlacementCompanies(res.data.groups);
            })
            .catch(() => {});
        }}
      />

      <PlacementReportModal
        isOpen={placementReportOpen}
        onClose={() => setPlacementReportOpen(false)}
        groupSlug={selectedCompanySlug}
        companyLabel={selectedCompanyLabel}
        staffToken={staffSessionToken}
        onAuthExpired={() => {
          setStaffSessionToken("");
          setIsVerified(false);
          setPlacementReportOpen(false);
          setPendingAction("placement-report");
          setVerificationOpen(true);
        }}
        onNotify={(message, type) => setToast({ message, type, visible: true })}
      />

      <PlacementRankingsModal
        isOpen={placementRankingsOpen}
        onClose={() => setPlacementRankingsOpen(false)}
        groupSlug={selectedCompanySlug}
        companyLabel={selectedCompanyLabel}
        staffToken={staffSessionToken}
        onAuthExpired={() => {
          setStaffSessionToken("");
          setIsVerified(false);
          setPlacementRankingsOpen(false);
          setPendingAction("placement-rankings");
          setVerificationOpen(true);
        }}
      />

      <PlacementDailyReportModal
        isOpen={placementMonthlyOpen}
        onClose={() => setPlacementMonthlyOpen(false)}
        groupSlug={selectedCompanySlug}
        companyLabel={selectedCompanyLabel}
        staffToken={staffSessionToken}
        onAuthExpired={() => {
          setStaffSessionToken("");
          setIsVerified(false);
          setPlacementMonthlyOpen(false);
          setPendingAction("placement-monthly");
          setVerificationOpen(true);
        }}
        onNotify={(message, type) => setToast({ message, type, visible: true })}
      />
    </div>
  );
}
