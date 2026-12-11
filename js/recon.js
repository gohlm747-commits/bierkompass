/*
 * RECON-Modul: Ziele (Kneipen, Bars, Biergärten) aus OpenStreetMap holen
 * ---------------------------------------------------------------------
 * 1. scan(): fragt die Overpass-API (Suchmaschine für OSM-Daten) nach allen
 *    Kneipen/Bars/Biergärten im Umkreis der eigenen Position.
 * 2. status(): wertet das OSM-Feld "opening_hours" (z. B. "Mo-Sa 17:00-01:00")
 *    mit der Bibliothek opening_hours.js aus -> geöffnet / geschlossen / unbekannt.
 */
(function () {
  // Mehrere öffentliche Overpass-Server: fällt einer aus, wird der nächste probiert
  const ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ];

  // Welche OSM-Kategorien als Ziel gelten, und ihr Kürzel im HUD
  const TYPES = { pub: 'PUB', bar: 'BAR', biergarten: 'BGT' };

  function buildQuery(lat, lon, radius) {
    // nwr = Punkte, Linien und Flächen; "out center" liefert für Gebäude den Mittelpunkt
    return `[out:json][timeout:25];
nwr["amenity"~"^(pub|bar|biergarten)$"](around:${radius},${lat},${lon});
out center tags;`;
  }

  async function scan(lat, lon, radius) {
    const body = 'data=' + encodeURIComponent(buildQuery(lat, lon, radius));
    let lastErr;
    for (const url of ENDPOINTS) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.json();
        return json.elements.map(toTarget).filter(Boolean);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  }

  // Rohes OSM-Element -> unser Ziel-Objekt
  function toTarget(el) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (lat == null || lon == null) return null;
    const t = el.tags || {};
    const ohRaw = t.opening_hours || null;
    let oh = null;
    if (ohRaw) {
      try {
        // Land "de" für Feiertage (PH); bei Fehlern im Eintrag bleibt oh = null
        oh = new opening_hours(ohRaw, { lat, lon, address: { country_code: 'de' } }, { mode: 0 });
      } catch (e) { oh = null; }
    }
    return {
      id: el.type + '/' + el.id,
      name: t.name || 'UNNAMED',
      type: TYPES[t.amenity] || 'TGT',
      lat, lon, ohRaw, oh,
    };
  }

  /**
   * Status eines Ziels zum Zeitpunkt "now":
   *  { code: 'open' | 'closed' | 'unknown', next: Date | null }
   */
  function status(target, now) {
    if (!target.oh) return { code: 'unknown', next: null };
    try {
      const open = target.oh.getState(now);
      const unknown = target.oh.getUnknown(now);   // z. B. "18:00+" = offenes Ende
      const next = target.oh.getNextChange(now) || null;
      if (unknown) return { code: 'unknown', next };
      return { code: open ? 'open' : 'closed', next };
    } catch (e) {
      return { code: 'unknown', next: null };
    }
  }

  window.BK = window.BK || {};
  window.BK.recon = { scan, status };
})();
