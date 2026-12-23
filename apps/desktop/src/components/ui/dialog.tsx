import * as React from "react";
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { cn } from "cn";
import { XIcon } from "lucide-react";
import { AnimatePresence, usePresence } from "motion/react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { focusBack, focusIsFree } from "@/lib/focusBack";
import { focusFirst } from "@/lib/focusFirst";

import { useLettingGo } from "./overlay";

/** Whether the dialog this is in is open, not closing. */
const DialogOpen = React.createContext(false);

/**
 * A window over the app, for one thing at a time: Esc and a click outside close it. A `question`
 * needs an answer first: it is an alert dialog, and a click outside leaves it open.
 * One that is drawn only while it is open goes in a `DialogPresence`.
 */
function Dialog({
  question = false,
  open,
  ...props
}: Pick<DialogPrimitive.Root.Props, "children"> & {
  open: boolean;
  question?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [isPresent, safeToRemove] = usePresence();
  // From just after it is asked to open until it has closed. Base UI does not animate a dialog that
  // is open from the start, so it always starts closed.
  const [drawn, setDrawn] = React.useState(false);
  const wanted = open && isPresent;
  React.useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- it has to be drawn closed once, before the first paint
    if (wanted) setDrawn(true);
  }, [wanted]);
  React.useEffect(() => {
    if (!isPresent && !drawn) safeToRemove();
  }, [isPresent, drawn, safeToRemove]);

  const Root = question ? AlertDialogPrimitive.Root : DialogPrimitive.Root;
  return (
    <DialogOpen value={wanted && drawn}>
      <Root
        open={wanted && drawn}
        onOpenChangeComplete={(isOpen) => {
          if (!isOpen) setDrawn(false);
        }}
        {...props}
      />
    </DialogOpen>
  );
}

/**
 * Keeps the dialog it holds until it has faded out, once it is given none. Each one it is given
 * after that is a new dialog, also while the last still fades: nothing chosen or typed before is
 * left in it.
 */
function DialogPresence({ children }: { children: React.ReactElement | null }) {
  const shown = children !== null;
  const [opening, setOpening] = React.useState({ shown, count: 0 });
  if (opening.shown !== shown) setOpening({ shown, count: opening.count + (shown ? 1 : 0) });
  return (
    <AnimatePresence>
      {shown ? <React.Fragment key={opening.count}>{children}</React.Fragment> : null}
    </AnimatePresence>
  );
}

interface DialogContentProps extends Omit<
  DialogPrimitive.Popup.Props,
  "initialFocus" | "finalFocus"
> {
  showCloseButton?: boolean;
  /** What gets the focus as the dialog opens, or says so then: its first control otherwise. */
  initialFocus?: React.RefObject<HTMLElement | null> | (() => HTMLElement | null);
  /**
   * Says what gets the focus back as the dialog closes, or a promise of it, given what had the
   * focus as it opened, which gets it otherwise. Nothing gets it when something else has taken it
   * by then, or when it is gone from the page.
   */
  returnFocus?: (opener: Element | null) => Element | null | Promise<Element | null>;
}

const theOpener = (opener: Element | null) => opener;

/** The dialog itself, over a scrim. */
function DialogContent(props: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop
        data-slot="dialog-overlay"
        className="fixed inset-0 isolate z-50 bg-black/20 transition-opacity duration-(--motion-open-duration) ease-open data-ending-style:pointer-events-none data-ending-style:opacity-0 data-ending-style:duration-(--motion-close-duration) data-ending-style:ease-close data-starting-style:opacity-0 dark:bg-black/50"
      />
      <DialogPopup {...props} />
    </DialogPrimitive.Portal>
  );
}

/** Mounted as the dialog opens, before the focus moves into it, until it has closed. */
function DialogPopup({
  className,
  children,
  showCloseButton = true,
  initialFocus,
  returnFocus = theOpener,
  ...props
}: DialogContentProps) {
  const { t } = useTranslation();
  const isOpen = React.use(DialogOpen);
  const popup = React.useRef<HTMLDivElement>(null);
  const [opener] = React.useState(() => document.activeElement);

  const giveFocusBack = () => {
    void Promise.resolve(returnFocus(opener)).then((element) => {
      if (focusIsFree()) focusBack(element);
    });
  };
  useLettingGo(isOpen, popup, giveFocusBack);

  // Says what Base UI still has to give the focus to, in the next frame: the dialog itself when no
  // control in it takes it. Base UI keeps one such move waiting for the whole page, and its next one
  // replaces it. So once the focus is here, it gets an element that is not on the page: nothing is
  // left to move it, and an overlay opened just before cannot take it back in that frame (#445).
  const takeFocus = () => {
    const chosen = typeof initialFocus === "function" ? initialFocus() : initialFocus?.current;
    if (chosen) chosen.focus();
    else if (!popup.current || !focusFirst(popup.current)) return true;
    return document.createElement("span");
  };

  return (
    <DialogPrimitive.Popup
      ref={popup}
      data-slot="dialog-content"
      inert={!isOpen}
      // Base UI asks for this as soon as the dialog is on the page, but would move the focus itself
      // only a frame later. A busy window draws that frame late, and what is typed until then would
      // go to what had the focus before: into the message box, where Enter sends it (#428).
      initialFocus={takeFocus}
      // For a dialog that goes at once with its page. Base UI's own way would give the focus to
      // something that had it earlier when the opener is gone, and could not wait for what the
      // dialog started.
      finalFocus={() => {
        if (isOpen) giveFocusBack();
        return false;
      }}
      // In the middle by its margins, not by a transform: the web engine puts what layout places on
      // whole pixels, and WebKitGTK blurs all of a dialog that a transform leaves between two (#437).
      className={cn(
        "fixed inset-0 z-50 m-auto grid h-fit max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] gap-4 overflow-y-auto overscroll-contain rounded-xl bg-popover p-5 text-sm text-popover-foreground shadow-lg ring-1 ring-border transition-[scale,opacity] duration-(--motion-open-duration) ease-open outline-none data-ending-style:opacity-0 data-ending-style:duration-(--motion-close-duration) data-ending-style:ease-close data-starting-style:scale-98 data-starting-style:opacity-0 sm:max-w-sm",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close
          render={<Button variant="ghost" className="absolute end-2 top-2" size="icon-sm" />}
        >
          <XIcon />
          <span className="sr-only">{t("common.close")}</span>
        </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Popup>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1 text-start", className)}
      {...props}
    />
  );
}

/**
 * The buttons that answer. They stay in view at the foot of a dialog whose content scrolls: held to
 * the bottom edge across the dialog's padding, over what scrolls under them.
 */
function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "sticky -bottom-5 -mx-5 -mb-5 flex flex-col-reverse gap-2 bg-popover px-5 pt-2 pb-5 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-base font-semibold", className)}
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPresence,
  DialogTitle,
};
