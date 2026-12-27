"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GenerationSocketPayload } from "@veda/contracts";
import { AlertTriangle, ArrowLeft, Files, RefreshCw, Share2, SlidersHorizontal, Sparkles } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { Badge, Button } from "@veda/ui";
import { GenerationBanner } from "@/components/generation-banner";
import { PaperExports } from "@/components/paper-exports";
import { PaperSheet, PaperSkeleton } from "@/components/paper-sheet";
import { PaperView, type Section } from "@/components/paper-view";
import { apiRequest, apiUrl, type Session } from "@/lib/api";
import { generationDisplayState, isActiveGeneration, type LatestRun } from "@/lib/generation-state";

type AssignmentDetail = {
  assignment: {
    _id: string;
    name: string;
    subject: string;
    grade: string;
    timeLimit: number;
    totalMarks: number;
    status: string;
    sourceDocumentId?: string;
  };
  revision: null | { _id: string; version: number; sections: Section[] };
  latestRun: LatestRun | null;
};

export default function AssessmentPaperPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [showAnswers, setShowAnswers] = useState(false);
  const [liveRun, setLiveRun] = useState<LatestRun | null>(null);
  const [shareFeedback, setShareFeedback] = useState("");
  const detail = useQuery({
    queryKey: ["assignment", id],
    queryFn: ({ signal }) => apiRequest<AssignmentDetail>(`/assignments/${id}`, { signal }),
    refetchInterval: (query) => isActiveGeneration(query.state.data?.latestRun?.status) ? 4000 : false,
  });
  const session = useQuery({ queryKey: ["session"], queryFn: () => apiRequest<Session>("/session") });
  const assignment = detail.data?.assignment;
  const revision = detail.data?.revision;
  const source = useQuery({
    queryKey: ["assignment-source", id],
    queryFn: ({ signal }) => apiRequest<{ fileName: string; extractionStatus: string; storageStatus?: string } | null>(`/assignments/${id}/source`, { signal }),
    enabled: Boolean(assignment?.sourceDocumentId),
    refetchInterval: (query) => query.state.data?.storageStatus !== "missing" && ["queued", "processing"].includes(query.state.data?.extractionStatus ?? "") ? 4000 : false,
  });
  const action = useMutation({
    mutationFn: (request: { path: string; body?: unknown }) =>
      apiRequest(request.path, { method: "POST", body: request.body ? JSON.stringify(request.body) : undefined }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["assignment", id] }),
        queryClient.invalidateQueries({ queryKey: ["assignments"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      ]);
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: ["assignment", id] }),
  });
  const duplicate = useMutation({
    mutationFn: () => apiRequest<{ _id: string }>(`/assignments/${id}/duplicate`, { method: "POST" }),
    onSuccess: (copy) => {
      void queryClient.invalidateQueries({ queryKey: ["assignments"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      router.push(`/assignments/${copy._id}`);
    },
  });

  useEffect(() => {
    setLiveRun(detail.data?.latestRun ?? null);
  }, [detail.data?.latestRun]);

  useEffect(() => {
    if (!id) return;
    const socket = io(apiUrl, { withCredentials: true, transports: ["websocket", "polling"] });
    const applyEvent = (payload: GenerationSocketPayload) => {
      if (payload.assignmentId !== id) return;
      setLiveRun(payload);
      if (payload.status === "completed" || payload.status === "failed") {
        void queryClient.invalidateQueries({ queryKey: ["assignment", id] });
        void queryClient.invalidateQueries({ queryKey: ["assignments"] });
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      }
    };
    socket.on("connect", () => socket.emit("watch_assignment", id));
    socket.on("generation_started", applyEvent);
    socket.on("generation_progress", applyEvent);
    socket.on("section_generated", applyEvent);
    socket.on("generation_completed", applyEvent);
    socket.on("generation_failed", applyEvent);
    return () => {
      socket.emit("unwatch_assignment", id);
      socket.disconnect();
    };
  }, [id, queryClient]);

  const latestRun = liveRun ?? detail.data?.latestRun;
  const runState = generationDisplayState({
    assignmentStatus: assignment?.status === "queued" && !latestRun ? undefined : assignment?.status,
    generated: Boolean(revision),
    latestRun,
  });
  const currentlyGenerating = action.isPending || runState.active;
  const isFailed = runState.failed && !currentlyGenerating;
  const school = session.data?.workspace.name ?? "Question paper";
  const waitingForSource = Boolean(assignment?.sourceDocumentId && !revision && source.data?.extractionStatus !== "completed");
  const sourceUnavailable = source.data?.storageStatus === "missing";
  const sourceFailed = source.data?.extractionStatus === "failed" || (sourceUnavailable && source.data?.extractionStatus !== "completed");
  const sourceMissing = source.isSuccess && !source.data;
  const canGenerate = !currentlyGenerating && !waitingForSource;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setShareFeedback("Link copied. Workspace access is required to open it.");
    } catch {
      setShareFeedback("Couldn’t copy the link. You can copy the address from your browser.");
    }
  }

  return (
    <section className="mx-auto max-w-[1240px] py-3 md:py-5">
      <Link className="mb-4 inline-flex items-center gap-2 rounded text-sm font-semibold text-[#345340] hover:underline" href="/assignments">
        <ArrowLeft aria-hidden="true" size={17} /> Assignments
      </Link>
      {assignment && (
        <header className="workspace-heading paper-toolbar flex flex-wrap items-end justify-between gap-4 p-5 sm:p-7">
          <div className="min-w-0">
            <h1 className="workspace-display break-words">{assignment.name}</h1>
            <p className="mt-2 text-sm text-[#dbe5df]">{assignment.subject} · {assignment.grade} · {assignment.timeLimit} min · {assignment.totalMarks} marks</p>
          </div>
          {revision && <Badge className="bg-[#e7efe5] text-[#24462f]">Revision {revision.version}</Badge>}
        </header>
      )}
      {runState.active && (
        <div className="mt-4">
          <GenerationBanner message={runState.message} progress={runState.progress} complete={false} />
        </div>
      )}
      {(action.isError || duplicate.isError) && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-4 text-sm text-red-800">{action.error?.message || duplicate.error?.message}</p>}
      {detail.isError && (
        <PaperSheet className="mt-4 p-5 sm:p-8">
          <h2 className="font-serif text-xl font-semibold">Couldn’t load the assessment</h2>
          <p role="alert" className="mt-2 text-sm text-[#4d6054]">{detail.error.message}</p>
          <Button className="mt-4" variant="secondary" onClick={() => void detail.refetch()}><RefreshCw aria-hidden="true" size={16} /> Try again</Button>
        </PaperSheet>
      )}
      {detail.isPending && <div className="mt-4"><PaperSkeleton label="Loading assessment…" /></div>}
      {sourceUnavailable && <p role="status" className="mt-4 rounded-lg border border-[#f0cdbb] bg-[#fff4e8] p-4 text-sm text-[#7d3c25]">The original study material is unavailable in file storage. Saved extracted text and assessment revisions are preserved.{source.data?.extractionStatus !== "completed" && " A new upload is needed to read this material."}</p>}
      {revision && assignment ? (
        <>
          {isFailed && (
            <p role="status" className="mt-4 rounded-lg border border-[#f0cdbb] bg-[#fff4e8] p-4 text-sm text-[#7d3c25]">
              The latest generation failed. Revision {revision.version} is still available. {runState.userError}
            </p>
          )}
          <div className="paper-toolbar mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-[#d9dfd6] bg-white p-3">
            <Button variant="secondary" aria-pressed={showAnswers} onClick={() => setShowAnswers((current) => !current)}>
              {showAnswers ? "Hide" : "Show"} answer key
            </Button>
            <Button disabled={currentlyGenerating} variant="ghost" onClick={() => action.mutate({ path: `/assignments/${id}/rebalance` })}>
              <SlidersHorizontal aria-hidden="true" size={16} /> Rebalance
            </Button>
            <Button variant="ghost" onClick={() => void copyLink()}><Share2 aria-hidden="true" size={16} /> Copy workspace link</Button>
            <Button disabled={currentlyGenerating || duplicate.isPending} variant="ghost" onClick={() => duplicate.mutate()}>
              <Files aria-hidden="true" size={16} /> {duplicate.isPending ? "Duplicating…" : "Duplicate setup"}
            </Button>
            {shareFeedback && <p role="status" className="basis-full px-2 text-sm text-[#4d6054]">{shareFeedback}</p>}
          </div>
          <PaperExports assignmentId={id} revisionId={revision._id} />
          <PaperView
            assignment={{ ...assignment, school }}
            sections={revision.sections}
            showAnswers={showAnswers}
            disabled={currentlyGenerating}
            onRegenerateQuestion={(questionId) => action.mutate({ path: `/assignments/${id}/regenerate-question/${questionId}` })}
            onRegenerateSection={(sectionId) => action.mutate({ path: `/assignments/${id}/regenerate-section/${sectionId}` })}
            onSaveSections={(sections) => action.mutate({ path: `/assignments/${id}/manual-revision`, body: { sections } })}
          />
        </>
      ) : assignment && !runState.active && (
        <PaperSheet className="mt-4 p-5 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-xl">
              <h2 className="flex items-center gap-2 font-serif text-xl font-semibold">
                {isFailed || sourceFailed || sourceMissing ? <AlertTriangle aria-hidden="true" size={20} className="text-[#a45e37]" /> : null}
                {sourceFailed || sourceMissing ? "Study material couldn’t be read" : isFailed ? "Generation failed" : waitingForSource ? "Checking study material" : "Ready to generate"}
              </h2>
              <p role="status" className="mt-2 text-sm leading-6 text-[#4d6054]">
                {sourceFailed || sourceMissing
                  ? "Start a new assignment with a text-based PDF, DOCX or TXT file."
                  : source.isError
                    ? source.error.message
                    : waitingForSource
                      ? "Your assignment is saved. Generate the paper once study material has been analyzed."
                      : runState.userError || "Your assignment settings are saved. Generate the first revision when you’re ready."}
              </p>
            </div>
            {sourceFailed || sourceMissing ? (
              <Button asChild variant="secondary"><Link href="/assignments/new">Create assignment</Link></Button>
            ) : source.isError ? (
              <Button variant="secondary" onClick={() => void source.refetch()}>Retry material check</Button>
            ) : (
              <Button disabled={!canGenerate} onClick={() => action.mutate({ path: `/assignments/${id}/generate` })}>
                <Sparkles aria-hidden="true" size={16} /> {action.isPending ? "Starting…" : isFailed ? "Retry generation" : "Generate paper"}
              </Button>
            )}
          </div>
        </PaperSheet>
      )}
    </section>
  );
}
