import { redirect } from "next/navigation";

export default function SyncSettingsRedirectPage() {
  redirect("/bridge?tab=sync");
}
