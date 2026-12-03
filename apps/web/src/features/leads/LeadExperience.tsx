import type {
  ActivityDto,
  LeadDto,
  LeadQualificationDto,
  MeetingRequestDto,
  TaskDto
} from "@shilabs/shared-types";
import {
  Building2,
  CalendarDays,
  Check,
  ChevronRight,
  Clock3,
  Mail,
  Phone,
  Sparkles,
  UserRound
} from "lucide-react";
import { Badge, Button, Disclosure, Drawer } from "../../components/ui/index.js";
import { StateBlock } from "../../components/StateBlock.js";
import { formatDateTime } from "../../utils/date-time.js";
import { statusLabel } from "../../utils/status-label.js";

export function leadName(lead: LeadDto): string {
  return `${lead.contact.firstName} ${lead.contact.lastName}`.trim() || lead.company.name;
}

export function leadAiIntent(lead: LeadDto, qualification: LeadQualificationDto | null): string {
  const candidates = [
    qualification?.need?.trim(),
    qualification?.requirement?.trim(),
    lead.serviceInterest?.trim(),
    lead.requirement?.trim()
  ];
  return (
    candidates.find((candidate) => candidate !== undefined && candidate.length > 0) ??
    "Not identified"
  );
}

export function leadPriority(tasks: TaskDto[]): TaskDto["priority"] | "NONE" {
  const open = tasks.filter((task) => task.status === "OPEN" || task.status === "IN_PROGRESS");
  const rank: Record<TaskDto["priority"], number> = { LOW: 1, NORMAL: 2, HIGH: 3, URGENT: 4 };
  return (
    open.sort((left, right) => rank[right.priority] - rank[left.priority])[0]?.priority ?? "NONE"
  );
}

function formatDate(value: string | null): string {
  return formatDateTime(value);
}

function actorLabel(activity: ActivityDto): string {
  if (activity.actorType === "AGENT") return "AI assistant";
  if (activity.actorType === "WORKFLOW") return "Automation";
  if (activity.actorType === "SYSTEM") return "System";
  if (activity.actorUser) {
    return `${activity.actorUser.firstName} ${activity.actorUser.lastName}`;
  }
  return "CRM user";
}

function ownershipActivityDescription(activity: ActivityDto): string | null {
  if (activity.type !== "AUTOMATION_OWNERSHIP_CHANGED") return null;
  const metadata = activity.metadata as { from?: unknown; to?: unknown } | null;
  const from = typeof metadata?.from === "string" ? metadata.from : "";
  const to = typeof metadata?.to === "string" ? metadata.to : "";
  if (to === "HUMAN_ACTION_COMPLETED") return "Your response was completed.";
  if (to === "AI_ACTIVE") return "AI is handling the scheduled follow-up.";
  if (to === "HUMAN_REQUIRED") return "AI paused because your response is needed.";
  if (to === "HUMAN_ACTIVE") return "The next action is assigned to you.";
  if (to === "AI_STOPPED") return "AI follow-up is stopped.";
  if (from && to) {
    return "Responsibility for the next action changed.";
  }
  return "Automation ownership updated.";
}

function ownershipLabel(state: LeadDto["automationOwnershipState"]): string {
  if (state === "AI_ACTIVE") return "AI following up";
  if (state === "HUMAN_REQUIRED") return "Needs your response";
  if (state === "HUMAN_ACTION_COMPLETED") return "Handing over to AI";
  if (state === "AI_STOPPED") return "AI stopped";
  return "Handled by you";
}

function activityTitle(activity: ActivityDto): string {
  if (
    activity.type === "MESSAGE_RECEIVED" &&
    activity.description.startsWith("AI lead automation startup failed:")
  )
    return "Automatic follow-up needs attention";
  if (activity.type === "MESSAGE_SENT") return "Email sent";
  if (activity.type === "MESSAGE_RECEIVED") return "Customer replied";
  if (activity.type === "TASK_COMPLETED") return "Task completed";
  if (activity.type !== "AUTOMATION_OWNERSHIP_CHANGED") {
    if (!/^[A-Z0-9_ ]+$/.test(activity.title)) return activity.title;
    const title = activity.title.replaceAll("_", " ").toLowerCase();
    return `${title.charAt(0).toUpperCase()}${title.slice(1)}`;
  }
  const metadata = activity.metadata as { to?: unknown } | null;
  return typeof metadata?.to === "string"
    ? ownershipLabel(metadata.to as LeadDto["automationOwnershipState"])
    : "Next action updated";
}

function activityDescription(activity: ActivityDto): string {
  if (
    activity.type === "MESSAGE_RECEIVED" &&
    activity.description.startsWith("AI lead automation startup failed:")
  )
    return "Automatic follow-up could not start and needs your review.";
  const ownershipDescription = ownershipActivityDescription(activity);
  if (ownershipDescription !== null) return ownershipDescription;
  return activity.summary || activity.description || "Activity recorded";
}

export function LeadFactStrip({
  lead,
  tasks
}: {
  lead: LeadDto;
  tasks: TaskDto[];
}): React.JSX.Element {
  const facts = [
    [
      "Lead status",
      lead.contact.doNotContact ? "Do not contact" : statusLabel(lead.status)
    ],
    ["Deal stage", lead.stage.label],
    ["Managed by", ownershipLabel(lead.automationOwnershipState)],
    ["Priority", leadPriority(tasks) === "NONE" ? "No open task" : statusLabel(leadPriority(tasks))],
    ["Score", String(lead.score)]
  ];
  return (
    <dl className="lead-fact-strip" aria-label="Lead facts">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LeadTimeline({ activities }: { activities: ActivityDto[] }): React.JSX.Element {
  if (activities.length === 0) {
    return (
      <StateBlock
        title="No business activity yet"
        detail="Customer and sales activity will appear here."
      />
    );
  }
  return (
    <ol className="lead-timeline" aria-label="Lead business activity">
      {activities.map((activity) => (
        <li key={activity.id}>
          <span className="timeline-marker" aria-hidden="true">
            <Sparkles size={15} />
          </span>
          <article>
            <header>
              <div className="timeline-heading">
                <strong>{activityTitle(activity)}</strong>
                <span>{actorLabel(activity)}</span>
              </div>
              <time dateTime={activity.occurredAt}>{formatDate(activity.occurredAt)}</time>
            </header>
            {activityDescription(activity).trim().toLowerCase() !== activityTitle(activity).trim().toLowerCase()
              ? <p>{activityDescription(activity)}</p> : null}
            {!ownershipActivityDescription(activity) &&
            activity.summary &&
            activity.description !== activity.summary ? (
              <Disclosure title="More details"><p>{activity.description}</p></Disclosure>
            ) : null}
          </article>
        </li>
      ))}
    </ol>
  );
}

export function LeadTaskList({
  tasks,
  loading,
  error,
  onComplete,
  onComposeEmail,
  automationOwnershipState
}: {
  tasks: TaskDto[];
  loading: boolean;
  error: string | null;
  onComplete: (taskId: string) => Promise<void>;
  onComposeEmail?: () => void;
  automationOwnershipState?: string;
}): React.JSX.Element {
  if (loading)
    return <StateBlock title="Loading tasks" detail="Fetching assigned and automated work." />;
  if (error) return <StateBlock title="Tasks unavailable" detail={error} />;
  if (tasks.length === 0)
    return <StateBlock title="No tasks" detail="This lead has no assigned work yet." />;
  return (
    <div className="lead-task-list">
      {tasks.map((task) => {
        const completed = task.status === "COMPLETED";
        const isEmailAction = /email|message|outreach/iu.test(task.title);
        const isAiScheduledEmail =
          !completed && automationOwnershipState === "AI_ACTIVE" && isEmailAction;
        const requiresTrackedEmail =
          !completed &&
          Boolean(onComposeEmail) &&
          automationOwnershipState !== "AI_ACTIVE" &&
          isEmailAction;
        return (
          <article className={completed ? "completed" : ""} key={task.id}>
            <button
              aria-label={
                completed
                  ? `${task.title} completed`
                  : isAiScheduledEmail
                    ? `${task.title} scheduled for AI`
                    : requiresTrackedEmail
                      ? `Send ${task.title}`
                      : `Complete ${task.title}`
              }
              className={`task-check${requiresTrackedEmail ? " task-email-action" : ""}`}
              disabled={completed || isAiScheduledEmail}
              onClick={() => {
                if (requiresTrackedEmail) onComposeEmail?.();
                else void onComplete(task.id);
              }}
              title={
                isAiScheduledEmail
                  ? "Scheduled for AI follow-up"
                  : requiresTrackedEmail
                    ? "Compose and send tracked email"
                    : undefined
              }
              type="button"
            >
              {completed ? (
                <Check size={15} />
              ) : isAiScheduledEmail ? (
                <Clock3 size={15} />
              ) : requiresTrackedEmail ? (
                <Mail size={15} />
              ) : null}
            </button>
            <div className="task-content">
              <strong>{task.title}</strong>
              {task.description && task.description.trim().toLowerCase() !== task.title.trim().toLowerCase()
                ? <p>{task.description}</p> : null}
              <span>
                {task.assignedToUser
                  ? `${task.assignedToUser.firstName} ${task.assignedToUser.lastName}`
                  : statusLabel(task.createdByType)}
              </span>
            </div>
            <div className="task-meta">
              <Badge
                tone={task.priority === "URGENT" || task.priority === "HIGH" ? "danger" : "neutral"}
              >
                {task.priority}
              </Badge>
              <time dateTime={(completed ? task.completedAt : task.dueAt) ?? undefined}>
                {completed
                  ? `Completed ${formatDateTime(task.completedAt, "time not recorded")}`
                  : task.dueAt
                    ? `${isAiScheduledEmail ? "Scheduled for" : "Due"} ${formatDate(task.dueAt)}`
                    : "Not scheduled"}
              </time>
            </div>
          </article>
        );
      })}
    </div>
  );
}

export function LeadQuickView({
  activities,
  lead,
  tasks,
  tasksLoading,
  tasksError,
  meetings,
  open,
  onClose,
  onCompleteTask,
  onComposeEmail,
  onOpenProfile
}: {
  activities: ActivityDto[];
  lead: LeadDto | null;
  tasks: TaskDto[];
  tasksLoading: boolean;
  tasksError: string | null;
  meetings: MeetingRequestDto[];
  open: boolean;
  onClose: () => void;
  onCompleteTask: (taskId: string) => Promise<void>;
  onComposeEmail?: () => void;
  onOpenProfile: () => void;
}): React.JSX.Element | null {
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Lead quick view"
      footer={
        <>
          {lead?.contact.email && onComposeEmail ? (
            <Button onClick={onComposeEmail}>
              <Mail size={16} /> Send email
            </Button>
          ) : null}
          <Button onClick={onOpenProfile}>
            View full profile <ChevronRight size={16} />
          </Button>
        </>
      }
    >
      {!lead ? (
        <StateBlock title="Loading lead" detail="Fetching the latest persisted record." />
      ) : (
        <div className="lead-quick-view">
          <header className="quick-lead-header">
            <span className="lead-avatar" aria-hidden="true">
              {lead.contact.firstName.slice(0, 1)}
              {lead.contact.lastName.slice(0, 1)}
            </span>
            <div>
              <h3>{leadName(lead)}</h3>
              <p>
                <Building2 size={14} /> {lead.company.name}
              </p>
            </div>
            <div className="quick-contact-actions">
              {lead.contact.email && onComposeEmail ? (
                <button
                  aria-label={`Compose email to ${leadName(lead)}`}
                  onClick={onComposeEmail}
                  type="button"
                >
                  <Mail size={16} />
                </button>
              ) : lead.contact.email ? (
                <a aria-label={`Email ${leadName(lead)}`} href={`mailto:${lead.contact.email}`}>
                  <Mail size={16} />
                </a>
              ) : null}
              {lead.contact.phone ? (
                <a aria-label={`Call ${leadName(lead)}`} href={`tel:${lead.contact.phone}`}>
                  <Phone size={16} />
                </a>
              ) : null}
            </div>
          </header>

          <LeadFactStrip lead={lead} tasks={tasks} />

          <section className="quick-summary-grid" aria-label="Lead summary">
            <article>
              <Mail size={16} />
              <span>Last activity</span>
              <time dateTime={lead.lastActivityAt ?? undefined}>{formatDate(lead.lastActivityAt)}</time>
            </article>
            <article>
              <Clock3 size={16} />
              <span>Next action</span>
              <strong>
                {lead.nextAction
                  ? `${lead.nextAction} · ${formatDate(lead.nextActionAt)}`
                  : "No next action"}
              </strong>
            </article>
            <article>
              <CalendarDays size={16} />
              <span>Meetings</span>
              <strong>{meetings.length}</strong>
            </article>
            <article>
              <UserRound size={16} />
              <span>Owner</span>
              <strong>
                {lead.owner ? `${lead.owner.firstName} ${lead.owner.lastName}` : "Unassigned"}
              </strong>
            </article>
          </section>

          <section className="quick-section">
            <header>
              <h4>Upcoming tasks</h4>
              <Badge>
                {
                  tasks.filter((task) => task.status !== "COMPLETED" && task.status !== "CANCELED")
                    .length
                }
              </Badge>
            </header>
            <LeadTaskList
              tasks={tasks.slice(0, 3)}
              loading={tasksLoading}
              error={tasksError}
              onComplete={onCompleteTask}
              onComposeEmail={onComposeEmail}
              automationOwnershipState={lead.automationOwnershipState}
            />
          </section>

          <section className="quick-section">
            <header>
              <h4>Recent activity</h4>
              <Badge>{activities.length}</Badge>
            </header>
            <LeadTimeline activities={activities.slice(0, 4)} />
          </section>
        </div>
      )}
    </Drawer>
  );
}
