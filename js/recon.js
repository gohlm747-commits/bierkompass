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
    'https://overpass.kumi.systems/api/interpreter',
  ];
  const CACHE_KEY = 'bk_recon_cache_v1';
  const CACHE_MAX_AGE = 24 * 3600 * 1000;  // 24 h
  const CACHE_MAX_DIST = 1000;             // m: Cache nur nutzen, wenn man nah am alten Ort ist

  // Welche OSM-Kategorien als Ziel gelten, und ihr Kürzel im HUD
  const TYPES = { pub: 'PUB', bar: 'BAR', biergarten: 'BGT' };

  function buildQuery(lat, lon, radius) {
    // nwr = Punkte, Linien und Flächen; "out center" liefert für Gebäude den Mittelpunkt
    return `[out:json][timeout:15];
nwr["amenity"~"^(pub|bar|biergarten)$"](around:${radius},${lat},${lon});
out center tags;`;
  }

  /*
   * Alle Server gleichzeitig fragen ("Wettrennen"): die schnellste Antwort
   * gewinnt, die anderen Anfragen werden abgebrochen. Das Ergebnis wird im
   * Browser gespeichert (localStorage), damit es beim nächsten Start sofort da ist.
   */
  async function scan(lat, lon, radius) {
    const body = 'data=' + encodeURIComponent(buildQuery(lat, lon, radius));
    const ctrls = ENDPOINTS.map(() => new AbortController());
    const timer = setTimeout(() => ctrls.forEach((c) => c.abort()), 20000);
    try {
      const json = await Promise.any(ENDPOINTS.map(async (url, i) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
          signal: ctrls[i].signal,
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const j = await res.json();
        ctrls.forEach((c, k) => { if (k !== i) c.abort(); }); // Verlierer abbrechen
        return j;
      }));
      saveCache(lat, lon, json.elements);
      return json.elements.map(toTarget).filter(Boolean);
    } catch (e) {
      throw (e.errors && e.errors[0]) || e;   // AggregateError -> erster Fehler
    } finally {
      clearTimeout(timer);
    }
  }

  function saveCache(lat, lon, elements) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ lat, lon, time: Date.now(), elements }));
    } catch (e) { /* Speicher voll/privat: egal */ }
  }

  // Gespeicherte Ziele vom letzten Mal, wenn frisch und in der Nähe – sonst null
  function cached(lat, lon) {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (!c || Date.now() - c.time > CACHE_MAX_AGE) return null;
      if (BK.distance(lat, lon, c.lat, c.lon) > CACHE_MAX_DIST) return null;
      return c.elements.map(toTarget).filter(Boolean);
    } catch (e) { return null; }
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
  window.BK.recon = { scan, status, cached };
})();
