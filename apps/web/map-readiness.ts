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

  styleLoad() {
    this.styleInstalled = true;
  }

  styleLoading() {
    this.styleInstalled = false;
    this.renderedAfterStyle = false;
    this.tilesComplete = false;
    this.resourceFailed = false;
  }

  moveStart() {
    this.tilesComplete = false;
  }

  error() {
    this.resourceFailed = true;
    this.tilesComplete = false;
  }

  render(map: MapLoadState): GeographicReadiness {
    if (this.styleInstalled) this.renderedAfterStyle = true;
    this.tilesComplete = this.renderedAfterStyle && !this.resourceFailed &&
      !map.isMoving() && map.loaded() && map.areTilesLoaded();
    return this.current();
  }

  current(): GeographicReadiness {
    return { rendererReady: this.renderedAfterStyle, tilesReady: this.tilesComplete };
  }
}
