// Leaflet/OpenStreetMap-Hilfen
import { loadScript } from './ui.js';

export async function createMap(el, { center = [49.1427, 9.2109], zoom = 11 } = {}) {
  await loadScript('/vendor/leaflet/leaflet.js');
  const L = window.L;
  const map = L.map(el, { scrollWheelZoom: true }).setView(center, zoom);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    referrerPolicy: 'strict-origin-when-cross-origin',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>-Mitwirkende',
  }).addTo(map);
  setTimeout(() => map.invalidateSize(), 100);
  return { L, map };
}

export function dotIcon(L, color, label = '') {
  return L.divIcon({
    className: 'dot-marker',
    html: `<span style="background:${color}">${label}</span>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}
