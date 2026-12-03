import { Router, text } from "express";
import { z } from "zod";
import { UserRole } from "@prisma/client";
import { getApiConfig } from "@shilabs/shared-config";
import { asyncHandler } from "../../middleware/async-handler.js";
import { getRequiredUser, requireAuth, requireRole } from "../../middleware/auth.middleware.js";
import {
  dismissInboundEmail,
  linkInboundEmail,
  listInboundEmailReview
} from "./email-inbound-review.service.js";
import { createWebhookRateLimiter } from "../../middleware/security.middleware.js";
import { validateBody } from "../../middleware/validate.middleware.js";
import {
  createEmailSuppressionController,
  getAwsSesHealthController,
  ingestE2ECustomerReplyController,
  ingestSesFeedbackEventController,
  ingestSesInboundEmailController,
  receiveSesSnsController,
  listEmailSuppressionsController,
  runEmailDeliverabilityScanController,
  validateOutboundEmailPreSendController,
  sendOutboundEmailController
} from "./email.controller.js";
import {
  createEmailSuppressionSchema,
  e2eCustomerReplySchema,
  sendEmailSchema,
  validatePreSendEmailSchema
} from "./email.schemas.js";

export const emailRoutes = Router();
const reviewRole = requireRole([UserRole.ADMIN, UserRole.SALES_MANAGER]);
emailRoutes.get(
  "/inbound/review",
  requireAuth,
  reviewRole,
  asyncHandler(async (request, response) => {
    const page = z.coerce.number().int().positive().default(1).parse(request.query.page);
    response.json(await listInboundEmailReview(getRequiredUser(request), page));
  })
);
emailRoutes.post(
  "/inbound/review/:id/link",
  requireAuth,
  reviewRole,
  asyncHandler(async (request, response) => {
    const body = z
      .object({ leadId: z.string().min(1) })
      .strict()
      .parse(request.body);
    response.json(
      await linkInboundEmail(
        getRequiredUser(request),
        z.string().min(1).parse(request.params.id),
        body.leadId
      )
    );
  })
);
emailRoutes.post(
  "/inbound/review/:id/dismiss",
  requireAuth,
  reviewRole,
  asyncHandler(async (request, response) => {
    await dismissInboundEmail(getRequiredUser(request), z.string().min(1).parse(request.params.id));
    response.sendStatus(204);
  })
);
const webhookRateLimiter = createWebhookRateLimiter(getApiConfig());

emailRoutes.get(
  "/health",
  requireAuth,
  requireRole([UserRole.ADMIN, UserRole.SALES_MANAGER]),
  asyncHandler(getAwsSesHealthController)
);
emailRoutes.post(
  "/pre-send/validate",
  requireAuth,
  requireRole([UserRole.ADMIN, UserRole.SALES_MANAGER, UserRole.SALES_REP]),
  validateBody(validatePreSendEmailSchema),
  asyncHandler(validateOutboundEmailPreSendController)
);
emailRoutes.get(
  "/suppressions",
  requireAuth,
  requireRole([UserRole.ADMIN, UserRole.SALES_MANAGER]),
  asyncHandler(listEmailSuppressionsController)
);
emailRoutes.post(
  "/suppressions",
  requireAuth,
  requireRole([UserRole.ADMIN, UserRole.SALES_MANAGER]),
  validateBody(createEmailSuppressionSchema),
  asyncHandler(createEmailSuppressionController)
);
emailRoutes.post(
  "/deliverability/scans",
  requireAuth,
  requireRole([UserRole.ADMIN, UserRole.SALES_MANAGER]),
  asyncHandler(runEmailDeliverabilityScanController)
);
emailRoutes.post(
  "/send",
  requireAuth,
  requireRole([UserRole.ADMIN, UserRole.SALES_MANAGER, UserRole.SALES_REP]),
  validateBody(sendEmailSchema),
  asyncHandler(sendOutboundEmailController)
);
emailRoutes.post(
  "/e2e/customer-reply",
  requireAuth,
  requireRole([UserRole.ADMIN]),
  validateBody(e2eCustomerReplySchema),
  asyncHandler(ingestE2ECustomerReplyController)
);
emailRoutes.post("/events", webhookRateLimiter, asyncHandler(ingestSesFeedbackEventController));
emailRoutes.post("/inbound", webhookRateLimiter, asyncHandler(ingestSesInboundEmailController));
emailRoutes.post(
  "/inbound/sns",
  webhookRateLimiter,
  text({ type: "text/plain", limit: "256kb" }),
  asyncHandler(receiveSesSnsController)
);
