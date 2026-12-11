/*
 * BIERKOMPASS – Hauptprogramm (Phase 1: Karte + Position, Phase 2: Ziele, Phase 3: Route)
 * ===============================================================
 * Ablauf:
 *  1. Startbildschirm zeigt "Boot-Log". Tipp auf INITIATE MISSION.
 *  2. Karte (Leaflet + OpenStreetMap-Daten) wird aufgebaut.
 *  3. Der Browser wird nach dem GPS-Standort gefragt (Geolocation-API).
 *  4. Jede neue Position aktualisiert Marker, Genauigkeitskreis und HUD.
 *  5. Beim ersten Fix (und nach >500 m Bewegung) startet die RECON:
 *     Kneipen in der Nähe werden geladen und als Ziele angezeigt.
 *  6. Zum PRIORITY-Ziel (nächste offene Kneipe) wird automatisch die
 *     schnellste Fußroute berechnet (INGRESS ROUTE) und laufend aktualisiert.
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------
  // Konfiguration
  // ---------------------------------------------------------------
  const CONFIG = {
    // Startansicht, bevor das GPS eine Position hat (Deutschland-Mitte)
    fallbackCenter: [51.1657, 10.4515],
    fallbackZoom: 6,
    trackZoom: 17,
    // Standard-OpenStreetMap-Kacheln (kostenlos, ohne API-Key).
    // Der dunkle "Nachtsicht"-Look entsteht per CSS-Filter (siehe style.css).
    tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    tileAttribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    reconRadius: 1500,        // Suchradius in m
    reconRadiusWide: 4000,    // falls im kleinen Radius nichts gefunden wird
    rescanDistance: 500,      // nach so vielen Metern Bewegung neu aufklären
    rerouteDistance: 40,      // Route neu berechnen nach so vielen Metern Bewegung …
    rerouteMinInterval: 8000, // … aber höchstens alle 8 s (Fair-Use des Routing-Servers)
    arrivalRadius: 25,        // so nah dran = Ziel erreicht
  };

  // Gemeinsamer Zustand der App
  const state = {
    map: null,
    ownMarker: null,
    accCircle: null,
    lastFix: null,      // letzte GPS-Messung
    follow: true,       // Karte folgt automatisch der eigenen Position
    watchId: null,
    // Phase 2: Ziele
    targets: [],        // alle gefundenen Kneipen
    targetLayer: null,  // Kartenebene mit den Ziel-Markern
    lastScan: null,     // Ort der letzten Aufklärung
    scanning: false,
    listOpen: false,
    // Phase 3: Route
    route: null,        // { targetId, auto, data, origin, time }
    routeLayer: null,
    routing: false,
    routeAborted: false, // Nutzer hat ABORT gedrückt -> keine Auto-Route mehr
  };

  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------
  // Startbildschirm / Boot-Log
  // ---------------------------------------------------------------
  const BOOT_LINES = [
    'TAC-NAV BIOS v0.1 ........ OK',
    'THEATER MAP (OSM) ........ OK',
    'GRID REF: MGRS/WGS84 ..... OK',
    'TARGET DB (PUB/BAR) ...... STBY',
    'EXFIL ROUTING ............ STBY',
    'AWAITING OPERATOR AUTH_',
  ];

  function runBootLog() {
    const log = $('boot-log');
    let i = 0;
    const tick = () => {
      if (i >= BOOT_LINES.length) return;
      const line = BOOT_LINES[i++];
      const html = line.replace(/OK$/, '<span class="ok">OK</span>');
      log.innerHTML += html + '\n';
      setTimeout(tick, 180);
    };
    tick();
  }

  function bootLog(line) {
    $('boot-log').innerHTML += line + '\n';
  }

  // ---------------------------------------------------------------
  // Karte
  // ---------------------------------------------------------------
  function initMap() {
    state.map = L.map('map', {
      zoomControl: false,          // eigene Zoom-Knöpfe im HUD
      attributionControl: true,
    }).setView(CONFIG.fallbackCenter, CONFIG.fallbackZoom);
    state.map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
    state.map.attributionControl.addAttribution('Routing: <a href="https://routing.openstreetmap.de/about.html">FOSSGIS OSRM</a>');

    L.tileLayer(CONFIG.tileUrl, {
      attribution: CONFIG.tileAttribution,
      maxZoom: 19,
    }).addTo(state.map);

    state.routeLayer = L.layerGroup().addTo(state.map);   // unter den Zielen
    state.targetLayer = L.layerGroup().addTo(state.map);

    // Wenn der Nutzer die Karte selbst verschiebt: Auto-Verfolgung aus
    state.map.on('dragstart', () => setFollow(false));
  }

  // Eigener Marker: Raute mit Pulsring + Beschriftung "OWN POS"
  function ownPosIcon() {
    return L.divIcon({
      className: 'ownpos',
      html: '<span class="pulse"></span><span class="core"></span><span class="lbl">OWN POS</span>',
      iconSize: [0, 0],
    });
  }

  // ---------------------------------------------------------------
  // GPS / Geolocation
  // ---------------------------------------------------------------
  function startTracking() {
    if (!('geolocation' in navigator)) {
      showToast('GEOLOCATION NOT SUPPORTED // Dieses Gerät/der Browser liefert keinen Standort.');
      return;
    }
    setGpsStatus('acq', 'ACQUIRING');

    // watchPosition liefert laufend neue Positionen, solange die Seite offen ist
    state.watchId = navigator.geolocation.watchPosition(onFix, onFixError, {
      enableHighAccuracy: true,  // echtes GPS statt nur WLAN/Funkzelle
      maximumAge: 2000,          // max. 2 s alte Werte akzeptieren
      timeout: 20000,
    });
  }

  function onFix(pos) {
    const { latitude: lat, longitude: lon, accuracy, altitude, heading, speed } = pos.coords;
    const first = !state.lastFix;
    state.lastFix = { lat, lon, accuracy, altitude, heading, speed, time: pos.timestamp };

    const latlng = [lat, lon];
    if (!state.ownMarker) {
      state.accCircle = L.circle(latlng, {
        radius: accuracy, color: '#4dffb0', weight: 1, opacity: 0.6,
        fillColor: '#4dffb0', fillOpacity: 0.07, dashArray: '4 4', interactive: false,
      }).addTo(state.map);
      state.ownMarker = L.marker(latlng, { icon: ownPosIcon(), interactive: false }).addTo(state.map);
    } else {
      state.ownMarker.setLatLng(latlng);
      state.accCircle.setLatLng(latlng).setRadius(accuracy);
    }

    if (first) {
      state.map.setView(latlng, CONFIG.trackZoom, { animate: true });
    } else if (state.follow) {
      state.map.panTo(latlng, { animate: true });
    }

    // Unter 30 m Genauigkeit gilt die Position als "LOCK", sonst noch unsicher
    if (accuracy <= 30) setGpsStatus('lock', 'GPS LOCK');
    else setGpsStatus('acq', 'WEAK FIX');

    hideToast();
    updateReadouts();

    // Aufklärung beim ersten Fix bzw. wenn man sich weit genug bewegt hat
    if (!state.lastScan ||
        BK.distance(lat, lon, state.lastScan.lat, state.lastScan.lon) > CONFIG.rescanDistance) {
      runRecon();
    }
    updateTargetGeometry();
    if (state.listOpen) renderList();
    checkRoute();
  }

  function onFixError(err) {
    // Fehlercodes laut Geolocation-API: 1 = verweigert, 2 = nicht verfügbar, 3 = Timeout
    if (err.code === 1) {
      setGpsStatus('', 'DENIED');
      showToast('POSITION ACCESS DENIED // iPhone: Einstellungen › Datenschutz › Ortungsdienste › Safari-Websites › "Beim Verwenden" aktivieren, dann Seite neu laden.');
    } else if (err.code === 3) {
      setGpsStatus('acq', 'NO FIX');
      showToast('GPS TIMEOUT // Noch kein Signal. Unter freiem Himmel klappt es besser. Suche läuft weiter …', 'warn');
    } else {
      setGpsStatus('', 'NO FIX');
      showToast('POSITION UNAVAILABLE // ' + err.message, 'warn');
    }
  }

  // ---------------------------------------------------------------
  // RECON: Ziele laden, bewerten, anzeigen
  // ---------------------------------------------------------------
  async function runRecon() {
    if (state.scanning || !state.lastFix) return;
    state.scanning = true;
    const { lat, lon } = state.lastFix;
    state.lastScan = { lat, lon };

    // Sofort anzeigen, was vom letzten Mal gespeichert ist; danach frisch laden
    if (!state.targets.length) {
      const old = BK.recon.cached(lat, lon);
      if (old && old.length) applyTargets(old);
    }
    setReconState(state.targets.length ? 'CACHED INTEL // UPDATING …' : 'SCANNING …', 'acq');

    try {
      let found = await BK.recon.scan(lat, lon, CONFIG.reconRadius);
      if (found.length === 0) {
        setReconState('NO CONTACT // WIDENING …', 'acq');
        found = await BK.recon.scan(lat, lon, CONFIG.reconRadiusWide);
      }
      applyTargets(found);
      setReconState(found.length ? 'RECON COMPLETE' : 'NO CONTACT', found.length ? 'ok' : 'warn');
    } catch (e) {
      state.lastScan = null; // beim nächsten Fix erneut versuchen
      if (state.targets.length) {
        setReconState('CACHED INTEL // UPDATE FAILED', 'warn');
      } else {
        setReconState('RECON FAILED', 'err');
        showToast('RECON FAILED // Kneipendaten (Overpass-Server) nicht erreichbar. Tippe später auf RECON.', 'warn');
      }
    } finally {
      state.scanning = false;
    }
  }

  // Neue Zielliste übernehmen: Entfernungen, Rufzeichen, Status, Marker
  function applyTargets(found) {
    state.targets = found;
    updateTargetGeometry();
    // Rufzeichen T01, T02 … nach Entfernung vergeben
    state.targets.sort((a, b) => a.dist - b.dist);
    state.targets.forEach((t, i) => { t.callsign = 'T' + String(i + 1).padStart(2, '0'); });
    updateTargetStatus();
    renderMarkers();
    if (state.listOpen) renderList();
  }

  // Entfernung und Peilung von der eigenen Position zu jedem Ziel
  function updateTargetGeometry() {
    const f = state.lastFix;
    if (!f) return;
    for (const t of state.targets) {
      t.dist = BK.distance(f.lat, f.lon, t.lat, t.lon);
      t.brg = BK.bearing(f.lat, f.lon, t.lat, t.lon);
    }
  }

  // Öffnungsstatus neu berechnen (beim Laden und jede Minute)
  function updateTargetStatus() {
    const now = new Date();
    for (const t of state.targets) {
      const st = BK.recon.status(t, now);
      t.status = st.code;
      t.next = st.next;
    }
    // Priority Target = nächstgelegene geöffnete Kneipe
    const open = state.targets.filter((t) => t.status === 'open');
    const prio = open.reduce((best, t) => (!best || t.dist < best.dist ? t : best), null);
    state.targets.forEach((t) => { t.priority = t === prio; });

    autoEngage(prio);

    $('tgt').textContent = state.targets.length;
    $('tgt-open').textContent = open.length;
    $('tgt-count').textContent = state.targets.length;
  }

  function targetIcon(t) {
    const cls = 'tgt tgt-' + t.status + (t.priority ? ' prio' : '');
    const mark = t.status === 'unknown' ? '?' : '';
    const lbl = t.priority ? t.callsign + ' // PRIORITY' : t.callsign;
    return L.divIcon({
      className: '',
      html: `<div class="${cls}"><span class="box">${mark}</span><span class="tl">${lbl}</span></div>`,
      iconSize: [0, 0],
    });
  }

  function renderMarkers() {
    state.targetLayer.clearLayers();
    for (const t of state.targets) {
      t.marker = L.marker([t.lat, t.lon], {
        icon: targetIcon(t),
        zIndexOffset: t.priority ? 1000 : t.status === 'open' ? 500 : 0,
      });
      // Inhalt wird erst beim Öffnen erzeugt -> immer aktuelle Entfernung
      t.marker.bindPopup(() => targetCard(t), { className: 'tac-popup', maxWidth: 280, autoPanPaddingTopLeft: [20, 100], autoPanPaddingBottomRight: [70, 280] });
      t.marker.addTo(state.targetLayer);
    }
  }

  const STATUS_TXT = { open: 'ACTIVE // GEÖFFNET', closed: 'INACTIVE // GESCHLOSSEN', unknown: 'UNCONFIRMED // UNBEKANNT' };

  function fmtNext(t) {
    if (!t.next) return '';
    const d = t.next;
    const now = new Date();
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const sameDay = d.toDateString() === now.toDateString();
    const day = sameDay ? '' : ['SO', 'MO', 'DI', 'MI', 'DO', 'FR', 'SA'][d.getDay()] + ' ';
    if (t.status === 'open') return 'CLOSES ' + day + hm;
    if (t.status === 'closed') return 'OPENS ' + day + hm;
    return '';
  }

  // Inhalt der Zielkarte (Popup beim Antippen eines Ziels)
  function targetCard(t) {
    updateTargetGeometry();
    const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const brg = t.brg != null ? String(Math.round(t.brg)).padStart(3, '0') + '° ' + BK.cardinal(t.brg) : '---';
    return `
      <div class="card">
        <div class="card-head"><span>TGT ${t.callsign} // ${t.type}</span>${t.priority ? '<span class="prio-tag">PRIORITY</span>' : ''}</div>
        <div class="card-name">${esc(t.name)}</div>
        <div class="card-status st-${t.status}">${STATUS_TXT[t.status]}${fmtNext(t) ? ' // ' + fmtNext(t) : ''}</div>
        <div class="card-grid">
          <label>RNG</label><span>${t.dist != null ? BK.fmtDist(t.dist) : '---'}</span>
          <label>BRG</label><span>${brg}</span>
          <label>GRID</label><span>${BK.toMGRS(t.lat, t.lon)}</span>
          <label>HRS</label><span>${t.ohRaw ? esc(t.ohRaw) : 'NO INTEL'}</span>
        </div>
        ${state.route && state.route.targetId === t.id
          ? '<div class="card-btn on">&#9632; INGRESS ROUTE ACTIVE</div>'
          : `<button class="card-btn" data-engage="${t.id}">&#9656; ENGAGE // SET ROUTE</button>`}
      </div>`;
  }

  // Zielliste: nach Entfernung sortiert
  function renderList() {
    const ol = $('tgt-list');
    if (!state.targets.length) {
      ol.innerHTML = `<li class="empty">${state.scanning ? 'SCANNING …' : 'NO CONTACT'}</li>`;
      return;
    }
    const sorted = [...state.targets].sort((a, b) => a.dist - b.dist);
    ol.innerHTML = sorted.map((t) => `
      <li class="row st-${t.status}${t.priority ? ' prio' : ''}" data-id="${t.id}">
        <span class="cs">${t.callsign}</span>
        <span class="nm">${t.name.replace(/[&<>]/g, '')}</span>
        <span class="ty">${t.type}</span>
        <span class="rg">${BK.fmtDist(t.dist)}</span>
        <span class="bg">${String(Math.round(t.brg)).padStart(3, '0')}°</span>
      </li>`).join('');
  }

  function toggleList(open) {
    state.listOpen = open ?? !state.listOpen;
    $('tgt-panel').classList.toggle('hidden', !state.listOpen);
    $('btn-tgt').classList.toggle('active', state.listOpen);
    document.querySelector('.hud-bottom').classList.toggle('list-open', state.listOpen);
    if (state.listOpen) renderList();
  }

  function focusTarget(id) {
    const t = state.targets.find((x) => x.id === id);
    if (!t) return;
    setFollow(false);
    toggleList(false);
    state.map.setView([t.lat, t.lon], Math.max(state.map.getZoom(), 17));
    t.marker.openPopup();
  }

  function setReconState(text, kind) {
    const el = $('recon-state');
    el.textContent = text;
    el.className = 'rs-' + (kind || '');
  }

  // ---------------------------------------------------------------
  // INGRESS ROUTE: schnellster Fußweg zum Ziel
  // ---------------------------------------------------------------

  // Automatisch zum PRIORITY-Ziel routen (außer der Nutzer hat abgebrochen
  // oder selbst ein anderes Ziel gewählt)
  function autoEngage(prio) {
    if (!prio || state.routeAborted) return;
    if (!state.route || (state.route.auto && state.route.targetId !== prio.id)) {
      engage(prio, true);
    }
  }

  function engage(t, auto) {
    state.routeAborted = false;
    state.route = { targetId: t.id, auto, data: null, origin: null, time: 0 };
    computeRoute(true);
  }

  function abortRoute(manual) {
    state.route = null;
    state.routeLayer.clearLayers();
    $('route-bar').classList.add('hidden');
    document.querySelector('.hud-bottom').classList.remove('route-on');
    if (manual) state.routeAborted = true;
  }

  async function computeRoute(fit) {
    const r = state.route;
    const f = state.lastFix;
    if (!r || !f || state.routing) return;
    const t = state.targets.find((x) => x.id === r.targetId);
    if (!t) return abortRoute(false);

    state.routing = true;
    r.origin = { lat: f.lat, lon: f.lon };
    r.time = Date.now();
    if (!r.data) showRouteBar(t, null);
    try {
      const data = await BK.route.plan(r.origin, t);
      if (state.route !== r) return; // inzwischen abgebrochen/gewechselt
      r.data = data;
      drawRoute(data);
      showRouteBar(t, data);
      if (fit) {
        state.map.fitBounds(L.latLngBounds(data.line), {
          paddingTopLeft: [20, 100], paddingBottomRight: [70, 300], maxZoom: 18,
        });
      }
    } catch (e) {
      if (state.route === r) {
        $('rt-next').textContent = 'ROUTE FAILED // RETRY ON NEXT FIX';
        showToast('ROUTING FAILED // Routing-Server nicht erreichbar. Neuer Versuch bei Bewegung.', 'warn');
        r.time = 0; r.origin = null;
      }
    } finally {
      state.routing = false;
    }
  }

  // Bei jedem GPS-Fix: angekommen? weit genug gelaufen für eine neue Route?
  function checkRoute() {
    const r = state.route;
    const f = state.lastFix;
    if (!r || !f) return;
    const t = state.targets.find((x) => x.id === r.targetId);
    if (!t) return;

    if (t.dist != null && t.dist <= CONFIG.arrivalRadius) {
      abortRoute(true);
      showToast('TARGET REACHED // ON STATION AT ' + t.name.toUpperCase() + ' // MISSION ACCOMPLISHED. PROST!', 'ok');
      return;
    }
    const moved = r.origin ? BK.distance(f.lat, f.lon, r.origin.lat, r.origin.lon) : Infinity;
    if (moved > CONFIG.rerouteDistance && Date.now() - r.time > CONFIG.rerouteMinInterval) {
      computeRoute(false);
    }
  }

  function drawRoute(data) {
    state.routeLayer.clearLayers();
    // breite, halbtransparente Linie = Leuchteffekt; darüber die gestrichelte Linie
    L.polyline(data.line, { color: '#ffb020', weight: 10, opacity: 0.18, interactive: false }).addTo(state.routeLayer);
    L.polyline(data.line, { color: '#ffb020', weight: 3, opacity: 0.95, dashArray: '8 6', interactive: false }).addTo(state.routeLayer);
  }

  function showRouteBar(t, data) {
    $('route-bar').classList.remove('hidden');
    document.querySelector('.hud-bottom').classList.add('route-on');
    $('rt-tgt').textContent = t.callsign + ' ' + t.name.toUpperCase();
    $('rt-mode').textContent = state.route.auto ? 'AUTO // PRIORITY' : 'MANUAL';
    if (!data) {
      $('rt-dist').textContent = '---';
      $('rt-eta').textContent = '---';
      $('rt-arr').textContent = '--:--';
      $('rt-next').textContent = 'CALCULATING ROUTE …';
      return;
    }
    const min = Math.max(1, Math.round(data.duration / 60));
    const arr = new Date(Date.now() + data.duration * 1000);
    $('rt-dist').textContent = BK.fmtDist(data.distance);
    $('rt-eta').textContent = min + ' MIN';
    $('rt-arr').textContent = String(arr.getHours()).padStart(2, '0') + ':' + String(arr.getMinutes()).padStart(2, '0');
    const n = data.next;
    $('rt-next').textContent = n
      ? `NEXT WPT: ${n.dir}${n.road ? ' // ' + n.road.toUpperCase() : ''} IN ${BK.fmtDist(n.dist)}`
      : 'PROCEED TO TARGET';
  }

  // ---------------------------------------------------------------
  // HUD-Anzeigen
  // ---------------------------------------------------------------
  function updateReadouts() {
    const f = state.lastFix;
    if (!f) return;
    $('lat').textContent = fmtDeg(f.lat, 'N', 'S');
    $('lon').textContent = fmtDeg(f.lon, 'E', 'W');
    $('mgrs').textContent = window.BK.toMGRS(f.lat, f.lon);
    $('acc').textContent = '±' + Math.round(f.accuracy) + ' m';
    $('alt').textContent = f.altitude != null ? Math.round(f.altitude) + ' m' : '--- m';
    // heading/speed liefert das iPhone nur, wenn man sich bewegt
    $('hdg').textContent = (f.heading != null && !isNaN(f.heading))
      ? String(Math.round(f.heading)).padStart(3, '0') + '°' : '---°';
    $('spd').textContent = f.speed != null ? (f.speed * 3.6).toFixed(1) + ' km/h' : '-- km/h';
  }

  function fmtDeg(v, pos, neg) {
    return Math.abs(v).toFixed(5) + '°' + (v >= 0 ? pos : neg);
  }

  // Alter des letzten Fixes + Uhr im militärischen DTG-Format, jede Sekunde
  function tickClock() {
    $('dtg').textContent = dtg(new Date());
    if (state.lastFix) {
      const s = Math.round((Date.now() - state.lastFix.time) / 1000);
      $('fix-age').textContent = 'LAST FIX: ' + (s < 1 ? 'NOW' : s + 's AGO');
    }
  }

  // Date-Time-Group, z. B. "112003Z DEC 26" (Tag, Stunde, Minute, Zeitzone Zulu=UTC, Monat, Jahr)
  function dtg(d) {
    const p = (n) => String(n).padStart(2, '0');
    const mon = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][d.getUTCMonth()];
    return `${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}Z ${mon} ${String(d.getUTCFullYear()).slice(-2)}`;
  }

  function setGpsStatus(cls, text) {
    $('gps-status').className = 'status ' + cls;
    $('gps-text').textContent = text;
  }

  function setFollow(on) {
    state.follow = on;
    const tag = $('track-mode');
    tag.textContent = on ? 'TRACK: AUTO' : 'TRACK: MANUAL';
    tag.classList.toggle('manual', !on);
    $('btn-recenter').classList.toggle('off', on);
  }

  let toastTimer = null;
  function showToast(msg, kind) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    if (kind === 'warn' || kind === 'ok') toastTimer = setTimeout(hideToast, 8000);
  }
  function hideToast() { $('toast').classList.add('hidden'); }

  // ---------------------------------------------------------------
  // Bedienelemente
  // ---------------------------------------------------------------
  function bindControls() {
    $('btn-recenter').addEventListener('click', () => {
      setFollow(true);
      if (state.lastFix) state.map.setView([state.lastFix.lat, state.lastFix.lon], Math.max(state.map.getZoom(), 16));
    });
    $('btn-zoom-in').addEventListener('click', () => state.map.zoomIn());
    $('btn-tgt').addEventListener('click', () => toggleList());
    $('btn-recon').addEventListener('click', () => {
      if (!state.lastFix) return showToast('NO FIX // Ohne eigene Position keine Aufklärung.', 'warn');
      state.lastScan = null;
      state.routeAborted = false; // Auto-Route zum PRIORITY-Ziel wieder erlauben
      runRecon();
    });
    $('btn-abort').addEventListener('click', () => abortRoute(true));
    // ENGAGE-Knopf in der Zielkarte (Popup) – Popups entstehen dynamisch,
    // deshalb lauschen wir auf Klicks im ganzen Dokument
    document.addEventListener('click', (e) => {
      const b = e.target.closest('[data-engage]');
      if (!b) return;
      const t = state.targets.find((x) => x.id === b.dataset.engage);
      if (t) { state.map.closePopup(); engage(t, false); }
    });
    // Klick auf eine Zeile der Zielliste
    $('tgt-list').addEventListener('click', (e) => {
      const row = e.target.closest('li[data-id]');
      if (row) focusTarget(row.dataset.id);
    });
    $('btn-zoom-out').addEventListener('click', () => state.map.zoomOut());

    $('btn-start').addEventListener('click', () => {
      $('btn-start').disabled = true;
      bootLog('<span class="ok">AUTHORIZED.</span> REQUESTING POSITION FIX …');
      startTracking();
      setTimeout(() => {
        $('boot').classList.add('gone');
        state.map.invalidateSize();
      }, 600);
    });
  }

  // ---------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------
  document.addEventListener('DOMContentLoaded', () => {
    initMap();
    bindControls();
    // NAV-Modul bekommt eine Funktion, mit der es jederzeit die aktuelle Lage abfragt:
    // Ziel = Routenziel, sonst PRIORITY, sonst nächstes Ziel
    BK.nav.init(() => {
      const rt = state.route;
      const target = (rt && state.targets.find((t) => t.id === rt.targetId)) ||
        state.targets.find((t) => t.priority) ||
        [...state.targets].sort((a, b) => a.dist - b.dist)[0] || null;
      return { fix: state.lastFix, target, route: rt && rt.data };
    });
    setFollow(true);
    runBootLog();
    tickClock();
    setInterval(tickClock, 1000);
    // Öffnungsstatus jede Minute neu bewerten (Kneipen öffnen/schließen)
    setInterval(() => {
      if (!state.targets.length) return;
      const sig = () => state.targets.map((t) => t.status + t.priority).join();
      const before = sig();
      updateTargetStatus();
      if (sig() !== before) renderMarkers(); // nur neu zeichnen, wenn sich etwas geändert hat
      if (state.listOpen) renderList();
    }, 60000);

    if (!window.isSecureContext) {
      showToast('INSECURE CONTEXT // Standort funktioniert nur über HTTPS.', 'warn');
    }
  });
})();
