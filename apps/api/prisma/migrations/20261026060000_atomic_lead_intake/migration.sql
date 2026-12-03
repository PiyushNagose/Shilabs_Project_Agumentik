CREATE TABLE "LeadIntakeReceipt" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "createdLead" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LeadIntakeReceipt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LeadIntakeReceipt_workspaceId_key_key" ON "LeadIntakeReceipt"("workspaceId", "key");
CREATE INDEX "LeadIntakeReceipt_leadId_idx" ON "LeadIntakeReceipt"("leadId");
ALTER TABLE "LeadIntakeReceipt" ADD CONSTRAINT "LeadIntakeReceipt_leadId_fkey"
    FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
