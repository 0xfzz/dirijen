import type { ReactNode, RefObject } from 'react';

export interface UniversalViewerState {
  readonly ready: boolean;
  readonly hasNativeZoom: boolean;
  readonly errorMessage: string | null;
}

export interface UniversalViewerRenderProps {
  /** Inline/stream URL used for rendering. */
  readonly url: string;
  /** Download URL preserving `download=1` semantics for nested files. */
  readonly downloadUrl: string;
  /** Display filename (basename). */
  readonly filename: string;
  /** Real workspace/selection path, distinct from the basename. */
  readonly path: string;
  /** Mention label (e.g. root-relative path) used by preview mention actions. */
  readonly mentionLabel: string;
  readonly typeOverride?: string | undefined;
  readonly size?: number | undefined;
  readonly theme: 'light' | 'dark';
  readonly compact: boolean;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly onStateChange: (state: UniversalViewerState) => void;
}

/**
 * Port interface isolating the universal rich-document viewer from any concrete
 * rendering engine. Swap implementations behind this port without modifying
 * `UniversalPreview` or `FilePreviewRegistry`.
 */
export interface UniversalViewerEngine {
  readonly id: string;
  readonly supportsFilename: (filename: string) => Promise<boolean>;
  readonly render: (props: UniversalViewerRenderProps) => ReactNode;
}
