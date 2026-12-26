export const IST_TIMEZONE = "Asia/Kolkata";

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const SCHEDULED_REPORT_DAYS = [2, 4, 11, 18, 25];

export const DAY_TO_WEEK_MAP = {
  4: 1,
  11: 2,
  18: 3,
  25: 4,
  2: 5,
};

/**
 * Extracts reliable calendar date/time parts in Asia/Kolkata (IST),
 * independent of the host server timezone (e.g. UTC on Render).
 */
export function getISTDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hour12: false,
  });

  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") {
      parts[part.type] = parseInt(part.value, 10);
    }
  }

  const year = parts.year;
  const monthIndex = parts.month - 1; // 0-11
  const day = parts.day;
  const hour = parts.hour === 24 ? 0 : parts.hour;
  const minute = parts.minute;
  const second = parts.second;
  const monthName = MONTH_NAMES[monthIndex];

  return {
    year,
    monthIndex,
    monthName,
    day,
    hour,
    minute,
    second,
    monthLabel: `${monthName} ${year}`,
  };
}

/**
 * Formats a month index (0-11) and year into "Month YYYY".
 */
export function formatMonthLabel(monthIndex, year) {
  const safeIndex = ((monthIndex % 12) + 12) % 12;
  return `${MONTH_NAMES[safeIndex]} ${year}`;
}

/**
 * Returns the previous month index, year, and label,
 * correctly handling January -> December of previous year.
 */
export function getPreviousMonthInfo(monthIndex, year) {
  let prevMonthIndex = monthIndex - 1;
  let prevYear = year;
  if (prevMonthIndex < 0) {
    prevMonthIndex = 11;
    prevYear -= 1;
  }
  return {
    monthIndex: prevMonthIndex,
    year: prevYear,
    monthName: MONTH_NAMES[prevMonthIndex],
    monthLabel: `${MONTH_NAMES[prevMonthIndex]} ${prevYear}`,
  };
}

/**
 * Maps a day of month (2, 4, 11, 18, 25) to its scheduled week number (1-5).
 */
export function getWeekNumberForDay(day) {
  const numericDay = Number(day);
  return DAY_TO_WEEK_MAP[numericDay] ?? null;
}

/**
 * Computes the target report month label for a given date and week number.
 * Week 5 (run on the 2nd of the month) belongs to the PREVIOUS month,
 * including year-end rollover (Jan 2 -> December of previous year).
 */
export function getReportMonthForWeek(date = new Date(), weekNumber = null) {
  const ist = getISTDateParts(date);
  if (Number(weekNumber) === 5) {
    return getPreviousMonthInfo(ist.monthIndex, ist.year).monthLabel;
  }
  return ist.monthLabel;
}

/**
 * Detects scheduled report/email runs that should have already completed
 * by the given IST date/time based on completed run records.
 *
 * @param {Date} now
 * @param {Array<{jobType: string, targetMonth: string, weekNumber?: number|null, status: string}>} completedRuns
 */
export function detectMissedSchedules(now = new Date(), completedRuns = []) {
  const ist = getISTDateParts(now);
  const completedKeys = new Set(
    completedRuns
      .filter((r) => r.status === "completed" || r.status === "partial")
      .map((r) => `${r.jobType}:${r.targetMonth}:${r.weekNumber ?? "email"}`)
  );

  const missed = [];

  // Check Week 5 + email for previous month if we are past 19:00 IST on Day 2 (or later in the month)
  const prevMonth = getPreviousMonthInfo(ist.monthIndex, ist.year);
  if (ist.day > 2 || (ist.day === 2 && ist.hour >= 19)) {
    const w5Key = `stats:${prevMonth.monthLabel}:5`;
    if (!completedKeys.has(w5Key)) {
      missed.push({
        jobType: "stats",
        targetMonth: prevMonth.monthLabel,
        weekNumber: 5,
        scheduledDay: 2,
      });
    }
    const emailKey = `email:${prevMonth.monthLabel}:email`;
    if (!completedKeys.has(emailKey)) {
      missed.push({
        jobType: "email",
        targetMonth: prevMonth.monthLabel,
        weekNumber: null,
        scheduledDay: 2,
      });
    }
  }

  // Check Weeks 1-4 for current month if past 19:00 IST on their scheduled days
  const currentMonthSchedule = [
    { day: 4, weekNumber: 1 },
    { day: 11, weekNumber: 2 },
    { day: 18, weekNumber: 3 },
    { day: 25, weekNumber: 4 },
  ];

  for (const slot of currentMonthSchedule) {
    if (ist.day > slot.day || (ist.day === slot.day && ist.hour >= 19)) {
      const key = `stats:${ist.monthLabel}:${slot.weekNumber}`;
      if (!completedKeys.has(key)) {
        missed.push({
          jobType: "stats",
          targetMonth: ist.monthLabel,
          weekNumber: slot.weekNumber,
          scheduledDay: slot.day,
        });
      }
    }
  }

  return missed;
}
