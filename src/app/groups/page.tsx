import { Suspense } from "react";
import type { Metadata } from "next";
import { GroupsWorkspace } from "@/components/GroupsWorkspace";

export const metadata: Metadata = {
  title: "Groups · loc.al",
  description: "Browse and mirror Are.na groups in loc.al.",
};

export default function GroupsPage() {
  return (
    <Suspense>
      <GroupsWorkspace />
    </Suspense>
  );
}
