import { cn } from "cn";
import { AlertDialog } from "radix-ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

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
  onConfirm: () => void;
  /**
   * Called as the dialog closes, before the focus moves. The dialog has no trigger to give the focus
   * back to, so whoever opened it can say where the focus goes, and prevent the default.
   */
  onCloseAutoFocus?: (event: Event) => void;
  /** What the person has to read before answering, under the description, such as a command. */
  children?: ReactNode;
}

/**
 * A question that needs an answer before something is done. The focus starts on Cancel, so pressing
 * Enter by accident does nothing harmful, and Esc cancels.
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
  onCloseAutoFocus,
  children,
}: ConfirmDialogProps) {
  const { t } = useTranslation();

  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay
          data-slot="confirm-dialog-overlay"
          className="fixed inset-0 isolate z-50 bg-black/10 data-[state=closed]:animation-duration-close data-[state=closed]:ease-close data-[state=open]:animation-duration-open data-[state=open]:ease-open data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
        />
        <AlertDialog.Content
          data-slot="confirm-dialog-content"
          {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
          className={cn(
            "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-xs/relaxed text-popover-foreground ring-1 ring-foreground/10 outline-none data-[state=closed]:animation-duration-close data-[state=closed]:ease-close data-[state=open]:animation-duration-open data-[state=open]:ease-open data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-98 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
            wide ? "sm:max-w-md" : "sm:max-w-sm",
          )}
        >
          <div className="flex flex-col gap-1 text-left">
            <AlertDialog.Title className="text-sm font-medium">{title}</AlertDialog.Title>
            <AlertDialog.Description className="text-muted-foreground break-words">
              {description}
            </AlertDialog.Description>
          </div>
          {children}
          <div className="flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="outline">{cancelLabel ?? t("common.cancel")}</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button
                variant={destructive ? "destructive" : "default"}
                disabled={confirmDisabled}
                onClick={onConfirm}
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
