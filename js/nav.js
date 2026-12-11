/*
 * NAV-Modul: TERMINAL GUIDANCE (Kompass-Pfeil + Kamera/AR)
 * --------------------------------------------------------
 * 1. Kompass: Das iPhone liefert über "deviceorientation" die Blickrichtung
 *    (webkitCompassHeading = Grad ab Nord). iOS verlangt dafür eine Freigabe,
 *    die nur nach einem Tipp angefragt werden darf.
 * 2. Pfeil: Richtung zum nächsten Wegpunkt der Route (ca. 20 m voraus auf
 *    der Linie) minus eigene Blickrichtung = wohin der Pfeil zeigen muss.
 *    Ohne Route: Luftlinie zum Ziel.
 * 3. Kamera: Rückkamera per getUserMedia als Hintergrund, HUD darüber.
 *    Liegt das Ziel im Blickfeld, erscheint eine Zielmarkierung im Bild.
 */
(function () {
  const LOOKAHEAD = 20;   // m: so weit voraus auf der Route peilt der Pfeil
  const CAM_FOV = 60;     // ungefähres horizontales Sichtfeld der iPhone-Kamera (Grad)

  const nav = {
    open: false,
    cam: false,
    stream: null,
    heading: null,       // geglättete Blickrichtung in Grad
    headingAcc: null,    // Kompass-Genauigkeit (iOS), in Grad
    sensorOk: false,
    getData: null,       // Funktion aus app.js: liefert { fix, target, route }
    raf: null,
  };
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------
  // Sensoren
  // ---------------------------------------------------------------
  async function requestCompass() {
    // iOS 13+: Freigabe muss aktiv angefragt werden (Dialog "Bewegung & Ausrichtung")
    if (typeof DeviceOrientationEvent !== 'undefined' &&
        typeof DeviceOrientationEvent.requestPermission === 'function') {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res !== 'granted') throw new Error('DENIED');
    }
    window.addEventListener('deviceorientation', onOrientation, true);
    // Android/Chrome: "absolute" Variante liefert Richtung relativ zu Nord
    window.addEventListener('deviceorientationabsolute', onOrientation, true);
  }

  function onOrientation(e) {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number') {
      h = e.webkitCompassHeading;                    // iOS: direkt Grad ab Nord
      nav.headingAcc = e.webkitCompassAccuracy;
    } else if (e.absolute && typeof e.alpha === 'number') {
      h = 360 - e.alpha;                             // Android: alpha läuft gegen den Uhrzeigersinn
    }
    if (h == null || isNaN(h)) return;
    // Bildschirm gedreht (Querformat)? Dann Richtung korrigieren
    const scr = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    h = (h + scr + 360) % 360;
    nav.sensorOk = true;
    // Glätten, damit der Pfeil nicht zittert (Achtung beim Sprung 359° -> 0°)
    if (nav.heading == null) nav.heading = h;
    else nav.heading = (nav.heading + 0.25 * angleDiff(h, nav.heading) + 360) % 360;
  }

  // kleinste Differenz zweier Winkel, Ergebnis -180 … +180
  function angleDiff(a, b) {
    return ((a - b + 540) % 360) - 180;
  }

  // ---------------------------------------------------------------
  // Kamera
  // ---------------------------------------------------------------
  async function startCam() {
    // Ohne mediaDevices gibt es keinen Kamerazugriff: passiert z. B. in
    // In-App-Browsern (Link aus einer anderen App geöffnet) oder ohne HTTPS
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const e = new Error('Kein Kamerazugriff in diesem Browser. Seite direkt in Safari öffnen.');
      e.name = 'NO_MEDIADEVICES';
      throw e;
    }
    try {
      // getUserMedia direkt im Tipp aufrufen (iOS verlangt eine Nutzeraktion)
      const req = navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },  // Rückkamera
        audio: false,
      });
      setFault('OPTICS: CAMERA REQUESTED // warte auf Freigabe …', 'info');
      // Kommt nach 10 s keine Antwort, das sichtbar machen (statt still zu hängen)
      const timer = setTimeout(() => setFault('OPTICS FAULT: TIMEOUT // Keine Antwort vom Kamera-Zugriff (10 s). Screenshot an Claude schicken.'), 10000);
      try { nav.stream = await req; } finally { clearTimeout(timer); }
    } catch (e) {
      // Wunsch "Rückkamera" nicht erfüllbar (z. B. PC-Webcam)? Dann irgendeine Kamera
      if (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e;
      nav.stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
    const v = $('cam');
    v.muted = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('muted', '');
    v.srcObject = nav.stream;
    try { await v.play(); } catch (e) { setFault('OPTICS FAULT: PLAY ' + e.name + ' // Tippe erneut auf OPTICS'); }
    if (!v.paused) setFault(null);
    nav.cam = true;
    $('nav').classList.add('cam-on');
    $('nav-mode').textContent = 'AR // OPTICAL';
    $('btn-cam').classList.add('active');
    $('btn-cam').innerHTML = '&#9678; COMPASS ONLY';
  }

  function stopCam() {
    if (nav.stream) nav.stream.getTracks().forEach((t) => t.stop());
    nav.stream = null;
    nav.cam = false;
    $('cam').srcObject = null;
    $('nav').classList.remove('cam-on');
    $('nav-mode').textContent = 'COMPASS';
    $('btn-cam').classList.remove('active');
    $('btn-cam').innerHTML = '&#9673; OPTICS';
  }

  // ---------------------------------------------------------------
  // Steuergröße: wohin soll ich laufen?
  // ---------------------------------------------------------------
  function guidance() {
    const { fix, target, route } = nav.getData();
    if (!fix || !target) return null;

    let aim = { lat: target.lat, lon: target.lon };
    let remaining = BK.distance(fix.lat, fix.lon, target.lat, target.lon);
    let viaRoute = false;
    let speed = 1.3; // m/s, normales Gehtempo als Fallback

    if (route && route.line && route.line.length > 1) {
      const line = route.line;
      // 1. nächstgelegenen Punkt der Route finden
      let best = 0, bestD = Infinity;
      for (let i = 0; i < line.length; i++) {
        const d = BK.distance(fix.lat, fix.lon, line[i][0], line[i][1]);
        if (d < bestD) { bestD = d; best = i; }
      }
      // 2. ab dort LOOKAHEAD Meter voraus = Peilpunkt; Rest-Strecke aufsummieren
      let acc = 0, aimIdx = line.length - 1, rest = 0;
      for (let i = best; i < line.length - 1; i++) {
        const seg = BK.distance(line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]);
        if (acc < LOOKAHEAD) { acc += seg; aimIdx = i + 1; }
        rest += seg;
      }
      aim = { lat: line[aimIdx][0], lon: line[aimIdx][1] };
      remaining = bestD + rest;
      viaRoute = true;
      if (route.distance > 0 && route.duration > 0) speed = route.distance / route.duration;
    }

    const brg = BK.bearing(fix.lat, fix.lon, aim.lat, aim.lon);
    return { target, brg, remaining, eta: remaining / speed, viaRoute };
  }

  // ---------------------------------------------------------------
  // Darstellung (läuft ca. 60x pro Sekunde, solange NAV offen ist)
  // ---------------------------------------------------------------
  function frame() {
    if (!nav.open) return;
    nav.raf = requestAnimationFrame(frame);

    const g = guidance();
    const hdg = nav.heading ?? 0;
    $('rose').style.transform = `rotate(${-hdg}deg)`;
    $('nav-hdg').textContent = nav.sensorOk ? pad3(hdg) + '°' : '---°';

    if (!g) {
      $('nav-tgt').textContent = 'NO TARGET // RUN RECON';
      $('nav-arrow').style.opacity = 0.2;
      $('ar-mark').style.display = 'none';
      return;
    }
    const rel = angleDiff(g.brg, hdg);   // Winkel zwischen Blickrichtung und Ziel
    $('nav-arrow').style.opacity = 1;
    $('nav-arrow').style.transform = `rotate(${rel}deg)`;
    $('nav-arrow').classList.toggle('on-brg', Math.abs(rel) < 15);

    $('nav-tgt').textContent = g.target.callsign + ' ' + g.target.name.toUpperCase();
    $('nav-brg').textContent = pad3(g.brg) + '°';
    $('nav-dist').textContent = BK.fmtDist(g.remaining);
    const min = Math.max(1, Math.round(g.eta / 60));
    $('nav-eta').textContent = min + ' MIN';
    $('nav-src').textContent = g.viaRoute ? 'GUIDANCE: ROUTE WPT' : 'GUIDANCE: DIRECT (NO ROUTE)';

    let steer;
    if (nav.denied) steer = 'COMPASS ACCESS DENIED // ARROW = NORTH-UP';
    else if (!nav.sensorOk) steer = 'NO HEADING SENSOR // ARROW = NORTH-UP';
    else if (Math.abs(rel) < 15) steer = '▲ ON BEARING // PROCEED';
    else if (Math.abs(rel) > 150) steer = '▼ TURN AROUND';
    else steer = (rel < 0 ? '◀ TURN LEFT ' : 'TURN RIGHT ▶ ') + Math.round(Math.abs(rel)) + '°';
    $('nav-steer').textContent = steer;
    $('nav-steer').classList.toggle('ok', nav.sensorOk && Math.abs(rel) < 15);

    const cal = nav.headingAcc != null && (nav.headingAcc < 0 || nav.headingAcc > 25);
    $('nav-cal').classList.toggle('hidden', !cal);

    // AR-Zielmarkierung: nur wenn Ziel im Kamerabild liegt
    const mark = $('ar-mark');
    if (nav.cam && nav.sensorOk && Math.abs(rel) < CAM_FOV / 2) {
      mark.style.display = 'block';
      mark.style.left = (50 + (rel / (CAM_FOV / 2)) * 50) + '%';
      $('ar-dist').textContent = BK.fmtDist(g.remaining);
    } else {
      mark.style.display = 'none';
    }
  }

  const pad3 = (n) => String(Math.round(n) % 360).padStart(3, '0');

  // Kompassrose einmalig als SVG erzeugen (Striche alle 10°, Beschriftung alle 30°)
  function buildRose() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = $('rose');
    for (let d = 0; d < 360; d += 5) {
      const major = d % 30 === 0;
      const l = document.createElementNS(NS, 'line');
      l.setAttribute('x1', 100); l.setAttribute('x2', 100);
      l.setAttribute('y1', 6); l.setAttribute('y2', major ? 18 : d % 10 === 0 ? 13 : 10);
      l.setAttribute('transform', `rotate(${d} 100 100)`);
      l.setAttribute('class', major ? 'tk major' : 'tk');
      svg.appendChild(l);
      if (major) {
        const t = document.createElementNS(NS, 'text');
        t.setAttribute('x', 100); t.setAttribute('y', 30);
        t.setAttribute('transform', `rotate(${d} 100 100)`);
        t.setAttribute('class', d === 0 ? 'lb north' : 'lb');
        t.textContent = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[d] || String(d / 10).padStart(2, '0');
        svg.appendChild(t);
      }
    }
  }

  // ---------------------------------------------------------------
  // Öffnen / Schließen
  // ---------------------------------------------------------------
  async function openNav(withCam) {
    nav.open = true;
    $('nav').classList.remove('hidden');
    cancelAnimationFrame(nav.raf);
    frame();                      // Anzeige sofort starten, Sensor kommt dazu
    // Kamera UND Kompass im selben Tipp anfragen (beide Aufrufe laufen synchron an,
    // bevor irgendetwas abgewartet wird -> iOS zählt sie zum Tipp)
    if (withCam) toggleCam(true);
    try {
      await requestCompass();
    } catch (e) {
      nav.denied = true;
      setFault('COMPASS FAULT: ' + (e.name || 'DENIED') + ' // Bewegung & Ausrichtung nicht freigegeben. Tab schließen und neu öffnen.');
    }
  }

  function closeNav() {
    nav.open = false;
    cancelAnimationFrame(nav.raf);
    stopCam();
    $('nav').classList.add('hidden');
  }

  async function toggleCam(on) {
    on = on ?? !nav.cam;
    // Sofortige Rückmeldung, damit man sieht, dass der Tipp ankam
    setFault('OPTICS: TAP RECEIVED // ' + diag(), 'info');
    if (!on) return stopCam();
    try {
      await startCam();
    } catch (e) {
      stopCam();
      // Fehler sichtbar anzeigen, damit man ihn per Screenshot melden kann
      const hint = {
        NotAllowedError: 'Zugriff verweigert. iPhone: Einstellungen › Apps › Safari › Kamera › "Erlauben", Tab neu öffnen.',
        NotFoundError: 'Keine Kamera gefunden.',
        NotReadableError: 'Kamera wird von einer anderen App benutzt.',
        SecurityError: 'Kamera durch Sicherheitseinstellung blockiert.',
      }[e.name] || e.message;
      setFault('OPTICS FAULT: ' + e.name + ' // ' + hint);
    }
  }

  // Kurz-Diagnose: HTTPS? Kamera-Schnittstelle vorhanden?
  function diag() {
    return 'SEC:' + (window.isSecureContext ? 'OK' : 'NO') +
      ' MD:' + (navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? 'OK' : 'NO');
  }

  // Dauerhafte Fehlerzeile (wird nicht vom Bild-Update überschrieben)
  function setFault(msg, kind) {
    const el = $('nav-fault');
    if (!msg) { el.classList.add('hidden'); return; }
    el.textContent = msg;
    el.className = 'nav-fault' + (kind ? ' ' + kind : '');
  }

  function init(getData) {
    nav.getData = getData;
    buildRose();
    // Wichtig: Freigaben (Kompass/Kamera) direkt im Klick anfragen, sonst blockt iOS
    $('btn-nav').addEventListener('click', () => openNav(true));   // Kamera startet direkt mit
    $('btn-cam').addEventListener('click', () => toggleCam());
    $('nav-build').textContent = BK.BUILD + ' // ' + diag();
    $('btn-nav-exit').addEventListener('click', closeNav);
  }

  window.BK = window.BK || {};
  window.BK.nav = { init, openNav };
})();
