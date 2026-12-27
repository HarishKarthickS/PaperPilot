import React from "react";
import { Minus, Plus } from "lucide-react";

export function NumberStepper({
  label,
  value,
  onChange,
  minimum = 1,
  maximum,
  hideLabel = false,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  minimum?: number;
  maximum?: number;
  hideLabel?: boolean;
}) {
  return (
    <div className="rounded-lg bg-[#edf2ec] px-2 py-1.5">
      {!hideLabel && <p className="text-center text-xs font-medium text-[#415749]">{label}</p>}
      <div className="flex items-center justify-between gap-1">
        <button type="button" aria-label={`Decrease ${label}`} disabled={value <= minimum} className="grid size-9 place-items-center rounded-md text-[#3f594a] hover:bg-[#dce8dc] disabled:opacity-40" onClick={() => onChange(value - 1)}>
          <Minus aria-hidden="true" size={15} />
        </button>
        <span className="min-w-4 text-center text-sm font-semibold">{value}</span>
        <button type="button" aria-label={`Increase ${label}`} disabled={maximum !== undefined && value >= maximum} className="grid size-9 place-items-center rounded-md text-[#3f594a] hover:bg-[#dce8dc] disabled:opacity-40" onClick={() => onChange(value + 1)}>
          <Plus aria-hidden="true" size={15} />
        </button>
      </div>
    </div>
  );
}
