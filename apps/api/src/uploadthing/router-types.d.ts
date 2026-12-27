import type { FileRouter } from "uploadthing/server";

type UploadRouteShape<TInput, TOutput> = Omit<FileRouter[string], "$types"> & {
  $types: {
    input: TInput;
    output: TOutput;
    errorShape: unknown;
  };
};

export type UploadRouter = {
  studyMaterial: UploadRouteShape<
    { sourceDraftId: string },
    null
  >;
};
