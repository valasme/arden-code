import { commands } from "@/ipc/bindings";
import { showNoticeToast } from "@/lib/errorToasts";
import { useTakeOnce } from "@/lib/useTakeOnce";

/**
 * Tells the person when the reset they asked for could not finish. Rust tries it before the window
 * is made, and keeps the settings and the request when something stops it; the page asks once.
 * Draws nothing.
 */
export function ResetNotice() {
  useTakeOnce(commands.takeResetNotice, (notice) => {
    if (notice) showNoticeToast(notice);
  });

  return null;
}
