import { redirect } from "next/navigation";

export default function SyncSettingsRedirectPage() {
  redirect("/settings#autopilot");
}
