import { cn } from "cn";
import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";

import { ScrollRegion } from "@/components/ScrollRegion";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** What the button that goes ahead says, such as "Reset settings". */
  confirmLabel: string;
  /** What the button that stops says. It is "Cancel" unless the question is not about undoing. */
  cancelLabel?: string;
  /** Says the action cannot be undone: the button looks like the other destructive buttons. */
  destructive?: boolean;
  /** The button that goes ahead cannot be pressed yet, such as while what it would do is read. */
  confirmDisabled?: boolean;
  /** Wider, for a question with a list to read, such as the files a rewind restores. */
  wide?: boolean;
  /**
   * Does what the question was about. When that takes a while, such as a command to Rust, it returns
   * the promise of it, so that the focus waits for it to end before it goes back.
   */
  onConfirm: () => void | Promise<unknown>;
  /**
   * What gets the focus back, instead of what had it as the dialog opened: for a question asked
   * from another dialog, which is gone by the time this one closes.
   */
  returnFocusTo?: Element | null;
  /** What the person has to read before answering, under the description, such as a command. */
  children?: ReactNode;
}

/**
 * A question that needs an answer before something is done. The focus starts on Cancel, so pressing
 * Enter by accident does nothing harmful, and Esc cancels.
 *
 * It gives the focus back to what had it as it opened once it has closed and what it confirmed has
 * ended: when it was cancelled, when what it did failed, and whenever nothing else has the focus by
 * then. What a confirmed action does with the focus, such as moving it to the next row once a
 * session is deleted, it keeps.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = false,
  confirmDisabled = false,
  wide = false,
  onConfirm,
  returnFocusTo,
  children,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const cancel = useRef<HTMLButtonElement>(null);
  // What the confirmed action does, until it ends; none when the question was not confirmed.
  const confirmed = useRef<Promise<unknown> | undefined>(undefined);

  return (
    <Dialog question open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        initialFocus={cancel}
        returnFocus={async (opener) => {
          const ended = confirmed.current;
          confirmed.current = undefined;
          // A failure is an end too: it has said why in a notice by then.
          await ended?.catch(() => undefined);
          return returnFocusTo ?? opener;
        }}
        // What it says scrolls between its title and its buttons, which stay in view at any text
        // size (#291).
        className={cn("flex flex-col overflow-hidden", wide && "sm:max-w-md")}
      >
        <div className="flex min-h-0 flex-col gap-1">
          <DialogTitle className="shrink-0">{title}</DialogTitle>
          <ScrollRegion aria-label={title} className="flex min-h-0 flex-col gap-4">
            <DialogDescription className="break-words">{description}</DialogDescription>
            {children}
          </ScrollRegion>
        </div>
        <DialogFooter className="shrink-0">
          <Button
            ref={cancel}
            variant="outline"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {cancelLabel ?? t("common.cancel")}
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            disabled={confirmDisabled}
            onClick={() => {
              confirmed.current = Promise.resolve(onConfirm());
              onOpenChange(false);
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
