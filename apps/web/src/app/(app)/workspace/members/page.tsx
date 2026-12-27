"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Copy, Plus, ShieldCheck, UserRound } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Input, Label } from "@veda/ui";
import { PaperSheet } from "@/components/paper-sheet";
import { apiRequest, type Session } from "@/lib/api";

type Member = { id: string; role: "ADMIN" | "TEACHER"; user: { name: string; email: string } };

export default function MembersPage() {
  const [email, setEmail] = useState("");
  const [createdInvite, setCreatedInvite] = useState<{ url: string; expiresAt: string } | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const session = useQuery({ queryKey: ["session"], queryFn: () => apiRequest<Session>("/session") });
  const members = useQuery({ queryKey: ["members"], queryFn: () => apiRequest<Member[]>("/members") });
  const invite = useMutation({
    mutationFn: () => apiRequest<{ token: string; expiresAt: string }>("/invites", { method: "POST", body: JSON.stringify({ email: email.trim() || undefined, role: "TEACHER" }) }),
    onSuccess: ({ token, expiresAt }) => setCreatedInvite({ url: `${window.location.origin}/invite/${token}`, expiresAt }),
  });

  async function copyInvite() {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(createdInvite.url);
      setCopyStatus("Invite link copied.");
    } catch {
      setCopyStatus("Select the invite link and copy it manually.");
    }
  }

  return (
    <section className="mx-auto max-w-[980px] py-7">
      <header className="workspace-heading p-5 sm:p-8">
        <h1 className="workspace-display">School workspace</h1>
        {session.data?.workspace.name && <p className="mt-2 text-sm text-[#dbe5df]">{session.data.workspace.name}</p>}
      </header>
      {session.isError && <p role="alert" className="mt-4 text-sm text-red-800">Couldn’t check workspace permissions. <button type="button" className="underline underline-offset-2" onClick={() => void session.refetch()}>Retry</button></p>}
      {session.data?.role === "ADMIN" && (
        <PaperSheet className="mt-7 p-5 md:p-7">
          <h2 className="mb-5 flex items-center gap-2 font-serif text-xl font-semibold"><Plus aria-hidden="true" size={19} /> Invite a teacher</h2>
          <form className="flex flex-col gap-3 sm:flex-row" onSubmit={(event) => {
            event.preventDefault();
            setCopyStatus("");
            invite.mutate();
          }}>
            <div className="flex-1">
              <Label htmlFor="invite-email">Teacher email (optional)</Label>
              <Input id="invite-email" type="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="teacher@school.edu" />
            </div>
            <Button type="submit" className="mt-auto" disabled={invite.isPending}>{invite.isPending ? "Creating…" : "Create invite link"}</Button>
          </form>
          {invite.isError && <p role="alert" className="mt-3 text-sm text-red-800">{invite.error.message}</p>}
          {createdInvite && (
            <div className="mt-5 rounded-lg bg-[#edf2eb] p-3">
              <Label htmlFor="generated-invite">Invite link</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input id="generated-invite" className="min-w-0 flex-1 rounded-lg" value={createdInvite.url} readOnly onFocus={(event) => event.currentTarget.select()} />
                <Button variant="secondary" size="sm" onClick={() => void copyInvite()}>
                  <Copy aria-hidden="true" size={14} /> Copy
                </Button>
              </div>
              <p className="mt-2 text-sm text-[#4d6054]">Expires {new Date(createdInvite.expiresAt).toLocaleString()}.</p>
              {copyStatus && <p role="status" className="mt-2 text-sm text-[#4d6054]">{copyStatus}</p>}
            </div>
          )}
        </PaperSheet>
      )}
      <PaperSheet className="mt-5 p-5 md:p-7">
        <h2 className="mb-5 font-serif text-xl font-semibold">Members</h2>
        {members.isError ? (
          <>
            <p role="alert" className="text-sm text-red-800">{members.error.message}</p>
            <Button className="mt-3" variant="secondary" onClick={() => void members.refetch()}>Reload members</Button>
          </>
        ) : members.isLoading ? (
          <div className="space-y-3 py-2" aria-busy="true" aria-label="Loading members">
            <div className="h-12 bg-[#f0f0f0]" />
            <div className="h-12 bg-[#f0f0f0]" />
            <div className="h-12 bg-[#f3f3f3]" />
          </div>
        ) : !members.data?.length ? (
          <p className="py-8 text-center text-sm leading-7 text-[#4d6054]">No members to display.</p>
        ) : (
        <div className="divide-y divide-[#ececec]">
          {(members.data || []).map((member) => (
            <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#f4f4f4]"><UserRound aria-hidden="true" size={19} /></div>
                <div className="min-w-0"><p className="break-words font-semibold">{member.user.name}</p><p className="break-all text-sm text-[#4d6054]">{member.user.email}</p></div>
              </div>
              <Badge tone={member.role === "ADMIN" ? "orange" : "default"}>
                {member.role === "ADMIN" && <ShieldCheck className="mr-1" size={13} />}
                {member.role}
              </Badge>
            </div>
          ))}
        </div>
        )}
      </PaperSheet>
    </section>
  );
}
