import type { Metadata } from "next";
import { NotificationsWorkspace } from "@/components/NotificationsWorkspace";

export const metadata: Metadata = {
  title: "Notifications · loc.al",
  description:
    "Live Are.na notifications and local sync/archive events in loc.al.",
};

export default function NotificationsPage() {
  return <NotificationsWorkspace />;
}
