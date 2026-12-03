import {
  Activity,
  CalendarDays,
  CheckSquare,
  FileText,
  Handshake,
  LayoutDashboard,
  ListFilter,
  MessageSquare,
  Sparkles,
  Target,
  Users,
  type LucideIcon
} from "lucide-react";

const icons: Partial<Record<string, LucideIcon>> = {
  overview: LayoutDashboard,
  conversation: MessageSquare,
  qualification: Target,
  proposals: FileText,
  activities: Activity,
  sessions: Activity,
  activity: Activity,
  tasks: CheckSquare,
  meetings: CalendarDays,
  deal: Handshake,
  "ai insights": Sparkles,
  "all contacts": Users
};

export function NavigationIcon({ label }: { label: string }): React.JSX.Element {
  const Icon = icons[label.toLowerCase()] ?? ListFilter;
  return <Icon size={15} strokeWidth={1.8} aria-hidden="true" />;
}
