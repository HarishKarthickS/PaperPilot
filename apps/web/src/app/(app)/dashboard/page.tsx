"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, BookOpen, FileQuestion, GraduationCap, Plus } from "lucide-react";
import Link from "next/link";
import { Button } from "@veda/ui";
import { PaperSheet, PaperSkeleton } from "@/components/paper-sheet";
import { apiRequest, type Session } from "@/lib/api";

type Dashboard = {
  totalGenerated: number;
  totalQuestions: number;
  averageMarks: number;
  recent: Array<{ _id: string; name: string; subject: string; updatedAt: string }>;
};

export default function DashboardPage() {
  const dashboard = useQuery({ queryKey: ["dashboard"], queryFn: () => apiRequest<Dashboard>("/dashboard") });
  const session = useQuery({ queryKey: ["session"], queryFn: () => apiRequest<Session>("/session") });
  const firstName = session.data?.user.name.trim().split(/\s+/)[0];
  const statistics = dashboard.data ? [
    { label: "Papers generated", value: dashboard.data.totalGenerated, icon: BookOpen },
    { label: "Questions planned", value: dashboard.data.totalQuestions, icon: FileQuestion },
    { label: "Average marks", value: dashboard.data.averageMarks, icon: GraduationCap },
  ] : [];

  return (
    <section className="mx-auto max-w-[1260px] py-5 md:py-8">
      <header className="workspace-heading mb-5 flex flex-wrap items-end justify-between gap-5 p-5 sm:p-8">
        <div>
          <h1 className="workspace-display">{firstName ? `Welcome, ${firstName}` : "Teacher workspace"}</h1>
          <p className="mt-2 max-w-lg text-sm leading-6 text-[#dbe5df]">Plan a new assessment or return to a paper you’ve already started.</p>
        </div>
        <Button asChild className="bg-[#f9e2bb] text-[#23382e] hover:bg-[#ffedcb]">
          <Link href="/assignments/new"><Plus aria-hidden="true" size={18} /> Create assignment</Link>
        </Button>
      </header>

      {dashboard.isError ? (
        <PaperSheet className="p-6 sm:p-9">
          <h2 className="text-lg font-semibold">Couldn’t load the workspace overview</h2>
          <p role="alert" className="mt-2 text-sm text-[#5c675f]">{dashboard.error.message}</p>
          <Button className="mt-4" variant="secondary" onClick={() => void dashboard.refetch()}>Try again</Button>
        </PaperSheet>
      ) : dashboard.isPending ? (
        <PaperSkeleton label="Loading workspace overview…" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {statistics.map(({ label, value, icon: Icon }) => (
              <div key={label} className="rounded-xl border border-[#d9dfd6] bg-white p-5">
                <div className="mb-3 flex items-center gap-2 text-sm text-[#4d6054]"><Icon aria-hidden="true" size={18} />{label}</div>
                <p className="font-serif text-4xl font-semibold text-[#233c30]">{new Intl.NumberFormat().format(value)}</p>
              </div>
            ))}
          </div>
          <PaperSheet className="mt-5 p-5 sm:p-7">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2e9e3] pb-4">
              <h2 className="font-serif text-2xl font-semibold text-[#233c30]">Recent assignments</h2>
              <Button asChild variant="secondary" size="sm">
                <Link href="/assignments">View all <ArrowRight aria-hidden="true" size={15} /></Link>
              </Button>
            </div>
            {dashboard.data.recent.length === 0 ? (
              <div className="py-8 text-sm leading-6 text-[#4d6054]">
                <p>There are no assignments in this workspace yet.</p>
                <Link href="/assignments/new" className="mt-2 inline-block font-semibold text-[#275a3e] underline underline-offset-2">Create your first assignment</Link>
              </div>
            ) : (
              <ul className="divide-y divide-[#e2e9e3]">
                {dashboard.data.recent.map((item) => (
                  <li key={item._id}>
                    <Link href={`/assignments/${item._id}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-4 hover:underline">
                      <div className="min-w-0">
                        <p className="break-words font-semibold">{item.name}</p>
                        <p className="text-sm text-[#4d6054]">{item.subject}</p>
                      </div>
                      <time className="text-sm text-[#4d6054]" dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleDateString()}</time>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </PaperSheet>
        </>
      )}
    </section>
  );
}
