"use client";

import { UserRound } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { cn } from "@veda/ui";

export function WorkspaceAvatar({ name, src, size, className }: {
  name?: string;
  src?: string;
  size: number;
  className?: string;
}) {
  const [loaded, setLoaded] = useState<string>();
  const initials = name?.trim().split(/\s+/).slice(0, 2)
    .map((word) => [...word][0]).join("").toLocaleUpperCase();

  return (
    <span aria-hidden="true" className={cn(
      "relative grid shrink-0 place-items-center overflow-hidden rounded-full bg-[#f9e2bb] font-semibold text-[#51412c]",
      className,
    )} style={{ width: size, height: size }}>
      {(!src || loaded !== src) && (initials || <UserRound size={Math.round(size * 0.45)} />)}
      {src && (
        <Image unoptimized width={size} height={size} src={src} alt=""
          onLoad={() => setLoaded(src)} onError={() => setLoaded(undefined)}
          className={cn("absolute inset-0 size-full object-cover", loaded !== src && "opacity-0")} />
      )}
    </span>
  );
}
