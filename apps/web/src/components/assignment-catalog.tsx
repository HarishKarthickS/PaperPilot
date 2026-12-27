"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowLeft, ArrowRight, BookOpen, FileText, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Badge, Button, Input } from "@veda/ui";
import { PaperSheet, PaperSkeleton } from "@/components/paper-sheet";
import { apiRequest } from "@/lib/api";

type Assignment = {
  _id: string;
  name: string;
  subject: string;
  grade: string;
  dueDate: string;
  totalQuestions: number;
  totalMarks: number;
  currentRevisionId?: string;
  status: string;
};

type AssignmentPage = { items: Assignment[]; page: number; total: number; pages: number };

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

function assessmentStatus(assignment: Assignment) {
  if (assignment.status === "failed") return { label: "Needs attention", tone: "hard" } as const;
  if (assignment.status === "completed") return { label: "Ready", tone: "easy" } as const;
  if (assignment.status === "queued") return { label: "Pending", tone: "moderate" } as const;
  return { label: "Generating", tone: "moderate" } as const;
}

export function AssignmentCatalog({ library = false }: { library?: boolean }) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const [filters, setFilters] = useState({ search: "", status: "", page: 1 });
  const [archiveTarget, setArchiveTarget] = useState<Assignment | null>(null);
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const debounce = window.setTimeout(() => {
      const search = input.trim();
      setFilters((current) => current.search === search ? current : { ...current, search, page: 1 });
    }, 250);
    return () => window.clearTimeout(debounce);
  }, [input]);

  const list = useQuery({
    queryKey: ["assignments", library, filters],
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ search: filters.search, page: String(filters.page) });
      if (filters.status) query.set("status", filters.status);
      if (library) query.set("generated", "true");
      return apiRequest<AssignmentPage>(`/assignments?${query}`, { signal });
    },
    refetchInterval: (query) => query.state.data?.items.some((item) =>
      ["queued", "processing", "generating", "parsing", "finalizing"].includes(item.status),
    ) ? 10_000 : false,
  });

  useEffect(() => {
    if (!list.data) return;
    const lastPage = Math.max(1, list.data.pages);
    if (filters.page > lastPage) setFilters((current) => ({ ...current, page: lastPage }));
  }, [list.data, filters.page]);

  const archive = useMutation({
    mutationFn: (assignment: Assignment) => apiRequest(`/assignments/${assignment._id}`, { method: "DELETE" }),
    onSuccess: async (_, assignment) => {
      dialog.current?.close();
      setNotice(`“${assignment.name}” was archived.`);
      queryClient.removeQueries({ queryKey: ["assignment", assignment._id] });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["assignments"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["study-chat-sources"] }),
      ]);
    },
  });

  function chooseArchive(assignment: Assignment) {
    archive.reset();
    setArchiveTarget(assignment);
    dialog.current?.showModal();
  }

  function clearFilters() {
    setInput("");
    setFilters({ search: "", status: "", page: 1 });
  }

  function changePage(page: number) {
    setFilters((current) => ({ ...current, page }));
  }

  const hasFilters = Boolean(filters.search || filters.status);
  const title = library ? "Paper Library" : "Assignments";

  return (
    <section className="mx-auto max-w-[1260px] py-5 md:py-8">
      <header className="workspace-heading mb-5 flex flex-wrap items-end justify-between gap-5 p-5 sm:p-8">
        <div className="min-w-0">
          <h1 className="workspace-display break-words">{title}</h1>
          <p className="mt-2 max-w-lg text-sm leading-6 text-[#dbe5df]">
            {library ? "Open your generated papers to review revisions and export student copies or answer keys." : "Create assessments and check which papers are ready to review."}
          </p>
        </div>
        <Button asChild className="bg-[#f9e2bb] text-[#23382e] hover:bg-[#ffedcb]">
          <Link href="/assignments/new"><Plus aria-hidden="true" size={18} /> Create assignment</Link>
        </Button>
      </header>

      <div className="mb-4 grid gap-4 rounded-xl border border-[#d9dfd6] bg-white p-4 sm:grid-cols-[1fr_13rem] sm:items-end">
        <label className="block min-w-0 text-xs font-semibold text-[#44564b]">
          {library ? "Search library" : "Search assignments"}
          <span className="relative mt-2 block">
            <Search aria-hidden="true" size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[#587265]" />
            <Input type="search" maxLength={120} value={input} onChange={(event) => setInput(event.target.value)} placeholder="Title, subject or class" className="rounded-lg pl-11 placeholder:text-[#68776d]" />
          </span>
        </label>
        {!library && (
          <label className="block text-xs font-semibold text-[#44564b]">
            Status
            <select className="workspace-select mt-2" value={filters.status} onChange={(event) => setFilters({ search: input.trim(), status: event.target.value, page: 1 })}>
              <option value="">All statuses</option>
              <option value="completed">Ready</option>
              <option value="active">Pending or generating</option>
              <option value="failed">Needs attention</option>
            </select>
          </label>
        )}
      </div>

      {notice && <p role="status" className="mb-4 rounded-lg bg-[#e1efe4] px-4 py-3 text-sm text-[#24462f]">{notice}</p>}
      <div aria-busy={list.isPending}>
        {list.isError ? (
          <PaperSheet className="p-6 sm:p-9">
            <h2 className="text-lg font-semibold">Couldn’t load {library ? "the library" : "assignments"}</h2>
            <p role="alert" className="mt-2 text-sm text-[#5c675f]">{list.error.message}</p>
            <Button className="mt-4" variant="secondary" onClick={() => void list.refetch()}>Try again</Button>
          </PaperSheet>
        ) : list.isPending ? (
          <PaperSkeleton label={library ? "Loading library…" : "Loading assignments…"} compact />
        ) : list.data.items.length === 0 ? (
          <PaperSheet className="p-6 sm:p-9">
            <BookOpen aria-hidden="true" className="mb-4 text-[#557163]" />
            <h2 className="text-lg font-semibold">{hasFilters ? "No matching papers" : library ? "No generated papers yet" : "No assignments yet"}</h2>
            <p className="mt-2 text-sm text-[#5c675f]">
              {hasFilters ? "Try another search or clear the filters." : library ? "Papers appear here after their first successful generation." : "Set up a question paper for your first class."}
            </p>
            {hasFilters ? (
              <Button className="mt-4" variant="secondary" onClick={clearFilters}>Clear filters</Button>
            ) : (
              <Button asChild className="mt-4" variant="secondary">
                <Link href={library ? "/assignments" : "/assignments/new"}>{library ? "View assignments" : "Create an assignment"}</Link>
              </Button>
            )}
          </PaperSheet>
        ) : (
          <>
            <p role="status" className="mb-3 text-sm font-medium text-[#43564a]">{list.data.total} {list.data.total === 1 ? "paper" : "papers"}</p>
            <div className="grid gap-3 xl:grid-cols-2">
              {list.data.items.map((assignment) => {
                const state = assessmentStatus(assignment);
                return (
                  <article key={assignment._id} className="flex min-w-0 flex-col rounded-xl border border-[#d9dfd6] bg-white p-4 sm:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-2 text-xs font-semibold text-[#526f5d]"><FileText aria-hidden="true" size={16} /> {assignment.subject} · {assignment.grade}</span>
                      <Badge tone={state.tone}>{state.label}</Badge>
                    </div>
                    <h2 className="mt-3 break-words font-serif text-2xl font-semibold leading-tight text-[#233c30]">
                      <Link className="hover:underline" href={`/assignments/${assignment._id}`}>{assignment.name}</Link>
                    </h2>
                    <p className="mb-4 mt-2 text-sm text-[#5b695f]">
                      {assignment.totalQuestions} questions · {assignment.totalMarks} marks
                    </p>
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-[#e4e9e4] pt-3 text-sm">
                      <p className="text-[#46574c]">Due <time dateTime={assignment.dueDate}>{dateFormat.format(new Date(assignment.dueDate))}</time></p>
                      <div className="flex items-center gap-1">
                        {!library && (
                          <Button type="button" variant="ghost" size="icon" aria-label={`Archive ${assignment.name}`} onClick={() => chooseArchive(assignment)}>
                            <Archive aria-hidden="true" size={17} />
                          </Button>
                        )}
                        <Button asChild variant="secondary" size="sm">
                          <Link href={`/assignments/${assignment._id}`} aria-label={`Open ${assignment.name}`}>Open <ArrowRight aria-hidden="true" size={15} /></Link>
                        </Button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
            {list.data.pages > 1 && (
              <nav aria-label="Assignment pages" className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d9dfd6] bg-white p-3">
                <Button variant="secondary" size="sm" disabled={filters.page === 1} onClick={() => changePage(filters.page - 1)}><ArrowLeft aria-hidden="true" size={16} /> Previous</Button>
                <p className="text-sm text-[#44564b]">Page {filters.page} of {list.data.pages}</p>
                <Button variant="secondary" size="sm" disabled={filters.page === list.data.pages} onClick={() => changePage(filters.page + 1)}>Next <ArrowRight aria-hidden="true" size={16} /></Button>
              </nav>
            )}
          </>
        )}
      </div>

      <dialog ref={dialog} aria-labelledby="archive-title" onCancel={(event) => {
        if (archive.isPending) event.preventDefault();
      }} className="mx-auto w-[calc(100%-2rem)] max-w-md rounded-xl p-6 text-[#23382e] shadow-surface backdrop:bg-[#13231c]/60">
        <h2 id="archive-title" className="font-serif text-2xl font-semibold">Archive assignment?</h2>
        <p className="mt-2 break-words text-sm leading-6 text-[#4d6054]">“{archiveTarget?.name}” will be removed from the active workspace and library.</p>
        {archive.isError && <p role="alert" className="mt-3 text-sm text-red-800">{archive.error.message}</p>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" autoFocus disabled={archive.isPending} onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button type="button" variant="danger" disabled={archive.isPending || !archiveTarget} onClick={() => archiveTarget && archive.mutate(archiveTarget)}>
            {archive.isPending ? "Archiving…" : "Archive"}
          </Button>
        </div>
      </dialog>
    </section>
  );
}
