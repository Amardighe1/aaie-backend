import { body } from "express-validator";
import { Resend } from "resend";
import { Subscriber } from "../models/Subscriber.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { clearCache } from "../utils/cache.js";
import { logError } from "../utils/logger.js";

const resendApiKey = process.env.RESEND_API_KEY;
const resend = resendApiKey ? new Resend(resendApiKey) : null;

export const subscribeValidation = [
  body("email").isEmail().withMessage("Valid email is required").normalizeEmail(),
  body("language").optional().isIn(["mr", "en"]).withMessage("Invalid language"),
];

export const subscribe = asyncHandler(async (req, res) => {
  const { email, language = "en" } = req.body;
  let emailSent = false;

  // Save to MongoDB Subscriber collection
  try {
    await Subscriber.create({
      email,
      preferences: { language },
      source: "hero",
    });
  } catch (err) {
    // Mongoose duplicate key error code
    if (err.code === 11000) {
      throw new ApiError(409, "Already registered");
    }
    logError("MongoDB subscriber insert failed", err, { email });
    throw new ApiError(500, "Could not save email. Please try again.");
  }

  // Send welcome email via Resend (non-blocking — failure does not fail the request)
  if (resend) {
    try {
      const emailPayload = {
        from: process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev",
        to: email,
        subject: "🎉 AAIE Waitlist मध्ये स्वागत आहे!",
        html: `
          <div style="font-family: sans-serif; max-width: 600px; margin: auto;">
            <h2>आईच्या मायेने — AI Education for Everyone</h2>
            <p>नमस्कार! 🙏</p>
            <p>तुम्ही AAIE च्या waitlist मध्ये successfully join केले आहे.</p>
            <p>Launch होताच तुम्हाला सर्वात आधी कळवले जाईल.</p>
            <br/>
            <p>— AAIE Team</p>
            <hr/>
            <small>महाराष्ट्रातील पहिली मराठी AI शिक्षण संस्था</small>
          </div>
        `,
      };
      let resendResult = await resend.emails.send(emailPayload);

      const resendErrorMessage = resendResult?.error?.message || "";
      const needsDevFallback =
        resendResult?.error?.name === "validation_error" &&
        resendErrorMessage.includes("domain is not verified") &&
        emailPayload.from !== "onboarding@resend.dev";

      if (needsDevFallback) {
        resendResult = await resend.emails.send({
          ...emailPayload,
          from: "onboarding@resend.dev",
        });
      }

      if (resendResult?.error) {
        logError("Resend returned delivery error", resendResult.error, { email });
      } else if (resendResult?.data?.id) {
        emailSent = true;
      } else {
        logError("Resend returned unexpected response", resendResult, { email });
      }
    } catch (emailError) {
      logError("Resend welcome email failed", emailError, { email });
    }
  }

  clearCache("public-stats");

  return res.status(200).json({ success: true, emailSent });
});
