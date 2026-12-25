import { createContext, useContext } from 'react';
import type { AquariumStore } from './aquarium-store.ts';

const AquariumStoreContext = createContext<AquariumStore | null>(null);
export const AquariumStoreProvider = AquariumStoreContext.Provider;

export function useAquariumStore(): AquariumStore {
  const store = useContext(AquariumStoreContext);
  if (store === null) {
    throw new Error('AquariumBackdrop must be rendered inside an aquarium plugin activation');
  }
  return store;
}
