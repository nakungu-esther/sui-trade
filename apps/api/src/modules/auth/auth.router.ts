import {
  changePasswordSchema,
  emailVerificationSchema,
  loginSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  registerSchema,
} from "@suitrade/validation";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { env } from "../../config/env";
import { clearAuthCookies, setAuthCookies } from "../../lib/cookies";
import { AppError } from "../../lib/errors";
import { asyncHandler, parseBody, requestMeta } from "../../lib/http";
import { csrfTokenForSession } from "../../lib/tokens";
import { authenticate } from "../../middleware/authenticate";
import { csrfMiddleware } from "../../middleware/csrf";
import { loginUser, logoutSession, registerUser } from "./auth.service";
import { confirmEmailVerification, resendEmailVerification } from "./email-verification.service";
import { changePassword, confirmPasswordReset, requestPasswordReset, revokeOtherSessions } from "./password.service";

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.authRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({
      success: false,
      error: {
        code: "RATE_LIMITED",
        message: "Too many attempts. Try again later.",
        requestId: req.requestId,
      },
    });
  },
});

export const authRouter = Router();

authRouter.post(
  "/register",
  authLimiter,
  asyncHandler(async (req, res) => {
    const input = parseBody(registerSchema, req.body);
    const result = await registerUser(input, requestMeta(req));
    setAuthCookies(res, result.token, result.csrfToken);
    res.status(201).json({ success: true, data: { user: result.user, csrfToken: result.csrfToken } });
  }),
);

authRouter.post(
  "/login",
  authLimiter,
  asyncHandler(async (req, res) => {
    const input = parseBody(loginSchema, req.body);
    const result = await loginUser(input, requestMeta(req));
    setAuthCookies(res, result.token, result.csrfToken);
    res.json({ success: true, data: { user: result.user, csrfToken: result.csrfToken } });
  }),
);

authRouter.post(
  "/logout",
  authenticate,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.user || !req.sessionId) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    }
    await logoutSession(req.sessionId, req.user.id, requestMeta(req));
    clearAuthCookies(res);
    res.json({ success: true, data: { loggedOut: true } });
  }),
);

authRouter.get(
  "/me",
  authenticate,
  asyncHandler(async (req, res) => {
    if (!req.user || !req.sessionId) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    }
    res.json({
      success: true,
      data: { user: req.user, csrfToken: csrfTokenForSession(req.sessionId) },
    });
  }),
);

/** Always 202 with the same body, whether or not the email has an account. */
authRouter.post(
  "/password-reset/request",
  authLimiter,
  asyncHandler(async (req, res) => {
    const input = parseBody(passwordResetRequestSchema, req.body);
    requestPasswordReset(input.email, requestMeta(req));
    res.status(202).json({
      success: true,
      data: { message: "If an account uses that email, a reset link is on its way." },
    });
  }),
);

authRouter.post(
  "/password-reset/confirm",
  authLimiter,
  asyncHandler(async (req, res) => {
    const input = parseBody(passwordResetConfirmSchema, req.body);
    await confirmPasswordReset(input, requestMeta(req));
    clearAuthCookies(res);
    res.json({ success: true, data: { reset: true } });
  }),
);

authRouter.post(
  "/password",
  authLimiter,
  authenticate,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.user || !req.sessionId) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const input = parseBody(changePasswordSchema, req.body);
    await changePassword(req.user.id, req.sessionId, input, requestMeta(req));
    res.json({ success: true, data: { changed: true } });
  }),
);

authRouter.post(
  "/sessions/revoke-others",
  authenticate,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.user || !req.sessionId) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const revoked = await revokeOtherSessions(req.user.id, req.sessionId, requestMeta(req));
    res.json({ success: true, data: { revoked } });
  }),
);

/** Public: the token itself is the credential, so a signed-out browser can confirm too. */
authRouter.post(
  "/email/verify",
  authLimiter,
  asyncHandler(async (req, res) => {
    const input = parseBody(emailVerificationSchema, req.body);
    await confirmEmailVerification(input.token, requestMeta(req));
    res.json({ success: true, data: { verified: true } });
  }),
);

authRouter.post(
  "/email/resend",
  authLimiter,
  authenticate,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    await resendEmailVerification(req.user.id);
    res.status(202).json({ success: true, data: { message: "A new confirmation link is on its way." } });
  }),
);
