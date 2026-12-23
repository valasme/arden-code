const tabbable =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Moves the focus to the first control in `region` that takes it, and says whether one did. A
 * control that is hidden or inert is passed over, and one the engine still refuses, such as a button
 * in a disabled group, is known by the focus not arriving (#327).
 */
export function focusFirst(region: HTMLElement): boolean {
  for (const candidate of region.querySelectorAll<HTMLElement>(tabbable)) {
    if (candidate.closest("[inert]") !== null) continue;
    if (!candidate.checkVisibility({ visibilityProperty: true })) continue;
    candidate.focus();
    if (document.activeElement === candidate) return true;
  }
  return false;
}
