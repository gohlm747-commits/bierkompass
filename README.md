# BIERKOMPASS // TAC-NAV

Taktischer Kneipenfinder als Web-App (PWA) fürs iPhone. Lernprojekt zum Thema Vibe Coding.

## Aufbau
- `index.html` – Grundgerüst: Karte, HUD-Overlays, Startbildschirm
- `css/style.css` – taktisches Design (Farben, HUD, Marker)
- `js/app.js` – Logik: Karte, GPS-Verfolgung, HUD-Anzeigen
- `js/mgrs.js` – Umrechnung GPS → MGRS-Gitterkoordinaten
- `vendor/leaflet/` – Kartenbibliothek Leaflet (lokal eingebunden)

## Roadmap
1. ✅ Karte mit eigener Position
2. Kneipen in der Nähe (OSM Overpass), geöffnet/geschlossen
3. Kürzester Fußweg zur nächsten Kneipe
4. Kompass-Pfeil
5. Kamera-Modus mit Pfeil
6. Feinschliff
7. Installation auf dem Homescreen (PWA)

## Lokal testen
`python3 -m http.server` im Ordner starten und `http://localhost:8000` öffnen.
Kartendaten © OpenStreetMap-Mitwirkende, Kartenstil © CARTO.
