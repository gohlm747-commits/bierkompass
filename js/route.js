/*
 * ROUTE-Modul: schnellster Fußweg von A nach B
 * --------------------------------------------
 * Nutzt den kostenlosen OSRM-Routing-Server der FOSSGIS (derselbe, den
 * openstreetmap.org verwendet) mit dem Fußgänger-Profil. Kein API-Key nötig,
 * aber Fair-Use: höchstens 1 Anfrage pro Sekunde.
 *
 * Antwort: Linie (GeoJSON), Länge in m, Dauer in s und die Abbiege-Schritte.
 */
(function () {
  const BASE = 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/';

  async function plan(from, to) {
    // OSRM erwartet "Länge,Breite" (lon,lat) – nicht umgekehrt!
    const coords = `${from.lon},${from.lat};${to.lon},${to.lat}`;
    const url = BASE + coords + '?overview=full&geometries=geojson&steps=true';
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    if (json.code !== 'Ok' || !json.routes?.length) throw new Error(json.code || 'NO ROUTE');

    const r = json.routes[0];
    const steps = r.legs[0].steps;
    return {
      // GeoJSON liefert [lon, lat], Leaflet will [lat, lon]
      line: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
      distance: r.distance,   // Meter
      duration: r.duration,   // Sekunden (Gehtempo des Profils)
      next: nextManeuver(steps),
    };
  }

  // Nächste Abbiege-Anweisung, z. B. { dir: 'LEFT', road: 'Königstraße', dist: 120 }
  function nextManeuver(steps) {
    if (!steps || steps.length < 2) return null;
    const s = steps[1];
    const m = s.maneuver || {};
    const DIR = {
      left: 'LEFT', right: 'RIGHT', 'slight left': 'BEAR LEFT', 'slight right': 'BEAR RIGHT',
      'sharp left': 'HARD LEFT', 'sharp right': 'HARD RIGHT', straight: 'STRAIGHT', uturn: 'U-TURN',
    };
    let dir = DIR[m.modifier] || 'PROCEED';
    if (m.type === 'arrive') dir = 'ARRIVE';
    return { dir, road: s.name || '', dist: steps[0].distance };
  }

  window.BK = window.BK || {};
  window.BK.route = { plan };
})();
