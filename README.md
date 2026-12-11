# BIERKOMPASS // TAC-NAV

Taktischer Kneipenfinder als Web-App (PWA) fürs iPhone. Lernprojekt zum Thema Vibe Coding.

## Aufbau
- `index.html` – Grundgerüst: Karte, HUD-Overlays, Startbildschirm
- `css/style.css` – taktisches Design (Farben, HUD, Marker)
- `js/app.js` – Logik: Karte, GPS-Verfolgung, HUD-Anzeigen
- `js/mgrs.js` – Umrechnung GPS → MGRS-Gitterkoordinaten
- `js/geo.js` – Entfernung und Peilung zwischen zwei Punkten
- `js/recon.js` – Kneipen über die Overpass-API laden, Öffnungszeiten auswerten
- `js/route.js` – schnellste Fußroute über den OSRM-Server der FOSSGIS
- `js/nav.js` – Kompass-Pfeil und Kamera-Modus (Terminal Guidance)
- `vendor/` – Bibliotheken: Leaflet (Karte), opening_hours.js + SunCalc (Öffnungszeiten)

## Roadmap
1. ✅ Karte mit eigener Position
2. ✅ Kneipen in der Nähe (OSM Overpass), geöffnet/geschlossen
3. ✅ Kürzester Fußweg zur nächsten Kneipe
4. ✅ Kompass-Pfeil
5. ✅ Kamera-Modus mit Pfeil
6. Feinschliff
7. Installation auf dem Homescreen (PWA)

## Lokal testen
`python3 -m http.server` im Ordner starten und `http://localhost:8000` öffnen.
Kartendaten © OpenStreetMap-Mitwirkende, Kartenstil © CARTO.
