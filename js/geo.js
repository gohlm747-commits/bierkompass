/*
 * Geo-Hilfsfunktionen: Entfernung und Peilung zwischen zwei Punkten
 * ----------------------------------------------------------------
 * distance(): Haversine-Formel, Luftlinie in Metern auf der Erdkugel
 * bearing():  Richtung von A nach B in Grad (0 = Nord, 90 = Ost …)
 */
(function () {
  const R = 6371000; // Erdradius in Metern
  const rad = (d) => d * Math.PI / 180;

  function distance(lat1, lon1, lat2, lon2) {
    const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function bearing(lat1, lon1, lat2, lon2) {
    const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
    const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) -
      Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  // 0° -> "N", 45° -> "NE" usw.
  function cardinal(deg) {
    return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
  }

  // 340 -> "340 m", 1520 -> "1.52 km"
  function fmtDist(m) {
    return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(2) + ' km';
  }

  window.BK = window.BK || {};
  Object.assign(window.BK, { distance, bearing, cardinal, fmtDist });
})();
