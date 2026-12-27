"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Bell,
  BookOpen,
  ChevronDown,
  FileText,
  LayoutGrid,
  Menu,
  MessageCircle,
  Settings,
  Sparkles,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button, cn } from "@veda/ui";
import { apiRequest, type Session } from "@/lib/api";
import { useAssignmentDraft } from "@/store/assignment-draft";
import { Logo } from "./logo";
import { WorkspaceAvatar } from "./workspace-avatar";
import type { LucideIcon } from "lucide-react";

type ActivityEvent = {
  _id: string;
  action: string;
  createdAt: string;
  actorId?: { name: string; avatar?: string };
  assignmentId?: { _id: string; name: string };
};

type NavigationItem = {
  label: string;
  href: string;
  icon: LucideIcon;
};

function formatAction(action: string) {
  const map: Record<string, string> = {
    ASSIGNMENT_CREATED: "created a new assignment",
    ASSIGNMENT_DUPLICATED: "duplicated an assignment",
    REVISION_SAVED: "saved a manual revision for",
    EXPORT_REQUESTED: "requested a PDF export for",
    DOCUMENT_UPLOADED: "uploaded a new document for",
    GENERATION_QUEUED: "queued an AI generation for",
    MEMBER_INVITED: "invited a new member to the workspace",
    MEMBER_JOINED: "joined the workspace",
  };
  return map[action.replaceAll(".", "_").toUpperCase()] || action.replace(/[._]/g, " ").toLowerCase();
}

function formatRelativeTime(dateString: string) {
  const date = new Date(dateString);
  const diffInSeconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffInSeconds < 60) return "Just now";
  if (diffInSeconds < 3600) return `${Math.floor(diffInSeconds / 60)}m ago`;
  if (diffInSeconds < 86400) return `${Math.floor(diffInSeconds / 3600)}h ago`;
  if (diffInSeconds < 604800) return `${Math.floor(diffInSeconds / 86400)}d ago`;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const sidebarNavigation: NavigationItem[] = [
  { label: "Overview", href: "/dashboard", icon: LayoutGrid },
  { label: "Assignments", href: "/assignments", icon: FileText },
  { label: "Paper Library", href: "/library", icon: BookOpen },
  { label: "Study Chat", href: "/study-chat", icon: MessageCircle },
  { label: "Members", href: "/workspace/members", icon: Users },
];

const mobileNavigation = [
  { label: "Overview", href: "/dashboard", icon: LayoutGrid },
  { label: "Assignments", href: "/assignments", icon: FileText },
  { label: "Library", href: "/library", icon: BookOpen },
  { label: "Study Chat", href: "/study-chat", icon: MessageCircle },
  { label: "Create", href: "/assignments/new", icon: Sparkles },
];

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [profileOpen, setProfileOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const contentFirstNavigation = path === "/assignments/new" || /^\/assignments\/[^/]+$/.test(path);
  const session = useQuery({ queryKey: ["session"], queryFn: () => apiRequest<Session>("/session") });
  const activitiesList = useQuery({
    queryKey: ["activities"],
    queryFn: () => apiRequest<ActivityEvent[]>("/activities"),
    enabled: notificationsOpen,
  });
  const logout = useMutation({
    mutationFn: () => apiRequest("/auth/logout", { method: "POST" }),
    onSuccess: () => {
      useAssignmentDraft.getState().clearDraft();
      queryClient.clear();
      router.replace("/auth/login");
      router.refresh();
    },
  });
  const workspace = session.data?.workspace;
  const user = session.data?.user;
  const sectionName = sidebarNavigation.find(({ href }) => path === href)?.label
    ?? (path === "/settings" ? "Settings" : path === "/assignments/new" ? "Create assignment" : "Assignment");

  return (
    <div className="min-h-screen bg-[var(--canvas)] text-[var(--ink)] md:flex" onKeyDown={(event) => {
      if (event.key === "Escape") {
        setNotificationsOpen(false);
        setProfileOpen(false);
      }
    }}>
      <a className="sr-only z-50 rounded-lg bg-white p-3 focus:not-sr-only focus:fixed focus:left-4 focus:top-4" href="#main-content">Skip to main content</a>
      <aside className="app-navigation fixed bottom-3 left-3 top-3 z-20 hidden w-[220px] flex-col overflow-auto rounded-2xl border border-[#d9dfd6] bg-[#fbfcfa] px-4 py-6 md:flex lg:w-[248px] lg:px-5">
        <Logo className="ml-1" />
        <Button asChild className="mt-8 h-12 w-full bg-[#264438] hover:bg-[#1d392e]">
          <Link href="/assignments/new"><Sparkles size={17} /> Create Assignment</Link>
        </Button>
        <nav aria-label="Workspace navigation" className="mt-8 space-y-1">
          {sidebarNavigation.map(({ href, icon: Icon, label }) => {
            const active = path === href || (href === "/assignments" && path.startsWith("/assignments/") && path !== "/assignments/new");
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-11 items-center gap-3 rounded-lg px-3 text-sm text-[#4d6054] transition hover:bg-[#edf2eb]",
                  active && "bg-[#e0ecdf] font-semibold text-[#24462f]",
                )}
              >
                <Icon size={19} /> {label}
              </Link>
            );
          })}
        </nav>
        <Link href="/settings" aria-current={path === "/settings" ? "page" : undefined} className="mt-auto flex items-center gap-3 px-4 py-4 text-sm text-[#4d6054]">
          <Settings size={18} /> Settings
        </Link>
        <div className="flex items-center gap-3 rounded-xl bg-[#e8efe6] p-3">
          <WorkspaceAvatar name={workspace?.name} size={44} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{workspace?.name || "Workspace"}</p>
            {workspace?.city && <p className="truncate text-xs text-[#53655a]">{workspace.city}</p>}
          </div>
        </div>
      </aside>

      <div className={cn("flex min-h-screen min-w-0 flex-1 flex-col md:ml-[232px] md:pb-0 lg:ml-[260px]", contentFirstNavigation ? "pb-0" : "pb-[92px]")}>
        <header className="app-navigation m-3 flex h-[62px] shrink-0 items-center justify-between rounded-[16px] bg-white px-4 md:mr-4 md:ml-4 md:mt-4 md:px-7">
          <div className="flex items-center gap-3">
            <div className="md:hidden"><Logo compact /></div>
            <div className="hidden items-center gap-3 md:flex">
              <button onClick={() => router.back()} className="text-[#555] hover:text-[#222]" aria-label="Go back">
                <ArrowLeft size={20} />
              </button>
              <LayoutGrid size={18} className="text-[#969696]" />
              <span className="text-sm text-[#53655a]">{sectionName}</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="relative">
              <button 
                onClick={() => {
                  setNotificationsOpen(!notificationsOpen);
                  setProfileOpen(false);
                }}
                aria-label="Notifications" 
                aria-expanded={notificationsOpen}
                className="relative flex size-10 items-center justify-center rounded-full bg-[#fafafa] transition hover:bg-[#f0f0f0]"
              >
                <Bell size={21} />
                {activitiesList.data?.length ? <span className="absolute right-2 top-2 size-2 rounded-full bg-[#f45c36]" /> : null}
              </button>
              {notificationsOpen && (
                <div className="absolute right-0 top-[48px] z-30 w-[280px] rounded-[12px] bg-white p-3 shadow-surface">
                  <h3 className="mb-2 px-2 text-sm font-semibold">Notifications</h3>
                  {activitiesList.isLoading ? (
                    <div className="px-2 py-3 text-sm text-[#888]">Loading...</div>
                  ) : activitiesList.isError ? (
                    <Button size="sm" variant="secondary" onClick={() => void activitiesList.refetch()}>Retry notifications</Button>
                  ) : activitiesList.data?.length ? (
                    <div className="max-h-[300px] space-y-1 overflow-y-auto">
                      {activitiesList.data.map(activity => (
                        <div key={activity._id} className="flex items-start gap-3 rounded-[8px] p-2 text-sm hover:bg-[#f5f5f5]">
                          <WorkspaceAvatar name={activity.actorId?.name} src={activity.actorId?.avatar} size={32} className="mt-0.5 text-xs" />
                          <div className="min-w-0 flex-1">
                            <p className="text-[#333]">
                              <span className="font-semibold">{activity.actorId?.name}</span> {formatAction(activity.action)} {activity.assignmentId?.name && <span className="font-medium text-black">{activity.assignmentId.name}</span>}
                            </p>
                            <p className="mt-0.5 text-[11px] text-[#888]">{formatRelativeTime(activity.createdAt)}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="px-2 py-3 text-sm text-[#888]">No recent notifications.</div>
                  )}
                </div>
              )}
            </div>
            <button onClick={() => { setProfileOpen((open) => !open); setNotificationsOpen(false); }} className="hidden items-center gap-2 md:flex" aria-label="Account options" aria-expanded={profileOpen}>
              <WorkspaceAvatar name={user?.name} src={user?.avatar} size={36} className="text-xs" />
              <span className="text-sm font-semibold">{user?.name || "Account"}</span>
              <ChevronDown size={16} />
            </button>
            <button onClick={() => { setProfileOpen((open) => !open); setNotificationsOpen(false); }} aria-expanded={profileOpen} aria-label="Account options" className="grid size-10 place-items-center rounded-full bg-[#fafafa] md:hidden"><Menu size={22} /></button>
            {profileOpen && (
              <div className="absolute right-4 top-[66px] z-30 w-52 rounded-[8px] bg-white p-2 shadow-surface">
                <p className="truncate px-3 py-2 text-xs text-[#777]">{user?.email || "Teacher account"}</p>
                <Link onClick={() => setProfileOpen(false)} href="/settings" className="block rounded-[7px] px-3 py-2 text-sm hover:bg-[#f3f3f3]">Settings</Link>
                <Link onClick={() => setProfileOpen(false)} href="/workspace/members" className="block rounded-[7px] px-3 py-2 text-sm hover:bg-[#f3f3f3]">Members</Link>
                <button
                  className="mt-1 block w-full rounded-[7px] px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50"
                  disabled={logout.isPending}
                  onClick={() => logout.mutate()}
                >
                  {logout.isPending ? "Logging out…" : "Log out"}
                </button>
                {logout.isError && <p role="alert" className="px-3 py-2 text-xs text-red-800">{logout.error.message}</p>}
              </div>
            )}
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 px-3 pb-5 md:px-6 md:pb-8">{children}</main>
      </div>

      <nav
        aria-label="Mobile workspace navigation"
        className={cn(
          "app-navigation z-20 h-[68px] items-center justify-around rounded-2xl bg-[#263e32] text-white shadow-surface md:hidden",
          contentFirstNavigation ? "mx-3 mb-3 flex" : "fixed bottom-3 left-3 right-3 flex",
        )}
      >
        {mobileNavigation.map(({ href, icon: Icon, label }) => {
          const active = path === href || (href === "/assignments" && path.startsWith("/assignments/") && path !== "/assignments/new");
          return (
            <Link key={href} href={href} aria-current={active ? "page" : undefined} className={cn("flex min-h-11 min-w-11 flex-col items-center justify-center gap-1 rounded-lg px-1 text-[10px] text-[#d5e2d9]", active && "bg-white/10 font-semibold text-white")}>
              <Icon size={18} />
              {label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
