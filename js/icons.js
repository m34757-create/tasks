// Original 16px line icons drawn on one grid.
const P = {
 inbox: '<path d="M2 9.5h3.2l1 1.6h3.6l1-1.6H14"/><path d="M3.2 3h9.6L14 9.5V13H2V9.5z"/>',
 star: '<path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6 4.2 13.6l.7-4.3-3.1-3 4.3-.6z"/>',
 cal: '<rect x="2" y="3" width="12" height="11" rx="2"/><path d="M2 6.5h12M5.5 1.6v2.6M10.5 1.6v2.6"/>',
 layers: '<path d="M8 2l6 3-6 3-6-3z"/><path d="M2 8l6 3 6-3"/><path d="M2 11l6 3 6-3"/>',
 box: '<path d="M2 5h12v8.5H2z"/><path d="M1.5 2.5h13V5h-13z"/><path d="M6.5 8h3"/>',
 area: '<path d="M8 1.5l6 3.25v6.5L8 14.5l-6-3.25v-6.5z"/><path d="M2 4.75L8 8l6-3.25M8 8v6.5"/>',
 book: '<rect x="2.5" y="2" width="11" height="12" rx="1.5"/><path d="M5.5 7.5l1.6 1.6 3.4-3.4"/>',
 trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.2 4.5l.6 9h6.4l.6-9"/>',
 flag: '<path d="M3.5 14V2.5"/><path d="M3.5 3h8l-1.8 3 1.8 3h-8"/>',
 moon: '<path d="M13 9.6A5.5 5.5 0 1 1 6.4 3a4.4 4.4 0 0 0 6.6 6.6z"/>',
 repeat: '<path d="M2.5 7V6a2.5 2.5 0 0 1 2.5-2.5h7.5"/><path d="M10.5 1.5l2 2-2 2"/><path d="M13.5 9v1a2.5 2.5 0 0 1-2.5 2.5H3.5"/><path d="M5.5 14.5l-2-2 2-2"/>',
 clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/>',
 link: '<path d="M6.8 9.2a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-.8.8"/><path d="M9.2 6.8a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l.8-.8"/>',
 search: '<circle cx="7" cy="7" r="4.6"/><path d="M10.4 10.4L14 14"/>',
 plus: '<path d="M8 3v10M3 8h10"/>',
 arrow: '<path d="M3 8h10M9.5 4.5L13 8l-3.5 3.5"/>',
 tag: '<path d="M2 2.5h5.5L14 9l-5 5-6.5-6.5z"/><circle cx="5.2" cy="5.2" r=".9"/>',
 list: '<path d="M6 4h8M6 8h8M6 12h8"/><path d="M2.5 4h.01M2.5 8h.01M2.5 12h.01"/>',
 chev: '<path d="M6 3.5L10.5 8 6 12.5"/>',
 note: '<path d="M3 2.5h7l3 3v8H3z"/><path d="M5.5 7.5h5M5.5 10h5"/>',
 ask: '<path d="M2.5 3.5h11v7.5H8l-3.2 2.6V11H2.5z"/><path d="M5.5 6.3h5M5.5 8.4h3"/>',
 more: '<circle cx="3.5" cy="8" r=".7"/><circle cx="8" cy="8" r=".7"/><circle cx="12.5" cy="8" r=".7"/>',
 gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
 sync: '<path d="M13 6A5.2 5.2 0 0 0 3.6 4.8M3 10a5.2 5.2 0 0 0 9.4 1.2"/><path d="M3.3 2.3v2.8h2.8M12.7 13.7v-2.8H9.9"/>',
 cloudoff: '<path d="M4.5 12.5h7a2.8 2.8 0 0 0 .6-5.5 4.2 4.2 0 0 0-7.6-1.4A3.4 3.4 0 0 0 4.5 12.5z"/><path d="M2 2l12 12"/>',
 undo: '<path d="M5 3L2 6l3 3"/><path d="M2 6h7.5a4 4 0 0 1 0 8H6"/>',
 history: '<path d="M2.5 8a5.5 5.5 0 1 0 1.7-4"/><path d="M2.3 2.2v2.6h2.6"/><path d="M8 5v3l2 1.3"/>',
 warn: '<path d="M8 2l6.5 11.5h-13z"/><path d="M8 6.5v3M8 11.6h.01"/>',
 check: '<path d="M3.5 8.5l3 3 6-7"/>',
 x: '<path d="M4 4l8 8M12 4l-8 8"/>',
 back: '<path d="M10 3.5L5.5 8l4.5 4.5"/>',
 menu: '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>',
 expand: '<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9"/>',
 collapse: '<path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5L14 2M6.5 9.5L2 14"/>',
 doc: '<path d="M4 1.8h5.5L12.5 5v9.2H4z"/><path d="M9.5 1.8V5h3"/>',
 bell: '<path d="M4 11V7.5a4 4 0 0 1 8 0V11l1.2 1.5H2.8z"/><path d="M6.5 14h3"/>',
 copy: '<rect x="5" y="5" width="9" height="9" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"/>',
 drag: '<circle cx="6" cy="4" r=".6"/><circle cx="10" cy="4" r=".6"/><circle cx="6" cy="8" r=".6"/><circle cx="10" cy="8" r=".6"/><circle cx="6" cy="12" r=".6"/><circle cx="10" cy="12" r=".6"/>',
};
export const icon = (n, cls = '') => `<svg class="ic ${cls}" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] || ''}</svg>`;
export function pie(frac) {
  const value = typeof frac === 'number' || typeof frac === 'string' ? Number(frac) : 0;
  const progress = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  // Keep a clear gap between the full outline and the clockwise progress sector.
  const r = 4.95;
  let inner = '';
  if (progress === 1) {
    inner = `<circle cx="8" cy="8" r="${r}" fill="currentColor" stroke="none"/>`;
  } else if (progress > 0) {
    const angle = 2 * Math.PI * progress;
    const x = 8 + r * Math.sin(angle), y = 8 - r * Math.cos(angle);
    inner = `<path d="M8 8 L8 ${8 - r} A${r} ${r} 0 ${progress > .5 ? 1 : 0} 1 ${x} ${y} Z" fill="currentColor" stroke="none"/>`;
  }
  return `<svg class="ic pie" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.3"/>${inner}</svg>`;
}
