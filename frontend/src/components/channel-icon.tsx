import {
  Hash, Mail, MessageCircle, Siren,
  ShieldAlert, Sparkles, Webhook,
} from "lucide-react";
import type { ChannelType } from "@/lib/data";

const icons: Record<ChannelType, typeof Hash> = {
  slack: Hash,
  email: Mail,
  pagerduty: Siren,
  webhook: Webhook,
  rocketchat: MessageCircle,
  opsgenie: Sparkles,
  msteams: MessageCircle,
  victorops: ShieldAlert,
};

export function ChannelIcon({ type }: { type: ChannelType }) {
  const Icon = icons[type] ?? Webhook;
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground">
      <Icon className="h-4 w-4" />
    </span>
  );
}
