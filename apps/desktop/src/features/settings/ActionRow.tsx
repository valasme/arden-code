import { Button } from "@/components/ui/button";

interface ActionRowProps {
  id: string;
  label: string;
  description: string;
  button: string;
  onClick: () => void;
  /**
   * What the row says while what its button started waits, such as a file dialog that is slow to
   * open: the button does nothing meanwhile. Without it, the row never waits.
   */
  waiting?: { shown: boolean; text: string; slow: boolean };
}

/** Something to do rather than something to set: a name, what it does, and its button. */
export function ActionRow({ id, label, description, button, onClick, waiting }: ActionRowProps) {
  const busy = waiting?.shown === true;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-border px-4 py-3 last:border-b-0">
      <div className="flex min-w-0 flex-[1_1_12rem] flex-col gap-0.5">
        <h3 id={`${id}-label`} className="text-sm font-medium">
          {label}
        </h3>
        <p id={`${id}-description`} className="text-xs text-muted-foreground">
          {description}
        </p>
        {/* Always there, so a screen reader hears it when it fills; empty, it takes no room. */}
        {waiting ? (
          <p role="status" className="text-xs text-muted-foreground empty:sr-only">
            {busy && waiting.slow ? waiting.text : ""}
          </p>
        ) : null}
      </div>
      <Button
        variant="outline"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        // Still focusable while it waits, so the focus stays where the person left it.
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) onClick();
        }}
      >
        {button}
      </Button>
    </div>
  );
}
