/**
 * Narrow DOM adapter for page-level browser state (document title and focus).
 *
 * Keeping the unavoidable `document` reads here lets pages render and be
 * tested with an injected port instead of reaching for the global document.
 */
export interface PageDomPort {
  setDocumentTitle(title: string): void;
  isActiveElement(element: unknown): boolean;
}

export const browserPageDom: PageDomPort = {
  setDocumentTitle(title: string): void {
    if (typeof document === 'undefined') return;
    document.title = title;
  },

  isActiveElement(element: unknown): boolean {
    if (typeof document === 'undefined') return false;
    return document.activeElement === element;
  },
};
