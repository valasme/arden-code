import { cn } from "cn";
import { AlertDialog } from "radix-ui";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ScrollRegion } from "@/components/ScrollRegion";
import { Button } from "@/components/ui/button";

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
 * The dialog has no trigger of its own, so it gives the focus back to what had it as it opened,
 * once it closes and what it confirmed has ended: when it was cancelled, when what it did failed,
 * and whenever nothing else has the focus by then. What a confirmed action does with the focus,
 * such as moving it to the next row once a session is deleted, it keeps.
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
  // What had the focus as the dialog opened, read as it opens, before the dialog takes the focus.
  const [opened, setOpened] = useState<{ open: boolean; focused: Element | null }>({
    open: false,
    focused: null,
  });
  if (opened.open !== open) setOpened({ open, focused: open ? document.activeElement : null });
  const returnTo = returnFocusTo ?? opened.focused;
  // What the confirmed action does, until it ends; none when the question was not confirmed.
  const confirmed = useRef<Promise<unknown> | undefined>(undefined);

  const giveFocusBack = (event: Event) => {
    event.preventDefault();
    const ended = confirmed.current ?? Promise.resolve();
    confirmed.current = undefined;
    // A failure ends as an ending too: it has said why in a notice by then.
    void ended
      .catch(() => undefined)
      .then(() => {
        const nothingFocused =
          document.activeElement === null || document.activeElement === document.body;
        if (nothingFocused && returnTo instanceof HTMLElement && returnTo.isConnected) {
          returnTo.focus();
        }
      });
  };

  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay
          data-slot="confirm-dialog-overlay"
          className="fixed inset-0 isolate z-50 bg-black/10 data-[state=closed]:animation-duration-close data-[state=closed]:ease-close data-[state=open]:animation-duration-open data-[state=open]:ease-open data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
        />
        <AlertDialog.Content
          data-slot="confirm-dialog-content"
          onCloseAutoFocus={giveFocusBack}
          className={cn(
            // Never taller than the window: what it says scrolls between its title and its buttons,
            // which stay in view at any text size (#291).
            "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl bg-popover p-4 text-xs/relaxed text-popover-foreground ring-1 ring-foreground/10 outline-none data-[state=closed]:animation-duration-close data-[state=closed]:ease-close data-[state=open]:animation-duration-open data-[state=open]:ease-open data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-98 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
            wide ? "sm:max-w-md" : "sm:max-w-sm",
          )}
        >
          <AlertDialog.Title className="shrink-0 text-sm font-medium">{title}</AlertDialog.Title>
          <ScrollRegion aria-label={title} className="flex min-h-0 flex-col gap-4">
            <AlertDialog.Description className="text-muted-foreground break-words">
              {description}
            </AlertDialog.Description>
            {children}
          </ScrollRegion>
          <div className="flex shrink-0 flex-wrap justify-end gap-2 pt-1">
            <AlertDialog.Cancel asChild>
              <Button variant="outline">{cancelLabel ?? t("common.cancel")}</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button
                variant={destructive ? "destructive" : "default"}
                disabled={confirmDisabled}
                onClick={() => {
                  confirmed.current = Promise.resolve(onConfirm());
                }}
              >
                {confirmLabel}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
