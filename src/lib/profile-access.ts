import type { ProfileResponse, UserSummary } from "@/lib/types";

/**
 * Pure ownership check: never grants owner controls to unauthenticated guests
 * or for live read-only remote Are.na profiles, even when viewing the local
 * owner's username.
 */
export function computeIsViewingOwnProfile(
  authenticated: boolean,
  authUser: Pick<UserSummary, "username"> | null,
  data: Pick<ProfileResponse, "user" | "source"> | null
): boolean {
  return Boolean(
    authenticated &&
      authUser &&
      data &&
      data.source !== "arena_remote" &&
      authUser.username.toLowerCase() === data.user.username.toLowerCase()
  );
}
