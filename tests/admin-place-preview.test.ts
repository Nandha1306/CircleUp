import { describe, expect, it } from 'vitest';
import { placePreviewMarker } from '../apps/admin/features/places/place-preview';
import { markerFeatures } from '../packages/location-ui/geographic';

describe('public place preview', () => {
  it('requires two finite bounded coordinates, including valid zero values', () => {
    for (const [latitude, longitude] of [['', '0'], ['1', ' '], ['91', '1'], ['1', '-181'], ['NaN', '2']]) {
      expect(placePreviewMarker(latitude, longitude, 'Place')).toBeUndefined();
    }
    const marker = placePreviewMarker('0', '0', '  Park  ');
    expect(marker).toMatchObject({ label: 'Park', pin: true, latitude: 0, longitude: 0 });
    expect(markerFeatures([marker!]).features[0].geometry.coordinates).toEqual([0, 0]);
  });

  it('uses only the drafted place coordinates and label', () => {
    expect(placePreviewMarker('15.6', '73.7', '')).toMatchObject({
      key: 'place-preview', label: 'Place', pin: true, latitude: 15.6, longitude: 73.7,
    });
  });
});
