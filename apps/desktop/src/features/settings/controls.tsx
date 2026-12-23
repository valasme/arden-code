import { useState } from "react";

import { RadioGroup, RadioGroupButton } from "@/components/ui/radio-group";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";

/** What every control needs to be named and described by its row. */
interface Described {
  /** The row's id: its label is `<id>-label` and its description is `<id>-description`. */
  id: string;
}

interface ChoiceProps<Value extends string> extends Described {
  value: Value;
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
}

/** One choice out of a few, as a row of joined buttons that is one radio group. */
export function ChoiceControl<Value extends string>({
  id,
  value,
  options,
  onChange,
}: ChoiceProps<Value>) {
  return (
    <RadioGroup
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-description`}
      className="flex w-auto flex-wrap gap-0"
      value={value}
      onValueChange={(next) => {
        const chosen = options.find((option) => option.value === next);
        if (chosen) onChange(chosen.value);
      }}
    >
      {options.map((option) => (
        <RadioGroupButton key={option.value} value={option.value} id={`${id}-${option.value}`}>
          {option.label}
        </RadioGroupButton>
      ))}
    </RadioGroup>
  );
}

interface ToggleProps extends Described {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** On or off. */
export function ToggleControl({ id, checked, onChange }: ToggleProps) {
  return (
    <Switch
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-description`}
      checked={checked}
      onCheckedChange={onChange}
    />
  );
}

interface RangeProps extends Described {
  value: number;
  min: number;
  max: number;
  step: number;
  /** Says a value the way people read it, such as "110%". */
  format: (value: number) => string;
  /**
   * Called on every step of a drag, to show the value before it is saved. Left out for a value that
   * would move the slider itself under the pointer: only the number beside it follows the drag then.
   */
  onPreview?: (value: number) => void;
  /**
   * Called when a drag ends, and for every key press, to save the value. Settles once it is saved or
   * has failed.
   */
  onCommit: (value: number) => Promise<unknown>;
}

/** A number between two limits, chosen with a slider, and shown beside it. */
export function RangeControl({
  id,
  value,
  min,
  max,
  step,
  format,
  onPreview,
  onCommit,
}: RangeProps) {
  // What is being chosen, from the first step of a drag until it is saved: the slider and its number
  // show it, whether or not `value` follows meanwhile.
  const [choice, setChoice] = useState<{ value: number }>();
  const shown = choice?.value ?? value;

  return (
    <div className="flex items-center gap-3">
      <Slider
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        getValueText={format}
        className="w-40 min-w-16 shrink"
        min={min}
        max={max}
        step={step}
        value={[shown]}
        onValueChange={([next]) => {
          if (next === undefined) return;
          setChoice({ value: next });
          onPreview?.(next);
        }}
        onValueCommitted={([next]) => {
          if (next === undefined) return;
          const last = { value: next };
          setChoice(last);
          // Another drag or key press can have begun before this one is saved.
          const settle = () => {
            setChoice((now) => (now === last ? undefined : now));
          };
          onCommit(next).then(settle, settle);
        }}
      />
      {/* The slider announces its value itself; this is for people who can see it. */}
      <span aria-hidden className="w-12 text-end text-xs whitespace-nowrap tabular-nums">
        {format(shown)}
      </span>
    </div>
  );
}
