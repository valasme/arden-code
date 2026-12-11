import { commands } from "@/ipc/bindings";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

/**
 * Installs the update that is ready and restarts into it. One that cannot be installed is ready to
 * try again, and the person is told why.
 */
export function restartToUpdate() {
  commands.restartToUpdate().catch((error: unknown) => {
    showErrorToast(toAppError(error));
  });
}
