import type {
  InboundEmailReviewDto,
  InboundWhatsAppReviewDto,
  SesInboundEmailDto
} from "@shilabs/shared-types";
import { apiRequest } from "./core.js";

export function listInboundReview(token: string, page: number): Promise<InboundEmailReviewDto> {
  return apiRequest(`/api/email/inbound/review?page=${String(page)}`, token);
}
export function linkInboundReview(
  token: string,
  id: string,
  leadId: string
): Promise<SesInboundEmailDto> {
  return apiRequest(`/api/email/inbound/review/${encodeURIComponent(id)}/link`, token, {
    method: "POST",
    body: JSON.stringify({ leadId })
  });
}
export function dismissInboundReview(token: string, id: string): Promise<void> {
  return apiRequest(`/api/email/inbound/review/${encodeURIComponent(id)}/dismiss`, token, {
    method: "POST"
  });
}

export function listWhatsAppReview(token: string, page: number): Promise<InboundWhatsAppReviewDto> {
  return apiRequest(`/api/messaging/inbound/review?page=${String(page)}`, token);
}
export function linkWhatsAppReview(token: string, id: string, leadId: string): Promise<void> {
  return apiRequest(`/api/messaging/inbound/review/${encodeURIComponent(id)}/link`, token, {
    method: "POST",
    body: JSON.stringify({ leadId })
  });
}
export function dismissWhatsAppReview(token: string, id: string): Promise<void> {
  return apiRequest(`/api/messaging/inbound/review/${encodeURIComponent(id)}/dismiss`, token, {
    method: "POST"
  });
}
