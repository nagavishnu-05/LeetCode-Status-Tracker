import nodemailer from "nodemailer";
import dotenv from "dotenv";

dotenv.config();

export const BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email";
export const BREVO_ACCOUNT_URL = "https://api.brevo.com/v3/account";
export const BREVO_RECOMMENDED_MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024; // 4 MB recommended
export const BREVO_HARD_MAX_PAYLOAD_BYTES = 20 * 1024 * 1024; // 20 MB total limit

const DEFAULT_SMTP_TIMEOUTS = {
  connectionTimeout: 15000,
  greetingTimeout: 10000,
  socketTimeout: 20000,
};

/**
 * Resolves the active email provider: "brevo" (default for Render free tier) or "smtp".
 */
export function resolveEmailProvider(override = null) {
  const raw = (override ?? process.env.EMAIL_PROVIDER ?? "brevo").toString().trim().toLowerCase();
  if (raw === "smtp" || raw === "gmail" || raw === "nodemailer") {
    return "smtp";
  }
  if (raw === "brevo") {
    return "brevo";
  }
  throw new Error(`Unsupported EMAIL_PROVIDER "${raw}". Use "brevo" or "smtp".`);
}

/**
 * Parses one or more comma-separated recipient email addresses.
 */
export function parseRecipients(rawValue) {
  const value = rawValue ?? process.env.REPORT_RECIPIENT ?? "";
  return value
    .split(",")
    .map((addr) => addr.trim())
    .filter(Boolean);
}

/**
 * Builds the Brevo v3 transactional email API JSON payload with base64 attachment.
 */
export function buildBrevoPayload({
  fromEmail,
  fromName,
  recipients,
  subject,
  text,
  fileName,
  excelBuffer,
}) {
  if (!excelBuffer || excelBuffer.byteLength === 0) {
    throw new Error("Excel attachment buffer is empty.");
  }

  const rawBuffer = Buffer.from(excelBuffer);
  const base64Content = rawBuffer.toString("base64");

  // Approximate JSON payload size guard (Brevo limit is 20 MB total)
  if (base64Content.length > BREVO_HARD_MAX_PAYLOAD_BYTES) {
    throw new Error(
      `Attachment "${fileName}" exceeds Brevo's 20 MB maximum email payload limit after base64 encoding.`
    );
  }

  if (rawBuffer.byteLength > BREVO_RECOMMENDED_MAX_ATTACHMENT_BYTES) {
    console.warn(
      `⚠️ [Email/Brevo] Attachment "${fileName}" (${(rawBuffer.byteLength / (1024 * 1024)).toFixed(2)} MB) exceeds Brevo's recommended 4 MB size.`
    );
  }

  const safeHtml = text
    .split("\n")
    .map((line) => line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"))
    .join("<br/>\n");

  return {
    sender: {
      name: fromName || "LeetCode Status Tracker",
      email: fromEmail,
    },
    to: recipients.map((email) => ({ email })),
    subject,
    textContent: text,
    htmlContent: `<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.5;">${safeHtml}</div>`,
    attachment: [
      {
        content: base64Content,
        name: fileName,
      },
    ],
  };
}

/**
 * Builds the optional Nodemailer SMTP transporter from environment configuration.
 * Never logs credentials.
 */
export function createEmailTransporter(overrides = {}) {
  const user = overrides.user ?? process.env.EMAIL_USER;
  const pass = overrides.pass ?? process.env.EMAIL_PASS;
  const host = overrides.host ?? process.env.SMTP_HOST;
  const port = overrides.port ?? (process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : undefined);
  const secure =
    overrides.secure ??
    (process.env.SMTP_SECURE !== undefined
      ? process.env.SMTP_SECURE === "true"
      : port === 465);

  const auth = { user, pass };

  if (host) {
    return nodemailer.createTransport({
      host,
      port: port || 587,
      secure,
      auth,
      ...DEFAULT_SMTP_TIMEOUTS,
    });
  }

  return nodemailer.createTransport({
    service: "gmail",
    auth,
    ...DEFAULT_SMTP_TIMEOUTS,
  });
}

let cachedTransporter = null;

function getTransporter() {
  if (!cachedTransporter) {
    cachedTransporter = createEmailTransporter();
  }
  return cachedTransporter;
}

/**
 * Returns a human-readable diagnostic hint for Brevo or SMTP failures.
 */
export function diagnoseEmailError(error, provider = "brevo") {
  const status = Number(error?.httpStatus || error?.status || 0);
  const code = error?.code || "";
  const msg = String(error?.message || "");

  if (provider === "brevo") {
    if (status === 401 || status === 403 || code === "BREVO_AUTH") {
      return "Brevo API authentication failed. Verify BREVO_API_KEY is a valid v3 REST API key (not an SMTP key) and has transactional email permissions.";
    }
    if (status === 429) {
      return "Brevo rate limit or daily free-tier quota (300 emails/day) reached. Wait and retry later.";
    }
    if (status === 400) {
      return "Brevo rejected the request payload. Verify EMAIL_FROM is a verified sender in Brevo and recipient addresses are valid.";
    }
    if (status >= 500 || code === "ETIMEDOUT" || code === "TimeoutError" || /timeout|fetch failed|network/i.test(msg)) {
      return "Transient Brevo API or network failure. Retry the email job when connectivity stabilizes.";
    }
    return "Verify BREVO_API_KEY, verified EMAIL_FROM sender, and REPORT_RECIPIENT configuration.";
  }

  if (code === "EAUTH" || /535|BadCredentials|Username and Password not accepted/i.test(msg)) {
    return "SMTP authentication failed. For Gmail, enable 2-Step Verification and generate a 16-character App Password for EMAIL_PASS.";
  }
  if (code === "ETIMEDOUT" || code === "ESOCKET" || code === "ECONNECTION" || code === "ECONNREFUSED") {
    return "SMTP connection failed/timed out. Note: Render free tier blocks outbound SMTP ports (25/465/587). Use EMAIL_PROVIDER=brevo for HTTPS delivery.";
  }
  if (code === "EENVELOPE") {
    return "Invalid sender or recipient email address configuration.";
  }
  return "Verify SMTP host, port, credentials, and hosting network permissions.";
}

/**
 * Returns true if the error is transient and safe to retry.
 */
export function isTransientEmailError(error, provider = "brevo") {
  if (provider === "brevo") {
    const status = Number(error?.httpStatus || error?.status || 0);
    if ([400, 401, 403, 404, 422].includes(status)) return false;
    if (status === 429 || status >= 500) return true;
    const code = error?.code || error?.name || "";
    const msg = String(error?.message || "");
    return (
      ["ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "TimeoutError", "AbortError"].includes(code) ||
      /timeout|fetch failed|network|temporarily/i.test(msg)
    );
  }

  const code = error?.code || "";
  const msg = String(error?.message || "");
  if (code === "EAUTH" || code === "EENVELOPE" || /535|BadCredentials/i.test(msg)) {
    return false;
  }
  return (
    ["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ESOCKET", "EAI_AGAIN", "EDNS"].includes(code) ||
    /timeout|temporarily unavailable|try again|421|450|451|452/i.test(msg)
  );
}

/**
 * Verifies email provider configuration & connectivity WITHOUT sending any email.
 */
export async function verifyEmailTransport(options = {}) {
  const provider = resolveEmailProvider(options.provider);
  const recipients = parseRecipients(options.recipient);

  if (provider === "brevo") {
    const apiKey = options.apiKey ?? process.env.BREVO_API_KEY;
    const fromEmail = options.from ?? process.env.EMAIL_FROM ?? process.env.EMAIL_USER;
    const configStatus = {
      provider: "brevo",
      hasBrevoApiKey: Boolean(apiKey),
      hasEmailFrom: Boolean(fromEmail),
      recipientCount: recipients.length,
    };

    if (!apiKey || !fromEmail) {
      return {
        ok: false,
        provider: "brevo",
        code: "MISSING_CREDENTIALS",
        error: "BREVO_API_KEY or EMAIL_FROM is not configured.",
        hint: "Set EMAIL_PROVIDER=brevo, BREVO_API_KEY, and verified EMAIL_FROM in environment variables.",
        configStatus,
      };
    }

    const fetchImpl = options.fetchImpl || fetch;
    const timeoutMs = options.timeoutMs ?? 10000;
    try {
      const res = await fetchImpl(BREVO_ACCOUNT_URL, {
        method: "GET",
        headers: {
          accept: "application/json",
          "api-key": apiKey,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const err = new Error(errBody?.message || `Brevo API returned HTTP ${res.status}`);
        err.httpStatus = res.status;
        if (res.status === 401 || res.status === 403) err.code = "BREVO_AUTH";
        if (res.status === 403) {
          return {
            ok: false,
            provider: "brevo",
            code: "BREVO_SCOPE_RESTRICTED",
            error: err.message,
            hint: "Your Brevo API key appears to be scoped strictly to Transactional Email (POST /v3/smtp/email). This is recommended for security; it simply cannot call GET /v3/account.",
            configStatus,
          };
        }
        return {
          ok: false,
          provider: "brevo",
          code: err.code || `HTTP_${res.status}`,
          error: err.message,
          hint: diagnoseEmailError(err, "brevo"),
          configStatus,
        };
      }

      return {
        ok: true,
        provider: "brevo",
        code: "OK",
        message: "Brevo API key and HTTPS connectivity verified successfully.",
        configStatus,
      };
    } catch (error) {
      return {
        ok: false,
        provider: "brevo",
        code: error?.code || error?.name || "VERIFY_FAILED",
        error: error?.message || "Brevo verification failed.",
        hint: diagnoseEmailError(error, "brevo"),
        configStatus,
      };
    }
  }

  // Optional SMTP verification path
  const hasUser = Boolean(process.env.EMAIL_USER);
  const hasPass = Boolean(process.env.EMAIL_PASS);
  const configStatus = {
    provider: "smtp",
    hasUser,
    hasPass,
    recipientCount: recipients.length,
    hasSmtpHost: Boolean(process.env.SMTP_HOST),
  };

  if (!hasUser || !hasPass) {
    return {
      ok: false,
      provider: "smtp",
      code: "MISSING_CREDENTIALS",
      error: "EMAIL_USER or EMAIL_PASS is not configured.",
      hint: "Set EMAIL_USER and EMAIL_PASS, or switch to EMAIL_PROVIDER=brevo for Render free tier.",
      configStatus,
    };
  }

  const transporter = options.transporter || createEmailTransporter();
  try {
    await transporter.verify();
    return {
      ok: true,
      provider: "smtp",
      code: "OK",
      message: "SMTP transport verified successfully.",
      configStatus,
    };
  } catch (error) {
    return {
      ok: false,
      provider: "smtp",
      code: error?.code || "VERIFY_FAILED",
      error: error?.message || "SMTP verification failed.",
      hint: diagnoseEmailError(error, "smtp"),
      configStatus,
    };
  }
}

/**
 * Sends a monthly report email via Brevo HTTPS API or optional Nodemailer SMTP.
 * Distinguishes provider acceptance (`status: "accepted"`, `deliveryConfirmed: false`)
 * from final inbox delivery confirmation.
 */
export async function sendMonthlyReportEmail(excelBuffer, className, batchYear, month, options = {}) {
  if (!excelBuffer || excelBuffer.byteLength === 0) {
    throw new Error(`Cannot send email for Batch ${batchYear} Class ${className}: Excel attachment buffer is empty.`);
  }

  const provider = resolveEmailProvider(options.provider);
  const recipients = parseRecipients(options.recipient);
  if (recipients.length === 0) {
    throw new Error("No REPORT_RECIPIENT configured. Set REPORT_RECIPIENT in environment variables.");
  }

  const safeMonth = String(month || "Unknown").replace(/\s+/g, "_");
  const fileName = `${batchYear}_CSE_${className}_LeetCode_Status_${safeMonth}.xlsx`;
  const subject = `Monthly LeetCode Status Report: ${className} | ${month}`;
  const text = `Respected Sir,\n\nPlease find attached the monthly LeetCode performance report for Batch ${batchYear}, Class ${className} for the period of ${month}.\n\nThis is an automated report generated after the 5th weekly tracking.\n\nBest regards,\nLeetCode Status Tracker Bot`;
  const maxAttempts = options.maxAttempts ?? 3;
  const retryDelayMs = options.retryDelayMs ?? 1500;

  if (provider === "brevo") {
    const apiKey = options.apiKey ?? process.env.BREVO_API_KEY;
    const fromEmail = options.from ?? process.env.EMAIL_FROM ?? process.env.EMAIL_USER;
    const fromName = options.fromName ?? process.env.EMAIL_FROM_NAME ?? "LeetCode Status Tracker";
    const fetchImpl = options.fetchImpl || fetch;
    const timeoutMs = options.timeoutMs ?? 15000;

    if (!apiKey) {
      const err = new Error("BREVO_API_KEY is not configured.");
      err.code = "BREVO_AUTH";
      throw err;
    }
    if (!fromEmail) {
      const err = new Error("EMAIL_FROM is not configured with a verified Brevo sender address.");
      err.code = "MISSING_SENDER";
      throw err;
    }

    const payload = buildBrevoPayload({
      fromEmail,
      fromName,
      recipients,
      subject,
      text,
      fileName,
      excelBuffer,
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
        console.log(`✅ [Brevo] Accepted for ${recipients.join(", ")} (attempt ${attempt}): messageId=${messageId || "n/a"}`);

        return {
          success: true,
          provider: "brevo",
          status: "accepted",
          deliveryConfirmed: false,
          message: messageId ? `Accepted by Brevo (${messageId})` : "Accepted by Brevo",
          messageId,
          recipient: recipients.join(", "),
          fileName,
          attempts: attempt,
        };
      } catch (error) {
        lastError = error;
        const hint = diagnoseEmailError(error, "brevo");
        console.error(
          `❌ [Brevo] Attempt ${attempt}/${maxAttempts} failed (${error.httpStatus || error.code || error.name || "ERROR"}): ${error.message}`
        );
        if (attempt === maxAttempts || !isTransientEmailError(error, "brevo")) {
          const enriched = new Error(`${error.message} — ${hint}`);
          enriched.code = error.code || (error.httpStatus ? `HTTP_${error.httpStatus}` : "BREVO_ERROR");
          enriched.httpStatus = error.httpStatus;
          enriched.attempts = attempt;
          throw enriched;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      }
    }

    throw lastError;
  }

  // Optional Nodemailer SMTP transport
  const fromAddress = options.from ?? process.env.EMAIL_FROM ?? process.env.EMAIL_USER;
  if (!fromAddress) {
    throw new Error("EMAIL_USER or EMAIL_FROM is not configured.");
  }

  const transporter = options.transporter || getTransporter();
  const mailOptions = {
    from: fromAddress,
    to: recipients.join(", "),
    subject,
    text,
    attachments: [
      {
        filename: fileName,
        content: Buffer.from(excelBuffer),
      },
    ],
  };

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const info = await transporter.sendMail(mailOptions);
      console.log(`✅ [SMTP] Accepted for ${recipients.join(", ")} (attempt ${attempt}): ${info.response || info.messageId}`);
      return {
        success: true,
        provider: "smtp",
        status: "accepted",
        deliveryConfirmed: false,
        message: info.response || "Accepted by SMTP server",
        messageId: info.messageId || null,
        recipient: recipients.join(", "),
        fileName,
        attempts: attempt,
      };
    } catch (error) {
      lastError = error;
      const hint = diagnoseEmailError(error, "smtp");
      console.error(`❌ [SMTP] Attempt ${attempt}/${maxAttempts} failed (${error.code || "ERROR"}): ${error.message}`);
      if (attempt === maxAttempts || !isTransientEmailError(error, "smtp")) {
        const enriched = new Error(`${error.message} — ${hint}`);
        enriched.code = error.code;
        enriched.attempts = attempt;
        throw enriched;
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }

  throw lastError;
}
