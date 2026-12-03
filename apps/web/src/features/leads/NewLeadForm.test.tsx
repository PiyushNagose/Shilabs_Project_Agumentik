/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicUser } from "@shilabs/shared-types";
import { NewLeadForm } from "./CrmWorkspace.js";
import { intakeLead } from "../../services/api-client.js";

vi.mock("../../services/api-client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api-client.js")>()),
  listCompanies: vi.fn().mockResolvedValue([]),
  listContacts: vi.fn().mockResolvedValue([]),
  intakeLead: vi.fn()
}));
const user: PublicUser = {
  id: "owner",
  email: "owner@example.local",
  firstName: "Sales",
  lastName: "Owner",
  role: "ADMIN",
  status: "ACTIVE",
  createdAt: "2026-10-26T00:00:00Z",
  updatedAt: "2026-10-26T00:00:00Z"
};
async function form() {
  const onCreated = vi.fn().mockResolvedValue(undefined);
  render(
    <NewLeadForm accessToken="test" currentUser={user} users={[user]} onCreated={onCreated} />
  );
  for (const [label, value] of [
    ["Company name", "Client Systems"],
    ["First name", "Asha"],
    ["Last name", "Patel"],
    ["Email", "asha@example.local"]
  ] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create lead" }).disabled).toBe(
      false
    )
  );
  return onCreated;
}
describe("New Lead atomic submission", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);
  it("submits company, contact and lead together with an assigned owner", async () => {
    const onCreated = await form();
    vi.mocked(intakeLead).mockResolvedValue({ id: "created" } as Awaited<
      ReturnType<typeof intakeLead>
    >);
    fireEvent.click(screen.getByRole("button", { name: "Create lead" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    const submission = vi.mocked(intakeLead).mock.calls.at(0);
    if (!submission) throw new Error("Expected one intake submission");
    expect(submission[0]).toBe("test");
    expect(typeof submission[1].idempotencyKey).toBe("string");
    expect(submission[1].company).toEqual({ name: "Client Systems", website: null });
    expect(submission[1].contact).toMatchObject({
      firstName: "Asha",
      lastName: "Patel",
      email: "asha@example.local"
    });
    expect(submission[1].ownerId).toBe("owner");
    expect(screen.queryByRole("option", { name: "Unassigned" })).toBeNull();
  });
  it("reports an existing lead instead of claiming another lead was created", async () => {
    const onCreated = await form();
    vi.mocked(intakeLead).mockResolvedValue({ id: "existing", intakeStatus: "EXISTING" } as Awaited<ReturnType<typeof intakeLead>>);
    fireEvent.click(screen.getByRole("button", { name: "Create lead" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: "existing", intakeStatus: "EXISTING" }, true));
  });
  it("keeps the same submission key and entered data after a network failure", async () => {
    await form();
    vi.mocked(intakeLead).mockRejectedValue(new Error("Connection interrupted"));
    fireEvent.click(screen.getByRole("button", { name: "Create lead" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText<HTMLInputElement>("Company name").value).toBe("Client Systems");
    fireEvent.click(screen.getByRole("button", { name: "Create lead" }));
    await waitFor(() => expect(intakeLead).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(intakeLead).mock.calls;
    if (!first || !second) throw new Error("Expected two intake attempts");
    expect(first[1].idempotencyKey).toBe(second[1].idempotencyKey);
  });
});
