/*
 * MGRS-Umrechnung (Military Grid Reference System)
 * ------------------------------------------------
 * Wandelt GPS-Koordinaten (Breite/Länge, WGS84) in das militärische
 * Gitter-Meldesystem um, z. B. "32U MU 12345 67890".
 *
 * Ablauf: Breite/Länge -> UTM (Zone + Ost-/Nordwert in Metern)
 *         -> MGRS (Zone + Breitenband + 100-km-Quadrat + Ost/Nord im Quadrat)
 */
(function () {
  const a = 6378137.0;              // WGS84 Äquatorradius (m)
  const f = 1 / 298.257223563;      // WGS84 Abplattung
  const k0 = 0.9996;                // UTM Maßstabsfaktor
  const e2 = f * (2 - f);           // Exzentrizität²
  const ep2 = e2 / (1 - e2);        // zweite Exzentrizität²

  const BANDS = 'CDEFGHJKLMNPQRSTUVWXX';
  const COL_SETS = ['STUVWXYZ', 'ABCDEFGH', 'JKLMNPQR']; // index = zone % 3
  const ROW_LETTERS = 'ABCDEFGHJKLMNPQRSTUV';

  function utmZone(lat, lon) {
    let zone = Math.floor((lon + 180) / 6) + 1;
    // Sonderfälle Norwegen / Spitzbergen
    if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) zone = 32;
    if (lat >= 72 && lat < 84) {
      if (lon >= 0 && lon < 9) zone = 31;
      else if (lon >= 9 && lon < 21) zone = 33;
      else if (lon >= 21 && lon < 33) zone = 35;
      else if (lon >= 33 && lon < 42) zone = 37;
    }
    return zone;
  }

  function toUTM(lat, lon) {
    const zone = utmZone(lat, lon);
    const lon0 = ((zone - 1) * 6 - 180 + 3) * Math.PI / 180;
    const phi = lat * Math.PI / 180;
    const lam = lon * Math.PI / 180;

    const sin = Math.sin(phi), cos = Math.cos(phi), tan = Math.tan(phi);
    const N = a / Math.sqrt(1 - e2 * sin * sin);
    const T = tan * tan;
    const C = ep2 * cos * cos;
    const A = cos * (lam - lon0);

    const e4 = e2 * e2, e6 = e4 * e2;
    const M = a * (
      (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi -
      (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * phi) +
      (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * phi) -
      (35 * e6 / 3072) * Math.sin(6 * phi)
    );

    const easting = k0 * N * (A + (1 - T + C) * A ** 3 / 6 +
      (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
    let northing = k0 * (M + N * tan * (A * A / 2 +
      (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 +
      (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
    if (lat < 0) northing += 10000000;

    return { zone, easting, northing };
  }

  /** Liefert z. B. "32U MU 12345 67890" (1-m-Genauigkeit) */
  function toMGRS(lat, lon) {
    if (lat < -80 || lat > 84) return 'N/A (POLAR)';
    const { zone, easting, northing } = toUTM(lat, lon);
    const band = BANDS[Math.floor((lat + 80) / 8)];

    const colLetter = COL_SETS[zone % 3][Math.floor(easting / 100000) - 1];
    const rowOffset = zone % 2 === 0 ? 5 : 0;
    const rowLetter = ROW_LETTERS[(Math.floor(northing / 100000) + rowOffset) % 20];

    const e = String(Math.floor(easting % 100000)).padStart(5, '0');
    const n = String(Math.floor(northing % 100000)).padStart(5, '0');
    return `${zone}${band} ${colLetter}${rowLetter} ${e} ${n}`;
  }

  window.BK = window.BK || {};
  window.BK.BUILD = 'v0.4.2';   // Versionsnummer, wird im HUD angezeigt
  window.BK.toMGRS = toMGRS;
})();
