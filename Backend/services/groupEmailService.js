import {
  BREVO_SEND_URL,
  buildBrevoPayload,
  parseRecipients,
  resolveEmailProvider,
  diagnoseEmailError,
  isTransientEmailError,
} from "./emailService.js";
import { getEmailDeliveryModel } from "../models/AutomationLog.js";
import { monthlyDB } from "../config/db.js";

/**
 * Resolves cohort-specific recipients.
 * Priority:
 * 1. Explicit recipientOverride (testing/manual)
 * 2. Company-specific group.emailAutomation.recipients configured via Admin Panel
 * 3. For HCL: HCL_REPORT_RECIPIENT env var fallback (preserves bmk@vcet.ac.in)
 * Never falls back to academic REPORT_RECIPIENT.
 */
export function resolveGroupRecipients(groupOrSlug, recipientOverride = null) {
  if (recipientOverride) return parseRecipients(recipientOverride);

  const isObj = groupOrSlug && typeof groupOrSlug === "object";
  const slug = isObj ? groupOrSlug.slug : groupOrSlug;
  const configured = isObj ? groupOrSlug.emailAutomation?.recipients : null;

  if (Array.isArray(configured) && configured.length > 0) {
    return configured.map((r) => String(r).trim()).filter(Boolean);
  }
  if (typeof configured === "string" && configured.trim()) {
    return parseRecipients(configured);
  }
  if (String(slug || "").toLowerCase().startsWith("hcl")) {
    return parseRecipients(process.env.HCL_REPORT_RECIPIENT || "");
  }
  const envKey = `${String(slug || "").toUpperCase().replace(/[^A-Z0-9]/g, "_")}_REPORT_RECIPIENT`;
  return parseRecipients(process.env[envKey] || "");
}

function formatDDMMYYYY(dateKey) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey || "";
  const [y, m, d] = dateKey.split("-");
  return `${d}-${m}-${y}`;
}

/**
 * Builds the Brevo request payload for a placement cohort Excel report.
 */
export function buildGroupEmailPayload({
  group,
  excelBuffer,
  reportType = "daily",
  periodLabel = "Current Period",
  recipients,
  fromEmail = process.env.EMAIL_FROM || process.env.EMAIL_USER,
  fromName = process.env.EMAIL_FROM_NAME || "LeetCode Status Tracker",
}) {
  if (!recipients || recipients.length === 0) {
    throw new Error(`No independent recipient configured for cohort "${group?.slug}".`);
  }
  if (!fromEmail) {
    throw new Error("EMAIL_FROM is not configured with a verified sender address.");
  }

  const company = (group?.company || "HCL").toUpperCase();
  const formattedDate = formatDDMMYYYY(periodLabel);
  const fileName =
    reportType === "daily"
      ? `${company}_LeetCode_Report_${formattedDate}.xlsx`
      : `${String(group?.slug || "cohort").replace(/[^a-zA-Z0-9-_]/g, "_")}_${reportType}_report_${formattedDate.replace(/\s+/g, "_")}.xlsx`;
  const subject =
    reportType === "daily"
      ? `${company} Daily LeetCode Performance Report — ${formattedDate}`
      : `${group?.name || "Placement Cohort"} — ${reportType.toUpperCase()} Report | ${periodLabel}`;
  const text =
    reportType === "daily"
      ? `Respected Sir/Madam,\n\nPlease find attached the daily LeetCode performance report for the ${company} students, comparing their previous and current problem-solving statistics.\n\nRegards,\nLeetCode Status Tracker\nDepartment of Computer Science & Engineering\nVelammal College of Engineering and Technology`
      : `Respected Sir/Madam,\n\nPlease find attached the ${reportType} LeetCode performance report for ${group?.name || group?.slug} (${periodLabel}).\n\nBest regards,\nLeetCode Status Tracker`;

  const payload = buildBrevoPayload({
    fromEmail,
    fromName,
    recipients,
    subject,
    text,
    fileName,
    excelBuffer,
  });

  return { payload, fileName, subject };
}

/**
 * Sends a cohort report email via Brevo HTTPS API with duplicate prevention & acceptance tracking.
 */
export async function sendGroupReportEmail({
  group,
  excelBuffer,
  reportType = "weekly",
  periodLabel = "Current Period",
  summary = {},
  recipientOverride = null,
  force = false,
  apiKey = process.env.BREVO_API_KEY,
  fetchImpl = fetch,
  timeoutMs = 15000,
  maxAttempts = 3,
  retryDelayMs = 1500,
}) {
  const provider = resolveEmailProvider();
  if (provider !== "brevo") {
    throw new Error(`Group cohort email currently requires EMAIL_PROVIDER=brevo (received "${provider}").`);
  }

  // Prevent sending incomplete reports unless explicitly forced
  if (!force && ((summary.membersWithBaseline ?? 0) === 0 || (summary.membersWithAvailableStats ?? 0) === 0)) {
    return {
      status: "skipped",
      reason: "incomplete_report",
      message: "Cohort report has no established baselines or available snapshots.",
    };
  }

  const recipients = resolveGroupRecipients(group, recipientOverride);
  if (recipients.length === 0) {
    throw new Error(`No independent recipient configured for cohort "${group?.slug}". Set recipient in Admin Panel or HCL_REPORT_RECIPIENT.`);
  }
  const recipientKey = recipients.join(", ");

  // Duplicate delivery prevention using existing EmailDelivery log collection
  const EmailDelivery = monthlyDB?.readyState === 1 ? getEmailDeliveryModel() : null;
  const deliveryKey = {
    month: `${group.slug}:${reportType}:${periodLabel}`,
    batchYear: 0,
    className: group.slug,
    recipient: recipientKey,
  };

  if (!force && EmailDelivery) {
    const existing = await EmailDelivery.findOne({
      ...deliveryKey,
      status: { $in: ["accepted", "sent", "delivered"] },
    }).lean();
    if (existing) {
      return { status: "skipped", reason: "already_sent", sentAt: existing.sentAt };
    }
  }

  if (!apiKey) {
    const err = new Error("BREVO_API_KEY is not configured.");
    err.code = "BREVO_AUTH";
    throw err;
  }

  const { payload, fileName } = buildGroupEmailPayload({
    group,
    excelBuffer,
    reportType,
    periodLabel,
    recipients,
  });

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchImpl(BREVO_SEND_URL, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "api-key": apiKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const err = new Error(errBody?.message || `Brevo API returned HTTP ${res.status}`);
        err.httpStatus = res.status;
        if (res.status === 401 || res.status === 403) err.code = "BREVO_AUTH";
        throw err;
      }

      const data = await res.json().catch(() => ({}));
      const messageId = data?.messageId || null;

      if (EmailDelivery) {
        await EmailDelivery.findOneAndUpdate(
          deliveryKey,
          {
            $set: {
              provider: "brevo",
              fileName,
              status: "accepted",
              deliveryConfirmed: false,
              messageId,
              lastError: null,
              sentAt: new Date(),
              updatedAt: new Date(),
            },
            $inc: { attempts: attempt },
          },
          { upsert: true }
        );
      }

      return {
        success: true,
        provider: "brevo",
        status: "accepted",
        deliveryConfirmed: false,
        messageId,
        fileName,
        recipient: recipientKey,
        attempts: attempt,
      };
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts || !isTransientEmailError(error, "brevo")) {
        const enriched = new Error(`${error.message} — ${diagnoseEmailError(error, "brevo")}`);
        enriched.code = error.code || (error.httpStatus ? `HTTP_${error.httpStatus}` : "BREVO_ERROR");
        if (EmailDelivery) {
          await EmailDelivery.findOneAndUpdate(
            deliveryKey,
            {
              $set: {
                provider: "brevo",
                fileName,
                status: "failed",
                deliveryConfirmed: false,
                lastError: enriched.message,
                updatedAt: new Date(),
              },
              $inc: { attempts: attempt },
            },
            { upsert: true }
          );
        }
        throw enriched;
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }

  throw lastError;
}
