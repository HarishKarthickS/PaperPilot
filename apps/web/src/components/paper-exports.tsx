"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, ExternalLink } from "lucide-react";
import { useState } from "react";
import { Badge, Button } from "@veda/ui";
import { apiRequest } from "@/lib/api";

type Variant = "student" | "teacher";
type PdfExport = { _id: string; revisionId: string; template: string; variant: Variant; status: "queued" | "processing" | "completed" | "failed" };
const pdfVariants = [
  { value: "student", title: "Student paper", description: "Questions and instructions" },
  { value: "teacher", title: "Teacher answer key", description: "Questions and answers" },
] as const;

export function PaperExports({ assignmentId, revisionId }: { assignmentId: string; revisionId: string }) {
  const [variant, setVariant] = useState<Variant>("student");
  const queryClient = useQueryClient();
  const path = `/assignments/${assignmentId}/exports`;
  const key = ["pdf-exports", assignmentId];
  const exports = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => apiRequest<PdfExport[]>(path, { signal }),
    refetchInterval: (query) => query.state.data?.some((item) =>
      item.revisionId === revisionId && ["queued", "processing"].includes(item.status),
    ) ? 3000 : false,
  });
  const artifact = exports.data?.find((item) =>
    item.revisionId === revisionId && item.variant === variant && item.template === "modern",
  );
  const request = useMutation({
    mutationFn: (selected: Variant) => apiRequest<PdfExport>(path, {
      method: "POST",
      body: JSON.stringify({ variant: selected, template: "modern" }),
    }),
    onSuccess: (created) => {
      queryClient.setQueryData<PdfExport[]>(key, (current) =>
        [created, ...(current ?? []).filter((item) => item._id !== created._id)],
      );
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: key }),
  });
  const signedLink = useQuery({
    queryKey: ["pdf-download", assignmentId, artifact?._id],
    queryFn: ({ signal }) => apiRequest<{ ufsUrl: string }>(`${path}/${artifact?._id}/access`, { signal }),
    enabled: artifact?.status === "completed",
    staleTime: 4 * 60_000,
    refetchInterval: artifact?.status === "completed" ? 4 * 60_000 : false,
    gcTime: 0,
  });

  const preparing = request.isPending || artifact?.status === "queued" || artifact?.status === "processing";
  const selection = pdfVariants.find((item) => item.value === variant)!;

  return (
    <section aria-labelledby="export-heading" className="paper-toolbar mt-4 rounded-xl border border-[#d9dfd6] bg-white p-4 sm:p-5">
      <h2 id="export-heading" className="font-serif text-xl font-semibold text-[#283f32]">Export this revision</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <label className="block max-w-md text-xs font-semibold text-[#4d6054]">
          PDF version
          <select className="workspace-select mt-2" value={variant} disabled={request.isPending} onChange={(event) => {
            setVariant(event.target.value === "teacher" ? "teacher" : "student");
            request.reset();
          }}>
            {pdfVariants.map((item) => <option value={item.value} key={item.value}>{item.title}</option>)}
          </select>
          <span className="mt-1 block font-normal">{selection.description}</span>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {exports.isError ? (
            <Button variant="secondary" onClick={() => void exports.refetch()}>Reload export status</Button>
          ) : artifact?.status === "completed" ? (
            signedLink.isError ? (
              <Button variant="secondary" onClick={() => void signedLink.refetch()}>Refresh PDF link</Button>
            ) : signedLink.data ? (
              <Button asChild>
                <a href={signedLink.data.ufsUrl} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" size={16} /> Open PDF</a>
              </Button>
            ) : <Badge>Getting PDF link…</Badge>
          ) : (
            <Button disabled={preparing || exports.isPending} onClick={() => request.mutate(variant)}>
              <Download aria-hidden="true" size={16} /> {preparing ? "Preparing PDF…" : artifact?.status === "failed" ? "Retry PDF export" : "Prepare PDF"}
            </Button>
          )}
        </div>
      </div>
      {(request.isError || exports.isError || signedLink.isError || artifact?.status === "failed") && (
        <p role="alert" className="mt-3 text-sm text-red-800">
          {request.error?.message || exports.error?.message || signedLink.error?.message || "The PDF could not be prepared. Try exporting it again."}
        </p>
      )}
      {preparing && <p role="status" className="mt-2 text-sm text-[#4d6054]">The export will appear here when it’s ready.</p>}
    </section>
  );
}
