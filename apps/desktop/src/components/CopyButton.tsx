import { CheckIcon, CopyIcon } from "lucide-react";
import { type ComponentProps, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { writeClipboard } from "@/lib/clipboard";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

/** How long the check stays, in milliseconds: as long as the one on a block of code. */
const CHECK_STAYS = 2000;

/** A button that copies a text. A notice says so, and the button shows a check for a moment. */
export function CopyButton({
  text,
  copied,
  children,
  ...button
}: {
  text: string;
  /** What the notice says. */
  copied: string;
} & Omit<ComponentProps<typeof Button>, "onClick">) {
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!checked) return undefined;
    const timer = setTimeout(() => {
      setChecked(false);
    }, CHECK_STAYS);
    return () => {
      clearTimeout(timer);
    };
  }, [checked]);

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      {...button}
      onClick={() => {
        writeClipboard(text)
          .then(() => {
            setChecked(true);
            toast.success(copied);
          })
          .catch((error: unknown) => {
            showErrorToast(toAppError(error));
          });
      }}
    >
      {checked ? (
        <CheckIcon aria-hidden className="size-3.5 arrives" strokeWidth={1.5} />
      ) : (
        <CopyIcon aria-hidden className="size-3.5" strokeWidth={1.5} />
      )}
      {children}
    </Button>
  );
}
