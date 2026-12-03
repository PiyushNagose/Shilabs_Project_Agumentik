import express, { Router } from "express";
import { UserRole } from "@prisma/client";
import { getApiConfig } from "@shilabs/shared-config";
import { z } from "zod";
import {
  listWhatsAppReview,
  linkWhatsAppReview,
  dismissWhatsAppReview
} from "./whatsapp-inbound-review.service.js";
import { asyncHandler } from "../../middleware/async-handler.js";
import { getRequiredUser, requireAuth, requireRole } from "../../middleware/auth.middleware.js";
import { createWebhookRateLimiter } from "../../middleware/security.middleware.js";
import {
  getMessagingHealthController,
  ingestMetaWhatsAppWebhookController,
  ingestTwilioWhatsAppWebhookController,
  verifyMetaWhatsAppWebhookController
} from "./messaging.controller.js";

export const messagingRoutes = Router();
const reviewRole = requireRole([UserRole.ADMIN, UserRole.SALES_MANAGER]);
messagingRoutes.get(
  "/inbound/review",
  requireAuth,
  reviewRole,
  asyncHandler(async (request, response) => {
    response.json(
      await listWhatsAppReview(
        getRequiredUser(request),
        z.coerce.number().int().positive().default(1).parse(request.query.page)
      )
    );
  })
);
messagingRoutes.post(
  "/inbound/review/:id/link",
  requireAuth,
  reviewRole,
  asyncHandler(async (request, response) => {
    const body = z
      .object({ leadId: z.string().min(1) })
      .strict()
      .parse(request.body);
    await linkWhatsAppReview(
      getRequiredUser(request),
      z.string().min(1).parse(request.params.id),
      body.leadId
    );
    response.sendStatus(204);
  })
);
messagingRoutes.post(
  "/inbound/review/:id/dismiss",
  requireAuth,
  reviewRole,
  asyncHandler(async (request, response) => {
    await dismissWhatsAppReview(
      getRequiredUser(request),
      z.string().min(1).parse(request.params.id)
    );
    response.sendStatus(204);
  })
);
const webhookRateLimiter = createWebhookRateLimiter(getApiConfig());
const twilioWebhookParser = express.urlencoded({
  extended: false,
  limit: getApiConfig().webhookBodyLimit
});

messagingRoutes.get(
  "/health",
  requireAuth,
  requireRole([UserRole.ADMIN, UserRole.SALES_MANAGER]),
  asyncHandler(getMessagingHealthController)
);

messagingRoutes.get("/meta/webhook", webhookRateLimiter, verifyMetaWhatsAppWebhookController);
messagingRoutes.post(
  "/meta/webhook",
  webhookRateLimiter,
  asyncHandler(ingestMetaWhatsAppWebhookController)
);

messagingRoutes.post(
  "/twilio/webhook",
  webhookRateLimiter,
  twilioWebhookParser,
  asyncHandler(ingestTwilioWhatsAppWebhookController)
);
