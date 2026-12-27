import { expect, test, type Page } from "@playwright/test";

async function signInFixture(page: Page) {
  await page.context().addCookies([{ name: "veda_access", value: "visual-review", url: "http://localhost:3000" }]);
  await page.route("**/api/session", (route) => route.fulfill({
    json: {
      user: { _id: "teacher-1", name: "Asha Raman", email: "teacher@example.test" },
      workspace: { _id: "school-1", name: "Cedar School", city: "Chennai" },
      role: "TEACHER",
    },
  }));
}

test("login provides an accessible entry point", async ({ page }) => {
  await page.goto("/auth/login");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.getByLabel("Work email")).toBeVisible();
});

test("assignment creator validates the date and submits a usable difficulty value", async ({ page }, testInfo) => {
  await signInFixture(page);
  let submitted: Record<string, unknown> | undefined;
  await page.route("**/api/assignments", (route) => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { _id: "assessment-1" } });
  });
  await page.route("**/api/assignments/assessment-1/generate", (route) => route.fulfill({ status: 503, json: { error: "Worker unavailable" } }));
  await page.route("**/api/assignments/assessment-1", (route) => route.fulfill({
    json: { assignment: { _id: "assessment-1", name: "Electricity quiz", subject: "Science", grade: "Grade 8", status: "queued", timeLimit: 45, totalMarks: 10 }, revision: null, latestRun: null },
  }));

  await page.goto("/assignments/new");
  await expect(page.getByRole("heading", { name: "Create Assignment" })).toBeVisible();
  await expect(page.getByText("Assignment Details")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("assignment-creator.png"), fullPage: true });
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Choose a due date.")).toBeVisible();
  await page.getByLabel("Due Date").fill("2099-12-31");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Generation preferences" })).toBeFocused();
  await page.getByLabel("Assignment Name").fill("Electricity quiz");
  await page.getByLabel("Subject").fill("Science");
  await page.getByLabel("Grade / Class").fill("Grade 8");
  await page.getByLabel("Difficulty preference").selectOption("hard");
  await page.getByRole("button", { name: "Generate Assessment" }).click();
  await expect(page.getByRole("heading", { name: "Electricity quiz" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate paper" })).toBeVisible();
  expect(submitted?.difficultyPreference).toBe("hard");
});

test("catalog filters on the API, pages results and confirms archive", async ({ page }, testInfo) => {
  await signInFixture(page);
  let archived = false;
  const quiz = {
    _id: "assessment-1",
    name: "Electricity quiz",
    subject: "Science",
    grade: "Grade 8",
    dueDate: "2099-12-31T12:00:00.000Z",
    totalQuestions: 7,
    totalMarks: 10,
    status: "completed",
  };
  await page.route("**/api/assignments?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const number = Number(params.get("page"));
    if (params.get("status") === "failed" || params.get("search") === "history") {
      return route.fulfill({ json: { page: number, pages: 0, total: 0, items: [] } });
    }
    return route.fulfill({ json: {
      page: number,
      pages: archived ? 1 : 2,
      total: archived ? 12 : 13,
      items: [number === 1 ? { ...quiz, _id: "assessment-0", name: "Introduction to circuits" } : quiz],
    } });
  });
  await page.route("**/api/assignments/assessment-1", (route) => {
    expect(route.request().method()).toBe("DELETE");
    archived = true;
    return route.fulfill({ status: 204 });
  });
  await page.goto("/assignments");
  await expect(page.getByRole("heading", { name: "Introduction to circuits" })).toBeVisible();
  if (testInfo.project.name === "desktop") {
    await expect(page.getByText("AR", { exact: true })).toBeVisible();
    await expect(page.getByText("CS", { exact: true })).toBeVisible();
  }
  await page.screenshot({ path: testInfo.outputPath("assignments.png"), fullPage: true });
  await page.getByLabel("Status").selectOption("failed");
  await expect(page.getByRole("heading", { name: "No matching papers" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByLabel("Search assignments").fill("history");
  await expect(page.getByRole("heading", { name: "No matching papers" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Archive Electricity quiz" }).click();
  await expect(page.getByRole("dialog", { name: "Archive assignment?" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(archived).toBe(false);
  await page.getByRole("button", { name: "Archive Electricity quiz" }).click();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "was archived" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Introduction to circuits" })).toBeVisible();
});

test("library opens a paper and prepares the answer key for the current revision", async ({ page }, testInfo) => {
  await signInFixture(page);
  const assignment = {
    _id: "assessment-1",
    name: "Electricity quiz",
    subject: "Science",
    grade: "Grade 8",
    dueDate: "2099-12-31T12:00:00.000Z",
    totalQuestions: 1,
    totalMarks: 2,
    timeLimit: 15,
    currentRevisionId: "revision-2",
    status: "completed",
  };
  const answerKey = {
    _id: "teacher-export",
    revisionId: "revision-2",
    template: "modern",
    variant: "teacher",
    status: "completed",
  };
  await page.route("**/api/assignments?**", (route) => {
    expect(new URL(route.request().url()).searchParams.get("generated")).toBe("true");
    return route.fulfill({ json: { page: 1, pages: 1, total: 1, items: [assignment] } });
  });
  await page.route("**/api/assignments/assessment-1", (route) => route.fulfill({
    json: {
      assignment,
      revision: {
        _id: "revision-2",
        version: 2,
        sections: [{
          _id: "section-1",
          title: "Short answers",
          instruction: "Answer in one sentence.",
          questions: [{
            _id: "question-1",
            questionText: "What is an electrical conductor?",
            type: "Short Questions",
            difficulty: "Easy",
            marks: 2,
            bloomsLevel: "Understand",
            answerKey: "A material that allows current to flow.",
            estimatedTime: "2 minutes",
            confidenceScore: 1,
            generationRationale: "Checks understanding of conductors.",
          }],
        }],
      },
      latestRun: null,
    },
  }));
  await page.route("**/api/assignments/assessment-1/exports", (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: [{ ...answerKey, _id: "old-export", revisionId: "revision-1" }] });
    }
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ variant: "teacher", template: "modern" });
    return route.fulfill({ status: 201, json: answerKey });
  });
  const signedUrl = "https://storage.example.test/answer-key.pdf?signature=fixture";
  await page.route("**/api/assignments/assessment-1/exports/teacher-export/access", (route) =>
    route.fulfill({ json: { ufsUrl: signedUrl } }),
  );

  await page.goto("/library");
  await expect(page.getByRole("heading", { name: "Paper Library" })).toBeVisible();
  await page.getByRole("link", { name: "Open Electricity quiz" }).click();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await expect(page.getByText("What is an electrical conductor?")).toBeVisible();
  await expect(page.getByText("A material that allows current to flow.", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "Show answer key" }).click();
  await expect(page.getByText("A material that allows current to flow.", { exact: false })).toBeVisible();
  await page.getByLabel("PDF version").selectOption("teacher");
  await expect(page.getByRole("link", { name: "Open PDF" })).toHaveCount(0);
  await page.getByRole("button", { name: "Prepare PDF" }).click();
  await expect(page.getByRole("link", { name: "Open PDF" })).toHaveAttribute("href", signedUrl);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(testInfo.project.use.viewport?.width ?? 1440);
  await page.screenshot({ path: testInfo.outputPath("paper-revision.png"), fullPage: true });
});

test("study material retries the same draft and replaces it with a fresh draft", async ({ page }) => {
  await signInFixture(page);
  const drafts: string[] = [];
  await page.route("**/api/files/upload", async (route) => {
    const request = route.request();
    drafts.push(request.headers()["x-source-draft-id"]);
    expect(request.headers()["content-type"]).toBe("text/plain");
    expect(request.headers()["x-file-name"]).toBe(drafts.length < 3 ? "lesson%20notes.txt" : "replacement.txt");
    expect(request.postData()).toBe("Electricity lesson notes");
    await route.fulfill(drafts.length === 1
      ? { status: 503, json: { error: "Upload interrupted. Please retry." } }
      : { status: 201, json: { sourceDocumentId: "source-1", extractionStatus: "queued" } });
  });
  await page.goto("/assignments/new");
  await page.getByLabel("Study material", { exact: true }).setInputFiles({ name: "lesson notes.txt", mimeType: "text/plain", buffer: Buffer.from("Electricity lesson notes") });
  await expect(page.getByRole("alert").filter({ hasText: "Upload interrupted. Please retry." })).toHaveText("Upload interrupted. Please retry.");
  await page.getByRole("button", { name: "Retry upload", exact: true }).click();
  await expect(page.getByText("Attached · choose to replace", { exact: false })).toBeVisible();
  expect(drafts[1]).toBe(drafts[0]);
  await page.getByLabel("Study material", { exact: true }).setInputFiles({ name: "replacement.txt", mimeType: "text/plain", buffer: Buffer.from("Electricity lesson notes") });
  await expect.poll(() => drafts.length).toBe(3);
  expect(drafts[2]).not.toBe(drafts[0]);
  await expect(page.getByText("Attached · choose to replace", { exact: false })).toBeVisible();
});
