import { createContext, type ReactNode, useContext } from 'react';

export type InspectorPresentation = 'docked' | 'sheet';

export interface InspectorPresentationValue {
  readonly presentation: InspectorPresentation;
  /** True when mounted inside an overlay sheet rather than a docked desktop column. */
  readonly overlay: boolean;
}

const DEFAULT_PRESENTATION: InspectorPresentationValue = {
  presentation: 'docked',
  overlay: false,
};

const InspectorPresentationContext = createContext<InspectorPresentationValue>(DEFAULT_PRESENTATION);

/** Provides the inspector frame's presentation mode (`docked` vs `sheet`) to built-in and plugin panels. */
export function InspectorPresentationProvider({
  value,
  children,
}: {
  readonly value: InspectorPresentationValue;
  readonly children: ReactNode;
}) {
  return (
    <InspectorPresentationContext.Provider value={value}>{children}</InspectorPresentationContext.Provider>
  );
}

/** Reads whether the panel is hosted in a docked rail column or a compact overlay sheet. */
export function useInspectorPresentation(): InspectorPresentationValue {
  return useContext(InspectorPresentationContext);
}
