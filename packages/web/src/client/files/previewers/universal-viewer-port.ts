import type { ReactNode, RefObject } from 'react';

export interface UniversalViewerState {
  readonly ready: boolean;
  readonly hasNativeZoom: boolean;
  readonly errorMessage: string | null;
}

export interface UniversalViewerRenderProps {
  readonly url: string;
  readonly filename: string;
  readonly typeOverride?: string | undefined;
  readonly size?: number | undefined;
  readonly theme: 'light' | 'dark';
  readonly compact: boolean;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly onStateChange: (state: UniversalViewerState) => void;
}

/**
 * Port interface isolating the universal rich-document viewer from any concrete
 * third-party rendering engine (currently `@file-viewer/react`). Swap implementations
 * behind this port without modifying `FlyfishPreview` or `FilePreviewRegistry`.
 */
export interface UniversalViewerEngine {
  readonly id: string;
  readonly supportsFilename: (filename: string) => Promise<boolean>;
  readonly render: (props: UniversalViewerRenderProps) => ReactNode;
}
