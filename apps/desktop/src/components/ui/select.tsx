import * as React from "react";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import { cn } from "cn";
import { CheckIcon, ChevronDownIcon } from "lucide-react";

import { menuLook, useFocusBack, useOpen } from "./overlay";

interface Option<Value extends string> {
  value: Value;
  /** What it is called, in the list and on the control. */
  label: string;
}

/** Gives the focus back to the control as its list starts to close. There while the list is drawn. */
function FocusBack(props: Parameters<typeof useFocusBack>[0]) {
  useFocusBack(props);
  return null;
}

/**
 * One choice from a list: a control that shows what is chosen, under its label, and opens a menu of
 * the choices. As with the system's own, typing on the control chooses without opening the list.
 */
export function Select<Value extends string>({
  label,
  options,
  value,
  placeholder,
  onChoose,
  describedBy,
  className,
}: {
  label: string;
  options: readonly Option<Value>[];
  /** The one chosen, or `null` for none yet. */
  value: Value | null;
  /** What the control says while none is chosen. */
  placeholder?: string;
  onChoose: (value: Value) => void;
  /** The id of what says more about the control. */
  describedBy?: string;
  /** For the label and the control, which are one column: its width. */
  className?: string;
}) {
  const [isOpen, change] = useOpen<SelectPrimitive.Root.ChangeEventDetails>();
  const [drawn, setDrawn] = React.useState(false);
  const control = React.useRef<HTMLButtonElement>(null);
  const portal = React.useRef<HTMLDivElement>(null);

  return (
    <SelectPrimitive.Root
      items={options}
      value={value}
      onValueChange={(chosen) => {
        if (chosen !== null) onChoose(chosen);
      }}
      open={isOpen}
      onOpenChange={(open, details) => {
        change(open, details);
        if (open) setDrawn(true);
      }}
      onOpenChangeComplete={setDrawn}
    >
      <div data-slot="select" className={cn("flex flex-col gap-1 text-xs", className)}>
        <SelectPrimitive.Label>{label}</SelectPrimitive.Label>
        <SelectPrimitive.Trigger
          ref={control}
          data-slot="select-trigger"
          aria-describedby={describedBy}
          className="flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background ps-2.5 pe-2 text-start select-none hover:bg-muted aria-expanded:bg-muted dark:bg-input/30 dark:hover:bg-input/50"
        >
          <SelectPrimitive.Value
            placeholder={placeholder}
            className="w-0 grow truncate data-placeholder:text-muted-foreground"
          />
          <SelectPrimitive.Icon className="shrink-0 text-muted-foreground">
            <ChevronDownIcon className="size-4" strokeWidth={1.5} />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
      </div>
      {drawn ? <FocusBack isOpen={isOpen} overlay={portal} opener={control} /> : null}
      <SelectPrimitive.Portal ref={portal}>
        <SelectPrimitive.Positioner
          // Under the control, as the app's other menus open, not over it.
          alignItemWithTrigger={false}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="isolate z-50 outline-none"
        >
          <SelectPrimitive.Popup
            data-slot="select-content"
            inert={!isOpen}
            finalFocus={false}
            className={cn(menuLook.popup, "min-w-(--anchor-width) scroll-py-1")}
          >
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                data-slot="select-item"
                className={menuLook.checkable}
              >
                <SelectPrimitive.ItemIndicator className={menuLook.mark}>
                  <CheckIcon />
                </SelectPrimitive.ItemIndicator>
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
