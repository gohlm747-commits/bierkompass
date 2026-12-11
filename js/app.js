/*
 * BIERKOMPASS – Hauptprogramm (Phase 1: Karte + eigene Position)
 * ===============================================================
 * Ablauf:
 *  1. Startbildschirm zeigt "Boot-Log". Tipp auf INITIATE MISSION.
 *  2. Karte (Leaflet + OpenStreetMap-Daten) wird aufgebaut.
 *  3. Der Browser wird nach dem GPS-Standort gefragt (Geolocation-API).
 *  4. Jede neue Position aktualisiert Marker, Genauigkeitskreis und HUD.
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
    // Dunkle Kartenkacheln (Daten: OpenStreetMap, Stil: CARTO)
    tileUrl: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    tileAttribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
  };

  // Gemeinsamer Zustand der App
  const state = {
    map: null,
    ownMarker: null,
    accCircle: null,
    lastFix: null,      // letzte GPS-Messung
    follow: true,       // Karte folgt automatisch der eigenen Position
    watchId: null,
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

    L.tileLayer(CONFIG.tileUrl, {
      attribution: CONFIG.tileAttribution,
      subdomains: 'abcd',
      maxZoom: 20,
    }).addTo(state.map);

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
    if (kind === 'warn') toastTimer = setTimeout(hideToast, 8000);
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
    setFollow(true);
    runBootLog();
    tickClock();
    setInterval(tickClock, 1000);

    if (!window.isSecureContext) {
      showToast('INSECURE CONTEXT // Standort funktioniert nur über HTTPS.', 'warn');
    }
  });
})();
