import { commands } from "@/ipc/bindings";
import { showNoticeToast } from "@/lib/errorToasts";
import { useTakeOnce } from "@/lib/useTakeOnce";

/**
 * Tells the person when the web engine that draws the window stopped and the page was reloaded.
 * Rust reloads the page by itself; the reloaded page asks whether that happened. Draws nothing.
 */
export function WebEngineNotice() {
  useTakeOnce(commands.takeWebEngineNotice, (notice) => {
    if (notice) showNoticeToast(notice);
  });

  return null;
}
