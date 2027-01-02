import { createContext } from 'react';

/** A containing tab can hide its map without unmounting its other controls. */
export const MapVisibility = createContext(true);
