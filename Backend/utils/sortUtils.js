/**
 * Natural ascending comparator for roll numbers (e.g. 23CSEA2 < 23CSEA10).
 * Falls back to student name when roll number is unavailable (e.g. external placement students).
 */
export function compareRollNoNatural(a, b) {
  const aRoll = a?.rollNo || a?.studentRef?.rollNo || "";
  const bRoll = b?.rollNo || b?.studentRef?.rollNo || "";

  if (aRoll && bRoll) {
    const cmp = String(aRoll).localeCompare(String(bRoll), undefined, {
      numeric: true,
      sensitivity: "base",
    });
    if (cmp !== 0) return cmp;
  } else if (aRoll && !bRoll) {
    return -1;
  } else if (!aRoll && bRoll) {
    return 1;
  }

  const aName = a?.name || a?.displayName || "";
  const bName = b?.name || b?.displayName || "";
  return String(aName).localeCompare(String(bName), undefined, {
    sensitivity: "base",
  });
}

/**
 * Returns a new array sorted naturally ascending by rollNo (fallback: name).
 */
export function sortStudentsNaturally(students = []) {
  return [...students].sort(compareRollNoNatural);
}
