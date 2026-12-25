/** The three map questions readiness depends on. */
export interface MapLoadState {
  loaded(): boolean;
  areTilesLoaded(): boolean;
  isMoving(): boolean;
}

export type GeographicReadiness = { rendererReady: boolean; tilesReady: boolean };

/** Separates an installed, rendered style from completion of the current map viewport. */
export class MapReadiness {
  private styleInstalled = false;
  private renderedAfterStyle = false;
  private resourceFailed = false;
  private tilesComplete = false;

  /** The map style is in place. */
  styleLoad() {
    this.styleInstalled = true;
  }

  /** A new style is loading, so start over. */
  styleLoading() {
    this.styleInstalled = false;
    this.renderedAfterStyle = false;
    this.tilesComplete = false;
    this.resourceFailed = false;
  }

  /** Panning or zooming needs new tiles. */
  moveStart() {
    this.tilesComplete = false;
  }

  /** A tile or other resource failed to load. */
  error() {
    this.resourceFailed = true;
    this.tilesComplete = false;
  }

  /** Update the state after the map draws a frame. */
  render(map: MapLoadState): GeographicReadiness {
    if (this.styleInstalled) this.renderedAfterStyle = true;

    this.tilesComplete =
      this.renderedAfterStyle &&
      !this.resourceFailed &&
      !map.isMoving() &&
      map.loaded() &&
      map.areTilesLoaded();

    return this.current();
  }

  /** The latest readiness values. */
  current(): GeographicReadiness {
    return { rendererReady: this.renderedAfterStyle, tilesReady: this.tilesComplete };
  }
}
