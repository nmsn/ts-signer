import type { ReactNode } from "react";
import { MinusIcon, PlusIcon } from "lucide-react";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group.js";

export function NumberStepper({ label, value, min = 0, max, step = 1, onChange, disabled }: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  function adjust(delta: number) {
    onChange(clamp(value + delta, min, max));
  }

  return (
    <InputGroup>
      <InputGroupAddon>
        <StepperButton label={`减 ${label}`} disabled={disabled || value <= min} onClick={() => adjust(-step)}>
          <MinusIcon />
        </StepperButton>
      </InputGroupAddon>
      <InputGroupInput
        aria-label={label}
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(clamp(Number(event.target.value), min, max))}
      />
      <InputGroupAddon align="inline-end">
        <StepperButton label={`加 ${label}`} disabled={disabled || (max !== undefined && value >= max)} onClick={() => adjust(step)}>
          <PlusIcon />
        </StepperButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

function StepperButton({ label, disabled, onClick, children }: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-5 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3"
    >
      {children}
    </button>
  );
}

function clamp(value: number, min: number, max?: number): number {
  if (!Number.isFinite(value)) return min;
  const lowerBounded = Math.max(min, value);
  return max === undefined ? lowerBounded : Math.min(max, lowerBounded);
}
