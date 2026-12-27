import type { ReactNode } from "react";
import { Logo } from "./logo";

export function AuthFrame({ children, title, subtitle }: { children: ReactNode; title: string; subtitle: string }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--canvas)] px-4 py-10">
      <div className="paper-sheet w-full max-w-[464px] p-7 sm:p-9">
        <Logo className="mb-7" />
        <header className="workspace-heading mb-6 p-4 sm:p-5">
          <h1 className="font-serif text-3xl font-semibold leading-tight">{title}</h1>
          <p className="mt-2 text-sm leading-6 text-[#dbe5df]">{subtitle}</p>
        </header>
        {children}
      </div>
    </main>
  );
}
