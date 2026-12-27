"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  bloomLevelSchema,
  createAssignmentSchema,
  difficultyPreferenceSchema,
  questionTypeSchema,
} from "@veda/contracts";
import { Badge, Button, Input, Label, Textarea, cn } from "@veda/ui";
import { Check, CloudUpload, FileText, Mic, Plus, X, ArrowLeft, ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { NumberStepper } from "@/components/number-stepper";
import { apiRequest } from "@/lib/api";
import { uploadStudyMaterialFile, validateStudyMaterial } from "@/lib/source-upload";
import { defaultAssignment, useAssignmentDraft } from "@/store/assignment-draft";

function endOfDay(date: string) {
  return new Date(`${date}T23:59:59`);
}

function draftDueDate(value: string) {
  if (!value.includes("T")) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

const formSchema = createAssignmentSchema.omit({ dueDate: true }).extend({
  dueDate: z.string().min(1, "Choose a due date.").refine(
    (value) => endOfDay(value).getTime() > Date.now(),
    "Choose a due date in the future.",
  ),
});
type AssignmentForm = z.infer<typeof formSchema>;
type BackgroundUpload = {
  sourceDraftId: string;
  fileName: string;
  fileSize: number;
  status: "uploading" | "uploaded" | "failed";
};

function localQuestionTotals(groups: AssignmentForm["questionGroups"]) {
  return (groups || []).reduce(
    (total, group) => {
      const count = Number(group?.count || 0);
      const marks = Number(group?.marks || 0);
      return {
        questions: total.questions + count,
        marks: total.marks + count * marks,
      };
    },
    { questions: 0, marks: 0 }
  );
}

export default function CreateAssignmentPage() {
  const router = useRouter();
  const uploadInput = useRef<HTMLInputElement>(null);
  const savedDraft = useAssignmentDraft((state) => state.draft);
  const setDraft = useAssignmentDraft((state) => state.setDraft);
  const clearDraft = useAssignmentDraft((state) => state.clearDraft);
  const [step, setStep] = useState(1);
  const [materialUpload, setMaterialUpload] = useState<BackgroundUpload | null>(null);
  const [submitError, setSubmitError] = useState("");
  const [activity, setActivity] = useState("");
  const [createdId, setCreatedId] = useState("");
  const uploadController = useRef<AbortController | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const selectedMaterial = useRef<{ file: File; sourceDraftId: string } | null>(null);
  const [dictationError, setDictationError] = useState("");
  const recognitionRef = useRef<any>(null);
  const [isRecording, setIsRecording] = useState(false);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(step);

  useEffect(() => {
    return () => {
      uploadController.current?.abort();
      uploadController.current = null;
      const recognition = recognitionRef.current;
      if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        recognition.abort();
      }
    };
  }, []);

  useEffect(() => {
    if (previousStep.current !== step) stepHeading.current?.focus();
    previousStep.current = step;
  }, [step]);

  const toggleRecording = () => {
    setDictationError("");
    if (isRecording) {
      recognitionRef.current?.stop();
      setIsRecording(false);
      return;
    }

    // @ts-ignore
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setDictationError("Dictation is unavailable in this browser. You can type the instructions below.");
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";

    recognition.onresult = (event: any) => {
      let finalTranscript = "";
      for (let i = event.resultIndex; i < event.results.length; ++i) {
        if (event.results[i].isFinal) {
          finalTranscript += event.results[i][0].transcript;
        }
      }
      
      if (finalTranscript) {
        const currentText = form.getValues("instructions") || "";
        const space = currentText && !currentText.endsWith(" ") ? " " : "";
        form.setValue("instructions", (currentText + space + finalTranscript.trim()).slice(0, 1200), { shouldDirty: true, shouldValidate: true });
      }
    };

    recognition.onerror = (event: any) => {
      setDictationError(event.error === "no-speech" ? "No speech was detected. Try again or type the instructions." : "Dictation could not continue. Check microphone access or type the instructions.");
      setIsRecording(false);
    };

    recognition.onend = () => {
      setIsRecording(false);
    };

    try {
      recognition.start();
      recognitionRef.current = recognition;
      setIsRecording(true);
    } catch {
      setDictationError("The microphone could not start. You can type the instructions.");
      setIsRecording(false);
    }
  };
  const form = useForm<z.input<typeof formSchema>, unknown, AssignmentForm>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      ...defaultAssignment,
      ...savedDraft,
      dueDate: draftDueDate(savedDraft.dueDate),
      difficultyPreference: difficultyPreferenceSchema.catch(defaultAssignment.difficultyPreference).parse(savedDraft.difficultyPreference?.toLowerCase()),
    },
  });
  const rows = useFieldArray({ control: form.control, name: "questionGroups" });
  const watchedRows = useWatch({
    control: form.control,
    name: "questionGroups",
  });
  const totals = localQuestionTotals(watchedRows || defaultAssignment.questionGroups);

  async function uploadStudyMaterial(file: File) {
    if (uploadController.current) return;
    setSubmitError("");
    try { validateStudyMaterial(file); } catch (problem) {
      setSubmitError(problem instanceof Error ? problem.message : "Choose a readable study material file.");
      return;
    }
    const selection = selectedMaterial.current?.file === file
      ? selectedMaterial.current
      : { file, sourceDraftId: crypto.randomUUID() };
    selectedMaterial.current = selection;
    const { sourceDraftId } = selection;
    const controller = new AbortController();
    uploadController.current = controller;
    setUploadProgress(0);
    const timeout = window.setTimeout(() => controller.abort(new Error("Upload timed out. Retry the upload to continue.")), 120_000);
    setMaterialUpload({
      sourceDraftId,
      fileName: file.name,
      fileSize: file.size,
      status: "uploading",
    });

    try {
      const result = await uploadStudyMaterialFile(file, sourceDraftId, controller.signal, setUploadProgress);
      if (result.extractionStatus === "failed") throw new Error("Couldn’t read this material. Retry the upload or replace it with a text-based file.");
      if (uploadController.current !== controller) return;
      setMaterialUpload({
        sourceDraftId,
        fileName: file.name,
        fileSize: file.size,
        status: "uploaded",
      });

    } catch (problem) {
      if (uploadController.current !== controller) return;
      setMaterialUpload({
        sourceDraftId,
        fileName: file.name,
        fileSize: file.size,
        status: "failed",
      });

      setSubmitError(
        controller.signal.aborted && controller.signal.reason instanceof Error
          ? controller.signal.reason.message
          : problem instanceof Error
          ? problem.message
          : "Study material could not be uploaded."
      );
    } finally {
      window.clearTimeout(timeout);
      if (uploadController.current === controller) uploadController.current = null;
    }
  }

  function saveAndContinue() {
    form.trigger(["dueDate", "questionGroups", "instructions"], { shouldFocus: true }).then((valid) => {
      if (!valid) return;
      const values = form.getValues();
      recognitionRef.current?.stop();
      setDraft({ ...values, instructions: values.instructions ?? "" });
      setStep(2);
    });
  }

  async function waitForExtraction(assignmentId: string) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const source = await apiRequest<{ extractionStatus: string } | null>(`/assignments/${assignmentId}/source`);
      if (!source || source.extractionStatus === "completed") return;
      if (source.extractionStatus === "failed") throw new Error("We could not read the uploaded material.");
      setActivity("Analyzing uploaded material");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error("Material analysis is taking longer than expected. Try generating again from the assessment page.");
  }

  const submit = form.handleSubmit(async (values) => {
    if (createdId) return;
    if (materialUpload?.status === "uploading") {
      setSubmitError("Please wait for the study material to finish uploading before submitting.");
      return;
    }
    if (materialUpload?.status === "failed") {
      setSubmitError("Return to assignment details and replace or remove the failed upload.");
      return;
    }

    setSubmitError("");
    let created: { _id: string };
    try {
      setActivity("Creating assessment");
      created = await apiRequest<{ _id: string }>("/assignments", {
        method: "POST",
        body: JSON.stringify({
          ...values,
          dueDate: endOfDay(values.dueDate).toISOString(),
          sourceDraftId: materialUpload?.status === "uploaded" ? materialUpload.sourceDraftId : undefined,
        }),
      });
    } catch (problem) {
      setActivity("");
      setSubmitError(problem instanceof Error ? problem.message : "Assessment could not be created.");
      return;
    }

    setCreatedId(created._id);
    clearDraft();
    const detailPath = `/assignments/${created._id}`;
    try {
      if (materialUpload?.status === "uploaded") {
        setActivity("Analyzing uploaded material");
        await waitForExtraction(created._id);
      }
      setActivity("Queueing AI generation");
      await apiRequest(`/assignments/${created._id}/generate`, { method: "POST" });
      router.replace(detailPath);
    } catch {
      router.replace(detailPath);
    }
  });

  return (
    <section className="mx-auto max-w-[1040px] pb-8 pt-4 md:pt-7">
      <div className="workspace-heading mb-5 p-5 sm:p-8">
        <div>
          <h1 className="workspace-display">Create Assignment</h1>
          <p className="mt-2 text-sm leading-6 text-[#dbe5df]">Set the question mix, then choose how to generate the paper.</p>
        </div>
      </div>
      <ol aria-label="Assignment setup steps" className="mb-5 grid grid-cols-2 gap-3 text-sm font-semibold">
        <li aria-current={step === 1 ? "step" : undefined} className={cn("rounded-lg border border-[#d9dfd6] p-3", step === 1 ? "bg-[#dcebdd] text-[#24462f]" : "bg-white text-[#53655a]")}>1. Paper structure</li>
        <li aria-current={step === 2 ? "step" : undefined} className={cn("rounded-lg border border-[#d9dfd6] p-3", step === 2 ? "bg-[#dcebdd] text-[#24462f]" : "bg-white text-[#53655a]")}>2. Generation settings</li>
      </ol>

      <form noValidate onSubmit={step === 1 ? (event) => { event.preventDefault(); saveAndContinue(); } : submit}>
        {step === 1 ? (
          <div className="paper-sheet p-5 md:p-8">
            <h2 tabIndex={-1} ref={stepHeading} className="mb-5 font-serif text-2xl font-semibold">Assignment Details</h2>
            <input
              ref={uploadInput}
              hidden
              type="file"
              aria-label="Study material"
              accept=".pdf,application/pdf,.txt,text/plain,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void uploadStudyMaterial(file);
              }}
            />
            <button
              type="button"
              disabled={materialUpload?.status === "uploading"}
              onClick={() => uploadInput.current?.click()}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const file = event.dataTransfer.files[0];
                if (file) void uploadStudyMaterial(file);
              }}
              className="flex min-h-[148px] w-full flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#bacbbf] bg-[#f7faf5] p-5 text-center text-[#2c4938]"
            >
              <CloudUpload className="mb-5" size={27} />
              {materialUpload ? (
                <>
                  <span className="flex max-w-full items-center gap-2 font-semibold"><FileText aria-hidden="true" size={18} className="shrink-0" /> <span className="break-all">{materialUpload.fileName}</span></span>
                  <span className="mt-2 text-sm text-[#4d6054]">
                    {(materialUpload.fileSize / 1024 / 1024).toFixed(2)} MB · {materialUpload.status === "uploading" ? uploadProgress >= 100 ? "Saving material…" : `Uploading ${uploadProgress}%` : materialUpload.status === "uploaded" ? "Attached · choose to replace" : "Upload failed · retry or choose to replace"}
                  </span>
                </>
              ) : (
                <>
                  <span className="font-semibold">Add optional study material</span>
                  <span className="mt-2 text-sm text-[#4d6054]">Choose or drop a text-based PDF or DOCX up to 10 MB, or TXT up to 2 MB.</span>
                </>
              )}
            </button>
            {materialUpload?.status === "uploading" && <>
              <p role="status" className="mt-2 text-sm text-[#4d6054]">{uploadProgress >= 100 ? "Saving material…" : `Uploading ${uploadProgress}%.`} You can fill in the paper details while the file uploads.</p>
              <Button type="button" variant="ghost" size="sm" onClick={() => uploadController.current?.abort(new Error("Upload cancelled. Retry or remove the material to continue."))}>Cancel upload</Button>
            </>}
            {materialUpload?.status === "failed" && <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={() => { if (selectedMaterial.current) void uploadStudyMaterial(selectedMaterial.current.file); }}>Retry upload</Button>}
            {materialUpload && materialUpload.status !== "uploading" && (
              <Button type="button" variant="ghost" size="sm" className="mt-2" onClick={() => { selectedMaterial.current = null; setMaterialUpload(null); setSubmitError(""); }}>Remove material</Button>
            )}
            <div className="my-6">
              <Label htmlFor="dueDate">Due Date</Label>
              <Input id="dueDate" type="date" className="rounded-lg" aria-invalid={Boolean(form.formState.errors.dueDate)} aria-describedby={form.formState.errors.dueDate ? "due-date-error" : undefined} {...form.register("dueDate")} />
              {form.formState.errors.dueDate && <p id="due-date-error" className="mt-1 text-sm text-red-800">{form.formState.errors.dueDate.message}</p>}
            </div>
            <h3 className="mb-2 text-sm font-semibold">Question groups</h3>
            {/* Desktop column headers */}
            <div className="mb-2 hidden items-center gap-3 px-3 md:grid md:grid-cols-[1fr_116px_116px_30px]">
              <span />
              <span className="text-center text-xs text-[#777]">No. of Questions</span>
              <span className="text-center text-xs text-[#777]">Marks</span>
              <span />
            </div>
            <div className="space-y-3">
              {rows.fields.map((row, index) => (
                <div key={row.id} className="grid gap-3 rounded-[4px] border border-[#ececec] bg-[#fafafa] p-3 md:grid-cols-[1fr_116px_116px_30px] md:items-center">
                  <div className="flex items-center gap-2">
                    <div className="relative w-full flex-1">
                      <select className="workspace-select" aria-label={`Question type for group ${index + 1}`} {...form.register(`questionGroups.${index}.type`)}>
                        {questionTypeSchema.options.map((type) => <option key={type} value={type}>{type}</option>)}
                      </select>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove question group ${index + 1}`}
                      disabled={rows.fields.length === 1}
                      onClick={() => rows.remove(index)}
                      className="flex size-7 shrink-0 items-center justify-center rounded-full text-[#999] hover:bg-[#f0f0f0] hover:text-[#555] md:hidden"
                    >
                      <X size={16} />
                    </button>
                  </div>
                  <Controller control={form.control} name={`questionGroups.${index}.count`} render={({ field }) => (
                    <NumberStepper label="Questions" maximum={50} value={field.value} onChange={field.onChange} />
                  )} />
                  <Controller control={form.control} name={`questionGroups.${index}.marks`} render={({ field }) => (
                    <NumberStepper label="Marks per question" maximum={100} value={field.value} onChange={field.onChange} />
                  )} />
                  <button
                    type="button"
                    aria-label={`Remove question group ${index + 1}`}
                    disabled={rows.fields.length === 1}
                    onClick={() => rows.remove(index)}
                    className="hidden size-7 items-center justify-center rounded-full text-[#999] hover:bg-[#f0f0f0] hover:text-[#555] md:flex"
                  >
                    <X size={16} />
                  </button>
                </div>
              ))}
            </div>
            <div className="mt-5 flex flex-col justify-between gap-4 sm:flex-row">
              <Button type="button" variant="secondary" disabled={rows.fields.length >= 12} onClick={() => rows.append({ type: "Long Answer Questions", count: 1, marks: 5 })}>
                <Plus aria-hidden="true" size={18} /> Add question group
              </Button>
              <p aria-live="polite" className="self-center text-sm font-semibold text-[#385343]">{totals.questions} questions · {totals.marks} marks</p>
            </div>
            {form.formState.errors.questionGroups && <p role="alert" className="mt-2 text-sm text-red-800">Use 1–12 groups, with 1–50 questions and 1–100 marks per question in each group.</p>}
            <div className="mt-6">
              <Label htmlFor="instructions">Optional instructions</Label>
              <div className="relative">
                <Textarea id="instructions" maxLength={1200} className="pr-12" placeholder="For example, include circuit diagrams and one real-world application." {...form.register("instructions")} />
                <button
                  type="button"
                  onClick={toggleRecording}
                  title={isRecording ? "Stop recording" : "Start dictation"}
                  aria-label={isRecording ? "Stop dictation" : "Start dictation"}
                  className={cn(
                    "absolute bottom-4 right-4 rounded-full p-2 transition-colors",
                    isRecording ? "bg-red-100 text-red-500 animate-pulse" : "text-[#999] hover:bg-gray-100 hover:text-[#555]"
                  )}
                >
                  <Mic size={18} />
                </button>
              </div>
              {dictationError && <p role="status" className="mt-2 text-sm text-[#4d6054]">{dictationError}</p>}
              {form.formState.errors.instructions && <p role="alert" className="mt-2 text-sm text-red-800">Keep instructions within 1,200 characters.</p>}
            </div>
          </div>
        ) : (
          <div className="grid gap-5 md:grid-cols-[1fr_300px]">
            <div className="paper-sheet p-5 md:p-8">
              <h2 tabIndex={-1} ref={stepHeading} className="font-serif text-2xl font-semibold">Generation preferences</h2>
              <p className="mb-7 mt-1 text-sm text-[#777]">Guide the AI for a more relevant paper</p>
              <div className="mb-6 grid gap-4 md:grid-cols-3">
                <div><Label htmlFor="name">Assignment Name</Label><Input id="name" maxLength={120} aria-invalid={Boolean(form.formState.errors.name)} placeholder="Quiz on Electricity" {...form.register("name")} /></div>
                <div><Label htmlFor="subject">Subject</Label><Input id="subject" maxLength={80} aria-invalid={Boolean(form.formState.errors.subject)} placeholder="Science" {...form.register("subject")} /></div>
                <div><Label htmlFor="grade">Grade / Class</Label><Input id="grade" maxLength={40} aria-invalid={Boolean(form.formState.errors.grade)} placeholder="Grade 8" {...form.register("grade")} /></div>
              </div>
              {(form.formState.errors.name || form.formState.errors.subject || form.formState.errors.grade) && (
                <p role="alert" className="mb-5 text-sm text-red-800">Enter a name of at least 3 characters, a subject of at least 2, and a class.</p>
              )}
              <div className="grid gap-5 sm:grid-cols-2">
                <div>
                  <Label htmlFor="difficulty">Difficulty preference</Label>
                  <select id="difficulty" className="workspace-select capitalize" {...form.register("difficultyPreference")}>
                    {difficultyPreferenceSchema.options.map((option) => <option key={option} value={option}>{option}</option>)}
                  </select>
                </div>
                <div>
                  <Label htmlFor="bloom">Bloom&apos;s taxonomy level</Label>
                  <select id="bloom" className="workspace-select" {...form.register("bloomsLevel")}>
                    {bloomLevelSchema.options.map((option) => <option key={option} value={option}>{option}</option>)}
                  </select>
                </div>
                <div>
                  <Label htmlFor="timeLimit">Time Limit (minutes)</Label>
                  <Input id="timeLimit" type="number" min={5} max={360} aria-invalid={Boolean(form.formState.errors.timeLimit)} aria-describedby={form.formState.errors.timeLimit ? "time-limit-error" : undefined} {...form.register("timeLimit", { valueAsNumber: true })} />
                  {form.formState.errors.timeLimit && <p id="time-limit-error" className="mt-1 text-sm text-red-800">Enter a whole number from 5 to 360.</p>}
                </div>
              </div>
            </div>
            <aside className="paper-sheet p-5">
              <h3 className="font-bold">Paper Summary</h3>
              <div className="mt-5 space-y-3 text-sm">
                <p className="flex justify-between"><span className="text-[#777]">Subject</span><strong>{form.watch("subject")}</strong></p>
                <p className="flex justify-between"><span className="text-[#777]">Grade</span><strong>{form.watch("grade")}</strong></p>
                <p className="flex justify-between"><span className="text-[#777]">Questions</span><strong>{totals.questions}</strong></p>
                <p className="flex justify-between"><span className="text-[#777]">Total marks</span><strong>{totals.marks}</strong></p>
                <p className="flex justify-between">
                  <span className="text-[#777]">Material</span>
                  <Badge>{materialUpload ? { uploaded: "Attached", uploading: "Uploading", failed: "Upload failed" }[materialUpload.status] : "None"}</Badge>
                </p>
              </div>
              <p className="mt-6 flex items-start gap-2 rounded-[8px] bg-[#f7f7f7] p-3 text-xs text-[#666]"><Check className="shrink-0 text-green-600" size={15} /> AI output is validated before it becomes a paper.</p>
            </aside>
          </div>
        )}
        {submitError && <p role="alert" className="mt-4 rounded-[8px] bg-red-50 p-4 text-sm text-red-700">{submitError}</p>}
        {activity && <p role="status" className="mt-4 text-center text-sm text-[#555]">{activity}…</p>}
        <div className="mt-6 flex justify-between">
          <Button type="button" variant="secondary" disabled={form.formState.isSubmitting || Boolean(createdId)} onClick={() => step === 1 ? router.push("/assignments") : setStep(1)}>
            <ArrowLeft size={17} /> {step === 1 ? "Assignments" : "Back"}
          </Button>
          {step === 1 ? (
            <Button type="submit">Next <ArrowRight size={17} /></Button>
          ) : (
            <Button type="submit" disabled={form.formState.isSubmitting || Boolean(createdId)}>
              {form.formState.isSubmitting || createdId ? "Preparing…" : "Generate Assessment"} <ArrowRight size={17} />
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}
