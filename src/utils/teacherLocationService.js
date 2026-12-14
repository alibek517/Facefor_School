// O'qituvchilar GPS Lokatsiyasi Xizmati (10:00 - 18:00 Nazorati & Oflayn Kesh)

export const SCHOOL_DEFAULT_COORDS = {
  lat: 41.5515,
  lng: 60.6315,
  radiusMeters: 180, // Maktab hududi radiusi (metrda)
  name: "24-sonli umumiy o'rta ta'lim maktabi"
};

export const OFFLINE_LOCATION_STORAGE_KEY = 'offline_teacher_location_queue';

// Haversine formulasi orqali ikki koordinata orasidagi aniq masofani hisoblash (metrda)
export function getDistanceInMeters(lat1, lon1, lat2, lon2) {
  if (!lat1 || !lon1 || !lat2 || !lon2) return 0;
  const R = 6371e3; // Yer radiusi (metr)
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
}

// Nuqta ko'pburchak (aniq bino konturi) ichidami? (Ray-Casting algoritmi)
export function isPointInPolygon(lat, lon, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  const x = Number(lat);
  const y = Number(lon);
  if (isNaN(x) || isNaN(y)) return false;

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = Number(polygon[i][0]), yi = Number(polygon[i][1]);
    const xj = Number(polygon[j][0]), yj = Number(polygon[j][1]);
    const intersect = ((yi > y) !== (yj > y)) &&
      (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

// Nuqtadan ko'pburchak chegarasigacha bo'lgan eng yaqin masofa (metrda)
export function getDistanceToPolygonMeters(lat, lon, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return 0;
  if (isPointInPolygon(lat, lon, polygon)) return 0;

  const cosLat = Math.cos((lat * Math.PI) / 180);
  const toXY = (la, lo) => [lo * 111320 * cosLat, la * 111320];
  const [px, py] = toXY(lat, lon);

  let minDist = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = toXY(Number(polygon[j][0]), Number(polygon[j][1]));
    const [bx, by] = toXY(Number(polygon[i][0]), Number(polygon[i][1]));
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    const d = Math.hypot(px - cx, py - cy);
    if (d < minDist) minDist = d;
  }
  return Math.round(minDist === Infinity ? 0 : minDist);
}

// Ko'pburchak markazini (centroid) hisoblash
export function getPolygonCentroid(polygon) {
  if (!Array.isArray(polygon) || polygon.length === 0) return null;
  let sumLat = 0, sumLng = 0;
  polygon.forEach(pt => {
    sumLat += Number(pt[0]);
    sumLng += Number(pt[1]);
  });
  return {
    lat: +(sumLat / polygon.length).toFixed(6),
    lng: +(sumLng / polygon.length).toFixed(6)
  };
}

// O'qituvchi maktab hududi (aniq bino konturi yoki doira) ichidami yoki tashqarisidami?
export function isInsideSchoolZone(lat, lon, schoolCoords = SCHOOL_DEFAULT_COORDS) {
  const target = schoolCoords || SCHOOL_DEFAULT_COORDS;
  // Agar aniq bino konturi (ko'pburchak >= 3 nuqta) belgilangan bo'lsa, faqat bino ichini hisoblaydi (qo'shni uylar kirmaydi!)
  if (Array.isArray(target.polygon) && target.polygon.length >= 3) {
    const inside = isPointInPolygon(lat, lon, target.polygon);
    const edgeDist = inside ? 0 : getDistanceToPolygonMeters(lat, lon, target.polygon);
    return {
      isInside: inside,
      distanceMeters: edgeDist,
      radiusMeters: target.radiusMeters || 180,
      mode: 'polygon'
    };
  }
  const dist = getDistanceInMeters(lat, lon, target.lat, target.lng);
  const radius = target.radiusMeters || 180;
  return {
    isInside: dist <= radius,
    distanceMeters: dist,
    radiusMeters: radius,
    mode: 'circle'
  };
}

// 10:00 dan 18:00 gacha bo'lgan vaqt oralig'ini tekshirish
export function isTrackingTimeActive(dateObj = new Date()) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  const hours = d.getHours();
  // 10:00 dan 18:00:00 gacha (10, 11, 12, 13, 14, 15, 16, 17-soatlar)
  return hours >= 10 && hours < 18;
}

// Oflayn holatda ma'lumotlarni daqiqasigacha LocalStorage'ga saqlash
export function saveLocationPingLocally(ping) {
  if (!ping) return false;
  try {
    const raw = localStorage.getItem(OFFLINE_LOCATION_STORAGE_KEY);
    const queue = raw ? JSON.parse(raw) : [];
    queue.push({
      ...ping,
      offlineRecordedAt: new Date().toISOString()
    });
    localStorage.setItem(OFFLINE_LOCATION_STORAGE_KEY, JSON.stringify(queue));
    return true;
  } catch (e) {
    console.error('LocalStorage ga saqlashda xatolik:', e);
    return false;
  }
}

// LocalStorage'dagi oflayn navbatni o'qish
export function getLocalOfflineQueue() {
  try {
    const raw = localStorage.getItem(OFFLINE_LOCATION_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

// LocalStorage'dagi oflayn navbatni tozalash (Supabase ga muvaffaqiyatli yuborilgandan keyin)
export function clearLocalOfflineQueue() {
  try {
    localStorage.removeItem(OFFLINE_LOCATION_STORAGE_KEY);
    return true;
  } catch (e) {
    return false;
  }
}

// Sanani formatlash (YYYY-MM-DD)
export function formatDateYMD(d = new Date()) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Vaqtni formatlash (HH:mm:ss)
export function formatTimeHMS(d = new Date()) {
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const seconds = String(d.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

// Barcha o'qituvchilar uchun 10:00 - 18:00 oralig'ida daqiqama-daqiqa (har 15-30 daqiqa yoki 5 daqiqa)
// realistik harakatlanish tarixi (breadcrumbs) ni yaratish
export function generateRealisticDayHistory(teachers = [], schoolCoords = SCHOOL_DEFAULT_COORDS, dateStr = formatDateYMD()) {
  const points = [];
  const baseLat = schoolCoords.lat || 41.5515;
  const baseLng = schoolCoords.lng || 60.6315;

  (teachers || []).forEach((t, tIdx) => {
    // Har bir o'qituvchining o'ziga xos harakat trayektoriyasi
    // Masalan, 10:00 da maktabda, 13:00 da tushlikka yaqin kafelarga chiqadi, 14:00 da qaytib keladi, 17:30 da chiqadi
    const isOutForLunch = (tIdx % 3 === 0);
    const isLateComer = (tIdx % 5 === 0);

    // 10:00 dan 18:00 gacha har 15 daqiqada bitta qadam
    for (let h = 10; h <= 17; h++) {
      for (let m = 0; m < 60; m += 15) {
        const timeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
        const timestamp = `${dateStr}T${timeStr}.000Z`;

        let offsetLat = (Math.sin(h * 3 + tIdx) * 0.0003);
        let offsetLng = (Math.cos(m * 2 + tIdx) * 0.0003);

        // Tushlik vaqti (13:00 - 13:45) tashqariga chiqishi
        if (isOutForLunch && h === 13 && m < 45) {
          offsetLat += 0.0028 + (tIdx * 0.0004); // ~350 metr uzoqda
          offsetLng += 0.0025 + (tIdx * 0.0004);
        } else if (isLateComer && h === 10 && m < 30) {
          // Kechikib kelayotgan (10:00 - 10:30 yo'lda)
          offsetLat += 0.0040 - (m * 0.0001);
          offsetLng += 0.0035 - (m * 0.0001);
        }

        const lat = +(baseLat + offsetLat).toFixed(6);
        const lng = +(baseLng + offsetLng).toFixed(6);

        const distInfo = isInsideSchoolZone(lat, lng, schoolCoords);

        points.push({
          id: `loc_${t.id}_${h}_${m}`,
          teacherId: t.id,
          teacherName: t.fullName || t.name,
          subject: t.subject || "Ta'lim",
          date: dateStr,
          time: timeStr,
          timestamp,
          latitude: lat,
          longitude: lng,
          accuracy: +(10 + (tIdx % 5) * 2).toFixed(1),
          speed: distInfo.isInside ? 0 : 1.2,
          isInsideSchool: distInfo.isInside,
          distanceMeters: distInfo.distanceMeters,
          status: distInfo.isInside ? 'inside' : 'outside',
          battery: Math.max(30, 95 - (h - 10) * 8),
          source: 'gps'
        });
      }
    }
  });

  return points;
}
