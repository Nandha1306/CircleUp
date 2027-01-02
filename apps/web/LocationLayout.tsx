import React from 'react';
import type { LocationLayoutProps } from '../../packages/location-ui/LiveLocation';
import type { DetailPanelProps } from '../../packages/member-ui/DetailPanel';
import { Dialog } from '../../packages/browser/ui';
import './location-layout.css';

/** Keep the actual map visible alongside its privacy and sharing controls. */
export function LocationLayout({ intro, map, details, controls }: LocationLayoutProps) {
  return <section className="live-location-layout" aria-label="Location map">
    <div className="live-location-map">{map}</div>
    <aside className="live-location-sidebar">
      <section className="live-location-card" aria-label="Map information"><h2>Map information</h2>{intro}{details}</section>
      <section className="live-location-card" aria-label="Location sharing"><h2>Location sharing</h2>{controls}</section>
    </aside>
  </section>;
}

/** Consent stays in a native browser dialog with keyboard and focus handling. */
export function LocationConsent({ title, open, onClose, children }: DetailPanelProps) {
  return <Dialog title={title} open={open} onClose={onClose}><div className="location-consent-content">{children}</div></Dialog>;
}
