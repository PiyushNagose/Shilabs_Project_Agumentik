import type { Request, Response } from "express";
import type { IntegrationHealthDto } from "@shilabs/shared-types";
import { getRequiredUser } from "../../../middleware/auth.middleware.js";
import { getZohoBiginHealth } from "./zoho-bigin.service.js";

export async function getZohoBiginHealthController(
  request: Request,
  response: Response<IntegrationHealthDto>
): Promise<void> {
  response
    .status(200)
    .json(await getZohoBiginHealth({ workspaceId: getRequiredUser(request).activeWorkspaceId }));
}
