/**
 * Classifies Axios API errors accurately so unrelated failures
 * are never misreported as "cohort not initialized".
 */
export function classifyPlacementApiError(err, slug = "hcl-2026") {
  if (!err?.response) {
    return {
      kind: "network_error",
      message: "Unable to connect to the backend server. Please verify the API service is running.",
    };
  }

  const { status, data } = err.response;
  const rawBody = typeof data === "string" ? data : "";

  if (status === 401) {
    return {
      kind: "unauthorized",
      message: data?.message || "Staff verification is required to access placement reports.",
    };
  }
  if (status === 403) {
    return {
      kind: "forbidden",
      message: data?.message || "You do not have permission to access this resource.",
    };
  }
  if (status === 503) {
    return {
      kind: "server_misconfig",
      message: data?.message || "Backend service is temporarily unavailable or misconfigured.",
    };
  }
  if (status === 404) {
    const isExpressMissingRoute =
      rawBody.includes("Cannot GET") || rawBody.includes("Cannot POST") || rawBody.includes("<!DOCTYPE html>");
    if (isExpressMissingRoute) {
      return {
        kind: "missing_route",
        message: "The running backend does not expose placement tracking routes yet. Please restart or redeploy the backend server.",
      };
    }
    return {
      kind: "missing_cohort",
      message: data?.message || `Tracking cohort (${slug}) has not been initialized in the database yet.`,
    };
  }
  if (status >= 500) {
    return {
      kind: "server_error",
      message: data?.message || "Server or database error occurred while retrieving placement data.",
    };
  }

  return {
    kind: "unknown",
    message: data?.message || "Failed to load placement cohort data.",
  };
}
