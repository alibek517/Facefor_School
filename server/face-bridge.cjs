const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');

function sendJsonResponse(req, res, payload, statusCode = 200) {
  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (jsonBuf.length > 1024 && acceptEncoding.includes('gzip')) {
    zlib.gzip(jsonBuf, (err, compressed) => {
      if (err || !compressed) {
        res.writeHead(statusCode, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': jsonBuf.length
        });
        res.end(jsonBuf);
        return;
      }
      res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'gzip',
        'Vary': 'Accept-Encoding',
        'Content-Length': compressed.length
      });
      res.end(compressed);
    });
    return;
  }
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': jsonBuf.length
  });
  res.end(jsonBuf);
}

// Global xatoliklarni ushlab qolish (server to'xtab qolmasligi uchun)
process.on('uncaughtException', (err) => {
  console.warn('[SERVER uncaughtException]', err?.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.warn('[SERVER unhandledRejection]', reason?.message || reason);
});

let cloudflareProcess = null;
let currentTunnelUrl = null;
let lastPublishedTunnelUrl = null;
let lastPublishedAt = 0;

const RELAY_URLS = [
  'https://ntfy.envs.net/maktab_bridge_alibek517',
  'https://ntfy.sh/maktab_bridge_alibek517'
];

async function publishTunnelToRelay(url, force = false) {
  if (!url) return;
  const now = Date.now();
  // Rate-limit (429) ga tushmaslik uchun: faqat URL o'zgarganda yoki 3 soatda 1 marta yuboramiz!
  if (!force && url === lastPublishedTunnelUrl && (now - lastPublishedAt) < 3 * 60 * 60 * 1000) {
    return;
  }
  let anySuccess = false;
  for (const relayUrl of RELAY_URLS) {
    try {
      const res = await fetch(relayUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'Cache': 'yes' },
        body: url
      });
      if (res && res.ok) {
        anySuccess = true;
        console.log(`[DISCOVERY RELAY] Faol tunnel manzili e'lon qilindi (${relayUrl}): ${url}`);
      }
    } catch (e) {}
  }
  if (anySuccess) {
    lastPublishedTunnelUrl = url;
    lastPublishedAt = Date.now();
  }
}

function startCloudflareTunnel() {
  const exePath = path.join(__dirname, 'cloudflared.exe');
  if (!fs.existsSync(exePath)) {
    console.log('[TUNNEL] cloudflared.exe topilmadi, faqat lokal rejimda ishlaydi.');
    return;
  }

  try {
    if (cloudflareProcess) {
      try { cloudflareProcess.kill(); } catch (e) {}
    }

    cloudflareProcess = spawn(exePath, ['tunnel', '--url', `http://localhost:${CONFIG.BRIDGE_PORT}`], {
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const handleOutput = (chunk) => {
      const text = chunk.toString();
      const match = text.match(/https:\/\/([a-zA-Z0-9-]+)\.trycloudflare\.com/);
      if (match && match[1] && match[1] !== 'api' && match[0] !== currentTunnelUrl) {
        currentTunnelUrl = match[0];
        console.log(`=======================================================`);
        console.log(`🌍 [GLOBAL BEPUL EFIR]: Kameralar butun dunyo internetiga ulandi!`);
        console.log(`🔗 Global Havola: ${currentTunnelUrl}`);
        console.log(`=======================================================`);

        // Supabase ga saqlash (Vercel va telefonlar avtomatik ulanadi)
        syncModuleToSupabase('global_stream_url', currentTunnelUrl);
        publishTunnelToRelay(currentTunnelUrl);

        // SSE mijozlariga uzatish
        broadcastSSE('global_stream_url', currentTunnelUrl);
      }
    };

    cloudflareProcess.stdout.on('data', handleOutput);
    cloudflareProcess.stderr.on('data', handleOutput);

    cloudflareProcess.on('exit', (code) => {
      console.log(`[TUNNEL] cloudflared to'xtadi (kod: ${code}), 8 soniyada qayta uriniladi...`);
      currentTunnelUrl = null;
      syncModuleToSupabase('global_stream_url', '');
      setTimeout(startCloudflareTunnel, 8000);
    });

    cloudflareProcess.on('error', (err) => {
      console.warn('[TUNNEL ERROR]', err?.message || err);
    });
  } catch (e) {
    console.warn('[TUNNEL START ERROR]', e);
  }
}

// Har 25 soniyada faol tunnel jonliligini tekshirish
setInterval(async () => {
  if (currentTunnelUrl) {
    try {
      const res = await fetch(`${currentTunnelUrl}/api/device/status`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP status: ${res.status}`);
    } catch (err) {
      console.warn(`[TUNNEL HEALTH] Faol tunnel javob bermayapti (${err.message}). Qayta yangilanmoqda...`);
      if (cloudflareProcess) {
        try { cloudflareProcess.kill(); } catch (e) {}
      }
    }
  }
}, 25000);

process.on('exit', () => {
  if (cloudflareProcess) {
    try { cloudflareProcess.kill(); } catch (e) {}
  }
});

// Asosiy sozlamalar
const CONFIG = {
  BRIDGE_PORT: 5001,
  DEVICE_USER: 'admin',
  DEVICE_PASS: 'Islam4343',
  POLL_INTERVAL_MS: 2500
};

// 6 ta Turniket Kamera qurilmalari (Yagona va standart tartib: Turniket 1..6, 1-3 Kirish, 4-6 Chiqish)
let CAMERAS = [
  { id: 'cam-1', ip: '192.168.1.35', type: 'in', name: 'Turniket 1 (Kirish)', location: 'Bosh kirish eshigi (1)', online: false, lastEvent: null },
  { id: 'cam-2', ip: '192.168.1.36', type: 'in', name: 'Turniket 2 (Kirish)', location: 'Bosh kirish eshigi (2)', online: false, lastEvent: null },
  { id: 'cam-3', ip: '192.168.1.33', type: 'in', name: 'Turniket 3 (Kirish)', location: 'Bosh kirish eshigi (3)', online: false, lastEvent: null },
  { id: 'cam-4', ip: '192.168.1.86', type: 'out', name: 'Turniket 4 (Chiqish)', location: 'Chiqish yo\'lagi (1)', online: false, lastEvent: null },
  { id: 'cam-5', ip: '192.168.1.32', type: 'out', name: 'Turniket 5 (Chiqish)', location: 'Chiqish yo\'lagi (2)', online: false, lastEvent: null },
  { id: 'cam-6', ip: '192.168.1.13', type: 'out', name: 'Turniket 6 (Chiqish)', location: 'Chiqish yo\'lagi (3)', online: false, lastEvent: null },
];

var activeCameraWorkers = new Set();

// Suratlar keshi papkasi
const PHOTO_CACHE_DIR = path.join(__dirname, 'photo_cache');
if (!fs.existsSync(PHOTO_CACHE_DIR)) {
  try { fs.mkdirSync(PHOTO_CACHE_DIR, { recursive: true }); } catch (e) {}
}

// 737 ta o'quvchi ma'lumotlarini yuklash
let cachedUsers = [];
let usersMap = new Map();
try {
  const usersPath = path.join(__dirname, '../src/faceUsers.json');
  if (fs.existsSync(usersPath)) {
    cachedUsers = JSON.parse(fs.readFileSync(usersPath, 'utf8'));
    cachedUsers.forEach(u => {
      usersMap.set(u.employeeNo, u);
    });
    console.log(`[INFO] src/faceUsers.json dan ${cachedUsers.length} ta foydalanuvchi yuklandi.`);
  }
} catch (e) {
  console.warn('[WARN] faceUsers.json o\'qishda xatolik:', e.message);
}

// ==================== BAZA VA SERVER SINXRONIZATSIYASI ====================
const DB_FILE = path.join(__dirname, 'school_db.json');

function loadSchoolDB() {
  try {
    if (fs.existsSync(DB_FILE)) {
      return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    }
  } catch (e) {
    console.error('[DB] Yuklashda xatolik:', e.message);
  }
  return null;
}

let recentScans = [];

function syncUsersMapWithDB() {
  if (!schoolDB) return;
  if (Array.isArray(schoolDB.students)) {
    schoolDB.students.forEach(s => {
      const rawEmp = String(s.employeeNo || s.studentId || s.id || '').replace(/^s-/, '').trim();
      if (!rawEmp) return;
      const empPadded = rawEmp.padStart(8, '0');
      const empClean = rawEmp.replace(/^0+/, '');
      const studentName = (s.fullName || s.name || '').replace(/''/g, "'").trim();
      const userObj = {
        employeeNo: empPadded,
        name: studentName,
        role: 'student',
        gender: (s.gender === 'Qiz' || s.gender === 'female') ? 'female' : 'male',
        faceURL: s.photo || s.photoUrl || null
      };
      usersMap.set(empPadded, userObj);
      usersMap.set(rawEmp, userObj);
      usersMap.set(empClean, userObj);

      const existingCached = cachedUsers.find(u => u.employeeNo === empPadded || u.employeeNo === rawEmp || u.employeeNo === empClean);
      if (existingCached) {
        existingCached.name = studentName;
        existingCached.gender = userObj.gender;
      } else {
        cachedUsers.push(userObj);
      }
    });
  }
  if (Array.isArray(schoolDB.teachers)) {
    schoolDB.teachers.forEach(t => {
      const rawEmp = String(t.faceId || t.id || '').replace(/^t-/, '').trim();
      if (!rawEmp) return;
      const empPadded = rawEmp.padStart(8, '0');
      const empClean = rawEmp.replace(/^0+/, '');
      const teacherName = (t.name || '').replace(/''/g, "'").trim();
      const userObj = {
        employeeNo: empPadded,
        name: teacherName,
        role: 'teacher',
        faceURL: t.photo || t.photoUrl || null
      };
      usersMap.set(empPadded, userObj);
      usersMap.set(rawEmp, userObj);
      usersMap.set(empClean, userObj);

      const existingCached = cachedUsers.find(u => u.employeeNo === empPadded || u.employeeNo === rawEmp || u.employeeNo === empClean);
      if (existingCached) {
        existingCached.name = teacherName;
      } else {
        cachedUsers.push(userObj);
      }
    });
  }
  if (Array.isArray(schoolDB.technicalStaff)) {
    schoolDB.technicalStaff.forEach(t => {
      const rawEmp = String(t.faceId || t.employeeNo || t.id || '').replace(/^tech-/, '').trim();
      if (!rawEmp) return;
      const empPadded = rawEmp.padStart(8, '0');
      const empClean = rawEmp.replace(/^0+/, '');
      const staffName = (t.fullName || t.name || '').replace(/''/g, "'").trim();
      const userObj = {
        employeeNo: empPadded,
        name: staffName,
        role: 'technical',
        position: t.position || 'Texnik xodim',
        faceURL: t.photo || t.photoUrl || null
      };
      usersMap.set(empPadded, userObj);
      usersMap.set(rawEmp, userObj);
      usersMap.set(empClean, userObj);

      const existingCached = cachedUsers.find(u => u.employeeNo === empPadded || u.employeeNo === rawEmp || u.employeeNo === empClean);
      if (existingCached) {
        existingCached.name = staffName;
      } else {
        cachedUsers.push(userObj);
      }
    });
  }

  // Mavjud skanerlashlardagi ismlarni ham yangilash
  if (typeof recentScans !== 'undefined' && Array.isArray(recentScans)) {
    recentScans.forEach(sc => {
      const scEmp = String(sc.employeeNo || '').replace(/^0+/, '');
      const user = usersMap.get(scEmp) || usersMap.get(sc.employeeNo);
      if (user && user.name) {
        sc.name = user.name;
      }
    });
  }
  if (typeof CAMERAS !== 'undefined' && Array.isArray(CAMERAS)) {
    CAMERAS.forEach(cam => {
      if (cam.lastEvent) {
        const scEmp = String(cam.lastEvent.employeeNo || '').replace(/^0+/, '');
        const user = usersMap.get(scEmp) || usersMap.get(cam.lastEvent.employeeNo);
        if (user && user.name) {
          cam.lastEvent.name = user.name;
        }
      }
    });
  }
}

function saveSchoolDB(data) {
  try {
    // Lokal (top-level schoolDB) va Global (schoolDB.schools[0]) har doim 100% bir xil bo'lishini kafolatlash
    if (Array.isArray(data.schools) && data.schools.length > 0) {
      const primary = data.schools[0];
      const syncKeys = ['students', 'teachers', 'technicalStaff', 'classes', 'schedules', 'attendanceList', 'teacherAttendance', 'hourlyAttendance', 'leadership'];
      syncKeys.forEach(k => {
        if (data[k] !== undefined) {
          primary[k] = data[k];
        } else if (primary[k] !== undefined) {
          data[k] = primary[k];
        }
      });
    }
    data.lastUpdated = Date.now();
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');
    syncUsersMapWithDB();
    return true;
  } catch (e) {
    console.error('[DB] Saqlashda xatolik:', e.message);
    return false;
  }
}

let schoolDB = loadSchoolDB() || {
  students: null,
  classes: null,
  teachers: null,
  schedules: null,
  attendanceList: null,
  teacherAttendance: null,
  hourlyAttendance: null,
  cameras: null,
  lastUpdated: Date.now()
};

// Server ishga tushganda bazadagi barcha foydalanuvchilarni usersMap keshiga yuklash
syncUsersMapWithDB();

// ==================== SUPABASE BULUTLI INTEGRATSIYA ====================
// BigAdmin Markaziy Supabase sozlamalari
const BIGADMIN_SUPABASE_CONFIG = {
  URL: 'https://rtjymleouwmgjranmfeg.supabase.co',
  KEY: 'sb_publishable_WIm-skJQtx1v2vD8RDd3IQ_6YxlhTY0',
  DB_URL: 'postgresql://postgres:UHkAmWSbaPzGwVq4@db.rtjymleouwmgjranmfeg.supabase.co:5432/postgres'
};

// Standart 24-maktab Supabase parametrlari
const DEFAULT_SUPABASE_CONFIG = {
  URL: 'https://ffwbxpqfzlkevxhijvtd.supabase.co',
  KEY: 'sb_publishable_IN4OpUU6gNpnZINpifQSAg_DZuksmMD'
};

const SUPABASE_CONFIG = DEFAULT_SUPABASE_CONFIG;

function getSupabaseConfigForSchool(schoolId) {
  if (schoolDB && Array.isArray(schoolDB.schools)) {
    const found = schoolDB.schools.find(s => s.id === schoolId);
    if (found && found.supabaseUrl && found.supabaseKey) {
      return { URL: found.supabaseUrl.trim(), KEY: found.supabaseKey.trim() };
    }
  }
  if (schoolId === 'sch-1') return DEFAULT_SUPABASE_CONFIG;
  return null;
}

let isSupabaseDisabled = false;
function checkSupabaseRes(res) {
  if (res && (res.status === 402 || res.status === 403)) {
    if (!isSupabaseDisabled) {
      isSupabaseDisabled = true;
      console.warn('[SUPABASE] Egress kvotasi tugagan (402). Tizim lokal ko\'prik va tunnel orqali uzluksiz ishlamoqda.');
    }
    return true;
  }
  return false;
}

async function syncCamerasToSupabase(camerasList, schoolId = 'sch-1') {
  if (isSupabaseDisabled) return;
  const cfg = getSupabaseConfigForSchool(schoolId);
  if (!cfg) return;
  try {
    const payload = camerasList.map(c => ({
      id: c.id,
      name: c.name,
      ip: c.ip,
      type: c.type,
      location: c.location || '',
      updated_at: new Date().toISOString()
    }));

    const res = await fetch(`${cfg.URL}/rest/v1/camera_settings`, {
      method: 'POST',
      headers: {
        'apikey': cfg.KEY,
        'Authorization': `Bearer ${cfg.KEY}`,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates'
      },
      body: JSON.stringify(payload)
    });

    if (checkSupabaseRes(res)) return;

    if (res.ok) {
      console.log(`[SUPABASE] Maktab (${schoolId}) kameralari Supabase bulutiga saqlandi.`);
    }
  } catch (err) {}
}

async function loadCamerasFromSupabase(schoolId = 'sch-1') {
  if (isSupabaseDisabled) return;
  const cfg = getSupabaseConfigForSchool(schoolId);
  if (!cfg) return;
  try {
    const res = await fetch(`${cfg.URL}/rest/v1/camera_settings?select=*`, {
      headers: {
        'apikey': cfg.KEY,
        'Authorization': `Bearer ${cfg.KEY}`
      }
    });
    if (checkSupabaseRes(res)) return;
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        let changed = false;
        data.forEach(saved => {
          const cam = CAMERAS.find(c => c.id === saved.id || c.ip === saved.ip);
          if (cam && saved.type && cam.type !== saved.type) {
            cam.type = saved.type;
            changed = true;
          }
        });
        if (changed) {
          if (typeof broadcastSSE === 'function') {
            broadcastSSE('cameras_updated', CAMERAS);
          }
          console.log(`[SUPABASE] Supabase bulutidan kamera sozlamalari tiklandi va yangilandi.`);
        }
      }
    }
  } catch (err) {}
}

async function syncModuleToSupabase(key, data, targetSchoolId = null) {
  if (isSupabaseDisabled) return;
  try {
    const targetSchools = targetSchoolId 
      ? [targetSchoolId] 
      : ((schoolDB && Array.isArray(schoolDB.schools)) ? schoolDB.schools.map(s => s.id) : ['sch-1']);

    for (const sId of targetSchools) {
      const cfg = getSupabaseConfigForSchool(sId);
      if (!cfg || !cfg.URL || !cfg.KEY) continue;

      let payloadData = data;
      if (!targetSchoolId && schoolDB && Array.isArray(schoolDB.schools)) {
        const sch = schoolDB.schools.find(s => s.id === sId);
        if (sch && sch[key] !== undefined) {
          payloadData = sch[key];
        }
      }

      const res = await fetch(`${cfg.URL}/rest/v1/school_data`, {
        method: 'POST',
        headers: {
          'apikey': cfg.KEY,
          'Authorization': `Bearer ${cfg.KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates'
        },
        body: JSON.stringify({ key, data: payloadData, updated_at: new Date().toISOString() })
      });
      checkSupabaseRes(res);
    }
  } catch (err) {}
}

// ==================== FACE-ID QURILMALARI (6 TA KAMERA) APPARAT SINXRONIZATSIYASI ====================
function getCamerasForSchool(schoolId) {
  const defaultCams = [
    { id: 'cam-1', ip: '192.168.1.35', type: 'in', name: 'Turniket 1 (Kirish)', location: 'Bosh kirish eshigi (1)', port: 80 },
    { id: 'cam-2', ip: '192.168.1.36', type: 'in', name: 'Turniket 2 (Kirish)', location: 'Bosh kirish eshigi (2)', port: 80 },
    { id: 'cam-3', ip: '192.168.1.33', type: 'in', name: 'Turniket 3 (Kirish)', location: 'Bosh kirish eshigi (3)', port: 80 },
    { id: 'cam-4', ip: '192.168.1.86', type: 'out', name: 'Turniket 4 (Chiqish)', location: "Chiqish yo'lagi (1)", port: 80 },
    { id: 'cam-5', ip: '192.168.1.32', type: 'out', name: 'Turniket 5 (Chiqish)', location: "Chiqish yo'lagi (2)", port: 80 },
    { id: 'cam-6', ip: '192.168.1.13', type: 'out', name: 'Turniket 6 (Chiqish)', location: "Chiqish yo'lagi (3)", port: 80 },
  ];

  let list = null;
  if (schoolId && schoolDB && Array.isArray(schoolDB.schools)) {
    const sch = schoolDB.schools.find(s => s.id === schoolId);
    if (sch && Array.isArray(sch.turnstiles) && sch.turnstiles.length > 0) {
      list = sch.turnstiles;
    }
  }
  if (!list) {
    const primarySchoolId = schoolDB?.schools?.[0]?.id || 'sch-1';
    list = (CAMERAS && CAMERAS.length > 0)
      ? CAMERAS.filter(c => !c.schoolId || c.schoolId === (schoolId || primarySchoolId))
      : defaultCams;
  }

  // IP bo'yicha dublikatlarni olib tashlash va barcha 6 ta turniketni qamrab olish
  const byIp = new Map();
  list.forEach(c => {
    if (c && c.ip && !byIp.has(c.ip)) byIp.set(c.ip, c);
  });
  if (!schoolId || schoolId === 'sch-1') {
    defaultCams.forEach(dc => {
      if (!byIp.has(dc.ip)) byIp.set(dc.ip, dc);
    });
  }
  return Array.from(byIp.values());
}

async function syncStudentToHardware(action, studentData, schoolId = null) {
  if (!studentData) return;
  const rawEmp = String(studentData.employeeNo || studentData.studentId || studentData.faceId || studentData.id || '').replace(/^(?:tech|[st])-/, '').trim();
  if (!rawEmp) return;

  const rawNum = parseInt(rawEmp.replace(/\D/g, ''), 10);
  const empPadded = isNaN(rawNum) ? rawEmp.padStart(8, '0') : String(rawNum).padStart(8, '0');
  const empClean = isNaN(rawNum) ? rawEmp : String(rawNum);
  const name = (studentData.fullName || studentData.name || '').replace(/''/g, "'").trim();
  const gender = (studentData.gender === 'Qiz' || studentData.gender === 'female') ? 'female' : 'male';
  const role = studentData.role === 'teacher' ? 'teacher' : 'student';

  const targetCameras = getCamerasForSchool(schoolId);

  if (action === 'delete') {
    console.log(`[HARDWARE SYNC] #${rawEmp} (${name || 'Shaxs'}) Face-ID kameralaridan o'chirilmoqda...`);
    // usersMap va keshdan olib tashlash
    usersMap.delete(rawEmp);
    usersMap.delete(empPadded);
    usersMap.delete(empClean);
    cachedUsers = cachedUsers.filter(u => u.employeeNo !== rawEmp && u.employeeNo !== empPadded && u.employeeNo !== empClean);

    // 1. Hikvision FDLib (blackFD va infraredFD) dan yuz biometrik ma'lumotlarini tozalash
    const fdDelPayload = JSON.stringify({
      FPID: [
        { value: empPadded },
        { value: rawEmp },
        { value: empClean }
      ]
    });

    for (const cam of targetCameras) {
      try {
        await digestRequest({
          host: cam.ip,
          port: cam.port || 80,
          path: '/ISAPI/Intelligent/FDLib/FDSearch/Delete?format=json&FDID=1&faceLibType=blackFD',
          method: 'PUT',
          body: fdDelPayload,
          username: CONFIG.DEVICE_USER,
          password: CONFIG.DEVICE_PASS,
          timeout: 2500
        });
        await digestRequest({
          host: cam.ip,
          port: cam.port || 80,
          path: '/ISAPI/Intelligent/FDLib/FDSearch/Delete?format=json&FDID=2&faceLibType=infraredFD',
          method: 'PUT',
          body: fdDelPayload,
          username: CONFIG.DEVICE_USER,
          password: CONFIG.DEVICE_PASS,
          timeout: 2500
        });
      } catch (e) {}
    }

    // 2. UserInfo dan butunlay o'chirish
    const deletePayload = JSON.stringify({
      UserInfoDelCond: {
        EmployeeNoList: [
          { employeeNo: empPadded },
          { employeeNo: rawEmp },
          { employeeNo: empClean }
        ]
      }
    });

    for (const cam of targetCameras) {
      try {
        const delRes = await digestRequest({
          host: cam.ip,
          port: cam.port || 80,
          path: '/ISAPI/AccessControl/UserInfo/Delete?format=json',
          method: 'PUT',
          body: deletePayload,
          username: CONFIG.DEVICE_USER,
          password: CONFIG.DEVICE_PASS,
          timeout: 2500
        });
        if (delRes && delRes.status === 200) {
          console.log(`[DELETE] Kamera ${cam.name} (${cam.ip}): #${rawEmp} o'chirildi`);
        }
      } catch (e) {}
    }

    // Lokal fotosurat faylini o'chirish
    try {
      const p1 = path.join(__dirname, '..', 'public', 'photos', `${empPadded}.jpg`);
      if (fs.existsSync(p1)) fs.unlinkSync(p1);
    } catch (e) {}

    console.log(`[HARDWARE SYNC] #${rawEmp} barcha Face-ID terminallaridan butunlay o'chirildi.`);
  } else if (action === 'update' || action === 'add') {
    console.log(`[HARDWARE SYNC] #${empPadded} (${name}) Face-ID kameralariga ${action === 'add' ? "qo'shilmoqda" : "yangilanmoqda"}...`);

    const userObj = {
      employeeNo: empPadded,
      name: name || `Shaxs #${empPadded}`,
      gender: gender,
      role: role
    };
    usersMap.set(empPadded, userObj);
    usersMap.set(rawEmp, userObj);
    usersMap.set(empClean, userObj);

    const existingCached = cachedUsers.find(u => u.employeeNo === empPadded || u.employeeNo === rawEmp || u.employeeNo === empClean);
    if (existingCached) {
      existingCached.name = name;
      existingCached.gender = gender;
      existingCached.role = role;
    } else {
      cachedUsers.push(userObj);
    }

    // Mavjud skanerlar ro'yxatidagi eski ismni ham darhol yangilash
    if (typeof recentScans !== 'undefined' && Array.isArray(recentScans)) {
      recentScans.forEach(sc => {
        const scEmp = String(sc.employeeNo || '').replace(/^0+/, '');
        if ((empClean && scEmp === empClean) || sc.employeeNo === empPadded || sc.employeeNo === rawEmp) {
          sc.name = name || sc.name;
        }
      });
    }

    // 1. Foydalanuvchi ma'lumotlarini (Ismi, jinsi, kirish huquqi) BARCHA 6 ta turniketda PARALLEL yangilash
    const buildUserPayload = (targetEmpId) => JSON.stringify({
      UserInfo: {
        employeeNo: targetEmpId,
        name: (name || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 31),
        userType: 'normal',
        closeDelayEnabled: false,
        Valid: {
          enable: true,
          beginTime: '2026-01-01T00:00:00',
          endTime: '2036-12-31T23:59:59',
          timeType: 'local'
        },
        doorRight: '1',
        RightPlan: [{ doorNo: 1, planTemplateNo: '1' }],
        gender: gender
      }
    });

    const paddedPayload = buildUserPayload(empPadded);
    const cleanPayload = empClean && empClean !== empPadded ? buildUserPayload(empClean) : null;

    await Promise.allSettled(targetCameras.map(async (cam) => {
      try {
        // Avval mavjud foydalanuvchini Modify (tahrirlash) qilamiz, bo'lmasa SetUp bilan yaratamiz
        const modRes = await digestRequest({
          host: cam.ip,
          port: cam.port || 80,
          path: '/ISAPI/AccessControl/UserInfo/Modify?format=json',
          method: 'PUT',
          body: paddedPayload,
          username: CONFIG.DEVICE_USER,
          password: CONFIG.DEVICE_PASS,
          timeout: 3000
        }).catch(() => null);

        const modOk = modRes && modRes.status === 200 && !String(modRes.body || '').includes('"statusCode":6');
        if (modOk) {
          console.log(`[MODIFY OK] Kamera ${cam.name} (${cam.ip}): #${empPadded} -> "${name}" yangilandi`);
        } else {
          // Agar terminalda unpadded ID (masalan "179") bilan saqlangan bo'lsa uni ham Modify qilib ko'ramiz
          let cleanModOk = false;
          if (cleanPayload) {
            const cRes = await digestRequest({
              host: cam.ip,
              port: cam.port || 80,
              path: '/ISAPI/AccessControl/UserInfo/Modify?format=json',
              method: 'PUT',
              body: cleanPayload,
              username: CONFIG.DEVICE_USER,
              password: CONFIG.DEVICE_PASS,
              timeout: 2500
            }).catch(() => null);
            cleanModOk = Boolean(cRes && cRes.status === 200 && !String(cRes.body || '').includes('"statusCode":6'));
            if (cleanModOk) {
              console.log(`[MODIFY CLEAN OK] Kamera ${cam.name} (${cam.ip}): #${empClean} -> "${name}" yangilandi`);
            }
          }
          if (!cleanModOk) {
            const setRes = await digestRequest({
              host: cam.ip,
              port: cam.port || 80,
              path: '/ISAPI/AccessControl/UserInfo/SetUp?format=json',
              method: 'PUT',
              body: paddedPayload,
              username: CONFIG.DEVICE_USER,
              password: CONFIG.DEVICE_PASS,
              timeout: 3000
            }).catch(() => null);
            if (setRes && setRes.status === 200) {
              console.log(`[SETUP OK] Kamera ${cam.name} (${cam.ip}): #${empPadded} -> "${name}" saqlandi`);
            }
          }
        }
      } catch (e) {}
    }));

    // 2. Agar yangi rasm taqdim etilgan bo'lsa, uni barcha Face-ID terminallarining FDLib (Yuz bazasi) ga PARALLEL yuklash
    const photoSource = studentData.photo || studentData.photoUrl || studentData.faceURL;
    if (photoSource && typeof photoSource === 'string' && !photoSource.includes('192.168.') && !photoSource.includes('/LOCALS/')) {
      try {
        let imgBuffer = null;
        if (photoSource.startsWith('data:image/')) {
          const base64Data = photoSource.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
          imgBuffer = Buffer.from(base64Data, 'base64');
        } else if (photoSource.startsWith('http')) {
          const r = await fetch(photoSource);
          if (r.ok) {
            const arr = await r.arrayBuffer();
            imgBuffer = Buffer.from(arr);
          }
        }

        if (imgBuffer && imgBuffer.length > 500) {
          // Barcha 3 ta lokal surat papkasiga saqlash (public, dist, photo_cache)
          [
            path.join(__dirname, '..', 'public', 'photos'),
            path.join(__dirname, '..', 'dist', 'photos'),
            PHOTO_CACHE_DIR
          ].forEach(dir => {
            try {
              if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
              fs.writeFileSync(path.join(dir, `${empPadded}.jpg`), imgBuffer);
            } catch (e) {}
          });

          const boundary = `----WebKitFormBoundaryFace${Date.now()}`;
          const jsonMeta = JSON.stringify({
            faceLibType: 'blackFD',
            FDID: '1',
            FPID: empPadded
          });
          const multipartBody = Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="FaceDataRecord"\r\nContent-Type: text/json\r\n\r\n${jsonMeta}\r\n`),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="img"; filename="face.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
            imgBuffer,
            Buffer.from(`\r\n--${boundary}--\r\n`)
          ]);

          await Promise.allSettled(targetCameras.map(async (cam) => {
            try {
              await digestRequest({
                host: cam.ip,
                port: cam.port || 80,
                path: '/ISAPI/Intelligent/FDLib/FDSearch/Delete?format=json&FDID=1&faceLibType=blackFD',
                method: 'PUT',
                body: JSON.stringify({ FPID: [{ value: empPadded }] }),
                username: CONFIG.DEVICE_USER,
                password: CONFIG.DEVICE_PASS,
                timeout: 2500
              }).catch(() => {});

              const faceRes = await digestRequest({
                host: cam.ip,
                port: cam.port || 80,
                path: '/ISAPI/Intelligent/FDLib/FaceDataRecord?format=json',
                method: 'POST',
                body: multipartBody,
                contentType: `multipart/form-data; boundary=${boundary}`,
                username: CONFIG.DEVICE_USER,
                password: CONFIG.DEVICE_PASS,
                timeout: 5000
              });
              if (faceRes && faceRes.status === 200) {
                console.log(`[PHOTO SYNC OK] Kamera ${cam.name} (${cam.ip}): #${empPadded} fotosi yuklandi`);
              }
            } catch (err) {
              console.log(`[PHOTO SYNC ERR] Kamera ${cam.name} (${cam.ip}): ${err.message}`);
            }
          }));
        }
      } catch (err) {
        console.error(`[PHOTO SYNC ERROR] #${empPadded}:`, err.message);
      }
    }

    console.log(`[HARDWARE SYNC] #${empPadded} (${name}) barcha ${targetCameras.length} ta Face-ID terminallariga saqlandi.`);
  }
}

// Baza va apparat o'rtasidagi farqlarni aniqlash va avtomatik sinxronlash (O'quvchilar)
function detectAndSyncStudentDifferences(oldStudents, newStudents, schoolId = null) {
  if (!Array.isArray(oldStudents) || !Array.isArray(newStudents)) return;
  if (oldStudents.length === 0) return;

  const newIds = new Set(newStudents.map(s => String(s.studentId || s.faceId || s.id || '').replace(/^s-/, '').replace(/^0+/, '')));
  for (const oldS of oldStudents) {
    const empNo = String(oldS.studentId || oldS.faceId || oldS.id || '').replace(/^s-/, '').replace(/^0+/, '');
    if (empNo && !newIds.has(empNo)) {
      console.log(`[STUDENT DIFF SYNC] O'chirilgan o'quvchi aniqlandi: #${empNo} (${oldS.fullName || oldS.name}). Kameralardan butunlay o'chirilmoqda...`);
      syncStudentToHardware('delete', oldS, schoolId).catch(() => {});
    }
  }

  const oldMap = new Map();
  oldStudents.forEach(s => {
    const empNo = String(s.studentId || s.faceId || s.id || '').replace(/^s-/, '').replace(/^0+/, '');
    if (empNo) oldMap.set(empNo, s);
  });

  for (const newS of newStudents) {
    const empNo = String(newS.studentId || newS.faceId || newS.id || '').replace(/^s-/, '').replace(/^0+/, '');
    if (!empNo) continue;
    const oldS = oldMap.get(empNo);
    if (!oldS) {
      console.log(`[STUDENT DIFF SYNC] Yangi o'quvchi aniqlandi: #${empNo} (${newS.fullName || newS.name}). Kameralarga kiritilmoqda...`);
      syncStudentToHardware('add', newS, schoolId).catch(() => {});
    } else if (
      (newS.fullName || newS.name) !== (oldS.fullName || oldS.name) ||
      newS.gender !== oldS.gender ||
      (newS.photo && newS.photo !== oldS.photo) ||
      (newS.photoUrl && newS.photoUrl !== oldS.photoUrl)
    ) {
      console.log(`[STUDENT DIFF SYNC] Tahrirlangan o'quvchi aniqlandi: #${empNo} (${newS.fullName || newS.name}). Kameralarda yangilanmoqda...`);
      syncStudentToHardware('update', newS, schoolId).catch(() => {});
    }
  }
}

// Baza va apparat o'rtasidagi farqlarni aniqlash va avtomatik sinxronlash (O'qituvchilar)
function detectAndSyncTeacherDifferences(oldTeachers, newTeachers, schoolId = null) {
  if (!Array.isArray(oldTeachers) || !Array.isArray(newTeachers)) return;
  if (oldTeachers.length === 0) return;

  const newIds = new Set(newTeachers.map(t => String(t.faceId || t.employeeNo || t.id || '').replace(/^t-/, '').replace(/^0+/, '')));
  for (const oldT of oldTeachers) {
    const empNo = String(oldT.faceId || oldT.employeeNo || oldT.id || '').replace(/^t-/, '').replace(/^0+/, '');
    if (empNo && !newIds.has(empNo)) {
      console.log(`[TEACHER DIFF SYNC] O'chirilgan o'qituvchi aniqlandi: #${empNo} (${oldT.name || oldT.fullName}). Kameralardan butunlay o'chirilmoqda...`);
      syncStudentToHardware('delete', { ...oldT, role: 'teacher' }, schoolId).catch(() => {});
    }
  }

  const oldMap = new Map();
  oldTeachers.forEach(t => {
    const empNo = String(t.faceId || t.employeeNo || t.id || '').replace(/^t-/, '').replace(/^0+/, '');
    if (empNo) oldMap.set(empNo, t);
  });

  for (const newT of newTeachers) {
    const empNo = String(newT.faceId || newT.employeeNo || newT.id || '').replace(/^t-/, '').replace(/^0+/, '');
    if (!empNo) continue;
    const oldT = oldMap.get(empNo);
    if (!oldT) {
      console.log(`[TEACHER DIFF SYNC] Yangi o'qituvchi aniqlandi: #${empNo} (${newT.name || newT.fullName}). Kameralarga kiritilmoqda...`);
      syncStudentToHardware('add', { ...newT, role: 'teacher' }, schoolId).catch(() => {});
    } else if (
      (newT.name || newT.fullName) !== (oldT.name || oldT.fullName) ||
      newT.gender !== oldT.gender ||
      (newT.photo && newT.photo !== oldT.photo) ||
      (newT.photoUrl && newT.photoUrl !== oldT.photoUrl)
    ) {
      console.log(`[TEACHER DIFF SYNC] Tahrirlangan o'qituvchi aniqlandi: #${empNo} (${newT.name || newT.fullName}). Kameralarda yangilanmoqda...`);
      syncStudentToHardware('update', { ...newT, role: 'teacher' }, schoolId).catch(() => {});
    }
  }
}

// Baza va apparat o'rtasidagi farqlarni aniqlash va avtomatik sinxronlash (Texnik xodimlar)
function detectAndSyncTechnicalDifferences(oldList, newList, schoolId = null) {
  if (!Array.isArray(oldList) || !Array.isArray(newList)) return;

  const newIds = new Set(newList.map(t => String(t.faceId || t.employeeNo || t.id || '').replace(/^tech-/, '').replace(/^0+/, '')));
  for (const oldT of oldList) {
    const empNo = String(oldT.faceId || oldT.employeeNo || oldT.id || '').replace(/^tech-/, '').replace(/^0+/, '');
    if (empNo && !newIds.has(empNo)) {
      console.log(`[TECH DIFF SYNC] O'chirilgan texnik xodim: #${empNo} (${oldT.fullName || oldT.name}). Kameralardan o'chirilmoqda...`);
      syncStudentToHardware('delete', { ...oldT, role: 'teacher' }, schoolId).catch(() => {});
    }
  }

  const oldMap = new Map();
  oldList.forEach(t => {
    const empNo = String(t.faceId || t.employeeNo || t.id || '').replace(/^tech-/, '').replace(/^0+/, '');
    if (empNo) oldMap.set(empNo, t);
  });

  for (const newT of newList) {
    const empNo = String(newT.faceId || newT.employeeNo || newT.id || '').replace(/^tech-/, '').replace(/^0+/, '');
    if (!empNo) continue;
    const oldT = oldMap.get(empNo);
    if (!oldT) {
      console.log(`[TECH DIFF SYNC] Yangi texnik xodim: #${empNo} (${newT.fullName || newT.name}). Kameralarga kiritilmoqda...`);
      syncStudentToHardware('add', { ...newT, role: 'teacher' }, schoolId).catch(() => {});
    } else if (
      (newT.fullName || newT.name) !== (oldT.fullName || oldT.name) ||
      newT.gender !== oldT.gender ||
      (newT.photo && newT.photo !== oldT.photo) ||
      (newT.photoUrl && newT.photoUrl !== oldT.photoUrl)
    ) {
      console.log(`[TECH DIFF SYNC] Tahrirlangan texnik xodim: #${empNo} (${newT.fullName || newT.name}). Kameralarda yangilanmoqda...`);
      syncStudentToHardware('update', { ...newT, role: 'teacher' }, schoolId).catch(() => {});
    }
  }
}

// Barcha o'quvchi, o'qituvchi va texnik xodimlarni maktabning barcha turniketlariga to'liq sinxronlash
async function syncAllUsersToHardware(schoolId = 'sch-1') {
  const targetCams = getCamerasForSchool(schoolId);
  const students = (schoolDB.students || []).filter(s => s && (s.fullName || s.name));
  const teachers = (schoolDB.teachers || []).filter(t => t && (t.name || t.fullName));
  const technicalStaff = (schoolDB.technicalStaff || []).filter(t => t && (t.name || t.fullName));
  console.log(`[FULL SYNC] Barcha ${students.length} ta o'quvchi, ${teachers.length} ta o'qituvchi va ${technicalStaff.length} ta texnik xodim ${targetCams.length} ta turniketga sinxronlanmoqda...`);

  let count = 0;
  // 1. O'qituvchilar
  for (const t of teachers) {
    await syncStudentToHardware('update', { ...t, role: 'teacher' }, schoolId);
    count++;
  }

  // 2. Texnik xodimlar
  for (const tech of technicalStaff) {
    await syncStudentToHardware('update', { ...tech, role: 'teacher' }, schoolId);
    count++;
  }

  // 3. O'quvchilar
  for (const s of students) {
    await syncStudentToHardware('update', { ...s, role: 'student' }, schoolId);
    count++;
  }

  console.log(`[FULL SYNC COMPLETE] Jami ${count} ta shaxs barcha turniketlarga yuklandi!`);
  return { success: true, count, turnstiles: targetCams.map(c => ({ ip: c.ip, name: c.name, type: c.type })) };
}

// Supabase navbatidan kelgan apparat vazifalarini bajarish
async function processHardwareSyncQueue(cfg, schoolId) {
  try {
    const res = await fetch(`${cfg.URL}/rest/v1/school_data?key=eq.hardware_sync_queue&select=*`, {
      headers: {
        'apikey': cfg.KEY,
        'Authorization': `Bearer ${cfg.KEY}`
      }
    });
    if (!res.ok) return;
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return;
    const queueData = rows[0]?.data;
    if (!Array.isArray(queueData) || queueData.length === 0) return;

    console.log(`[HARDWARE QUEUE] ${queueData.length} ta sinxronlash vazifasi qabul qilindi...`);
    for (const task of queueData) {
      try {
        if (task.action === 'full_resync') {
          await syncAllUsersToHardware(task.schoolId || schoolId);
        } else if (task.payload) {
          console.log(`[QUEUE TASK] ${task.action} ${task.type || ''}: ${task.payload?.name || task.payload?.fullName || task.payload?.id}`);
          await syncStudentToHardware(task.action, task.payload, task.schoolId || schoolId);
        }
      } catch (err) {
        console.error(`[QUEUE TASK ERR]:`, err.message);
      }
    }

    // Navbatni tozalash
    await fetch(`${cfg.URL}/rest/v1/school_data`, {
      method: 'POST',
      headers: {
        'apikey': cfg.KEY,
        'Authorization': `Bearer ${cfg.KEY}`,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates'
      },
      body: JSON.stringify({ key: 'hardware_sync_queue', data: [], updated_at: new Date().toISOString() })
    });

    const targetCams = getCamerasForSchool(schoolId);
    await syncModuleToSupabase('hardware_sync_status', {
      lastSync: new Date().toISOString(),
      status: 'synced',
      totalTurnstiles: targetCams.length,
      turnstiles: targetCams.map(c => ({ ip: c.ip, name: c.name, type: c.type, online: c.online }))
    }, schoolId);
  } catch (err) {}
}

async function loadSchoolDataFromSupabase(schoolId = 'sch-1') {
  if (isSupabaseDisabled) return;
  const targetSchools = (schoolDB && Array.isArray(schoolDB.schools) && schoolDB.schools.length > 0)
    ? schoolDB.schools.map(s => s.id)
    : [schoolId || 'sch-1'];

  for (const sId of targetSchools) {
    const cfg = getSupabaseConfigForSchool(sId);
    if (!cfg || !cfg.URL || !cfg.KEY) continue;

    try {
      // 1. Apparat sinxronlash navbatini qayta ishlash
      await processHardwareSyncQueue(cfg, sId);

      // 2. Maktab ma'lumotlarini yuklash va tahlil qilish
      const res = await fetch(`${cfg.URL}/rest/v1/school_data?select=*`, {
        headers: {
          'apikey': cfg.KEY,
          'Authorization': `Bearer ${cfg.KEY}`
        }
      });
      if (checkSupabaseRes(res)) continue;
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0) {
          let hasChanges = false;
          for (const r of rows) {
            if (!r.key || !r.data) continue;
            if (r.key === 'local_status' || r.key === 'hardware_sync_queue' || r.key === 'hardware_sync_status') continue;

            if (r.key === 'cameras' && Array.isArray(r.data) && r.data.length >= 6) {
              const reordered = [];
              r.data.forEach(saved => {
                const found = CAMERAS.find(c => c.id === saved.id || c.ip === saved.ip);
                if (found) {
                  found.type = saved.type;
                  if (saved.name) found.name = saved.name;
                  if (!reordered.includes(found)) reordered.push(found);
                }
              });
              CAMERAS.forEach(c => { if (!reordered.includes(c)) reordered.push(c); });
              CAMERAS = reordered;
            }

            // O'quvchilar farqini apparatga sinxronlash
            if (r.key === 'students' && Array.isArray(r.data)) {
              const oldStudents = Array.isArray(schoolDB.students) ? JSON.parse(JSON.stringify(schoolDB.students)) : [];
              const newStudents = r.data;
              if (oldStudents.length > 0 && JSON.stringify(oldStudents) !== JSON.stringify(newStudents)) {
                detectAndSyncStudentDifferences(oldStudents, newStudents, sId);
              }
            }

            // O'qituvchilar farqini apparatga sinxronlash
            if (r.key === 'teachers' && Array.isArray(r.data)) {
              const oldTeachers = Array.isArray(schoolDB.teachers) ? JSON.parse(JSON.stringify(schoolDB.teachers)) : [];
              const newTeachers = r.data;
              if (oldTeachers.length > 0 && JSON.stringify(oldTeachers) !== JSON.stringify(newTeachers)) {
                detectAndSyncTeacherDifferences(oldTeachers, newTeachers, sId);
              }
            }

            if (JSON.stringify(schoolDB[r.key]) !== JSON.stringify(r.data)) {
              schoolDB[r.key] = r.data;
              hasChanges = true;
            }
          }

          if (hasChanges) {
            saveSchoolDB(schoolDB);
            if (typeof broadcastSSE === 'function') {
              broadcastSSE('school_data_sync', schoolDB);
            }
            console.log(`[SUPABASE SYNC] Maktab (${sId}) ma'lumotlari yangilandi va turniketlar bilan muvofiqlashtirildi.`);
          }
        }
      }
    } catch (err) {}
  }
}

async function logScanToSupabase(scan) {
  if (isSupabaseDisabled) return;
  try {
    // 1. Scan qaysi maktabga tegishli ekanligini aniqlash
    let targetSchoolId = 'sch-1';
    if (schoolDB && Array.isArray(schoolDB.schools)) {
      for (const sch of schoolDB.schools) {
        if (Array.isArray(sch.turnstiles) && sch.turnstiles.some(t => t.ip === scan.cameraIp || t.name === scan.cameraName)) {
          targetSchoolId = sch.id;
          break;
        }
      }
    }

    const cfg = getSupabaseConfigForSchool(targetSchoolId);
    if (!cfg || !cfg.URL || !cfg.KEY) {
      // Bu maktabga hali Supabase ulanmagan bo'lsa o'tkazib yuboriladi
      return;
    }

    const res = await fetch(`${cfg.URL}/rest/v1/face_scans`, {
      method: 'POST',
      headers: {
        'apikey': cfg.KEY,
        'Authorization': `Bearer ${cfg.KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        employee_no: scan.employeeNo || '',
        name: scan.name || '',
        camera_name: scan.cameraName || '',
        camera_ip: scan.cameraIp || '',
        direction: scan.direction || 'in',
        time_formatted: scan.timeFormatted || '',
        created_at: scan.timestamp || new Date().toISOString()
      })
    });
    checkSupabaseRes(res);
  } catch (err) {}
}

// ==================== MAKTABLAR VA TURNIKETLARNI BOSHQARISH (BIG ADMIN) ====================
function syncCamerasFromSchools() {
  if (!schoolDB || !Array.isArray(schoolDB.schools)) return;
  const allTurnstiles = [];
  schoolDB.schools.forEach(sch => {
    if (Array.isArray(sch.turnstiles)) {
      sch.turnstiles.forEach(t => {
        allTurnstiles.push({
          id: t.id,
          schoolId: sch.id,
          ip: t.ip,
          type: t.type || 'in',
          name: t.name || `Turniket (${t.ip})`,
          location: t.location || '',
          port: t.port || 80,
          online: t.online || false,
          lastEvent: t.lastEvent || null
        });
      });
    }
  });

  // Global CAMERAS ro'yxatini ham yangilaymiz
  allTurnstiles.forEach(t => {
    const existing = CAMERAS.find(c => c.ip === t.ip || c.id === t.id);
    if (existing) {
      existing.name = t.name;
      existing.type = t.type;
      existing.location = t.location;
      existing.schoolId = t.schoolId;
      existing.port = t.port;
    } else {
      CAMERAS.push(t);
      if (typeof startCameraWorker === 'function') {
        startCameraWorker(t);
      }
    }
  });

  schoolDB.cameras = allTurnstiles;
}

function ensureSchoolsInDB() {
  if (!schoolDB) return;
  if (!Array.isArray(schoolDB.schools) || schoolDB.schools.length === 0) {
    const defaultCameras = (Array.isArray(schoolDB.cameras) && schoolDB.cameras.length > 0)
      ? schoolDB.cameras.map(c => ({ ...c, schoolId: 'sch-1' }))
      : CAMERAS.map(c => ({ ...c, schoolId: 'sch-1' }));

    schoolDB.schools = [
      {
        id: 'sch-1',
        name: "1-sonli ixtisoslashtirilgan umumta'lim maktabi",
        code: "SCH-001",
        address: "Urganch shahri, Al-Xorazmiy ko'chasi 12",
        phone: "+998 90 123 45 67",
        director: "Yaxshimuratov Otabek Yuldashevich",
        status: "active",
        createdAt: "2026-10-01T08:00:00.000Z",
        turnstiles: defaultCameras,
        students: schoolDB.students || [],
        classes: schoolDB.classes || [],
        teachers: schoolDB.teachers || [],
        schedules: schoolDB.schedules || [],
        attendanceList: schoolDB.attendanceList || [],
        teacherAttendance: schoolDB.teacherAttendance || [],
        hourlyAttendance: schoolDB.hourlyAttendance || {}
      }
    ];
    saveSchoolDB(schoolDB);
    console.log('[DB] Standart maktab yaratildi va unga ma\'lumotlar biriktirildi.');
  } else {
    // Har bir maktabning o'z ma'lumotlari to'liq va mustaqil bo'lishini ta'minlash (Aralashib ketmaydi!)
    schoolDB.schools.forEach((sch, idx) => {
      if (!Array.isArray(sch.turnstiles)) sch.turnstiles = [];
      if (!Array.isArray(sch.students)) sch.students = idx === 0 ? (schoolDB.students || []) : [];
      if (!Array.isArray(sch.classes)) sch.classes = idx === 0 ? (schoolDB.classes || []) : [];
      if (!Array.isArray(sch.teachers)) sch.teachers = idx === 0 ? (schoolDB.teachers || []) : [];
      if (!Array.isArray(sch.schedules)) sch.schedules = idx === 0 ? (schoolDB.schedules || []) : [];
      if (!Array.isArray(sch.attendanceList)) sch.attendanceList = idx === 0 ? (schoolDB.attendanceList || []) : [];
      if (!Array.isArray(sch.teacherAttendance)) sch.teacherAttendance = idx === 0 ? (schoolDB.teacherAttendance || []) : [];
      if (!sch.hourlyAttendance) sch.hourlyAttendance = idx === 0 ? (schoolDB.hourlyAttendance || {}) : {};
      if (sch.isFrozen === undefined) sch.isFrozen = false;
      if (!sch.subscriptionStart) sch.subscriptionStart = '2026-11-01';
      if (!sch.subscriptionEnd) sch.subscriptionEnd = '2027-11-01';
      if (sch.freezeReason === undefined) sch.freezeReason = '';
    });
  }

  syncCamerasFromSchools();
}

// 1. Saqlangan kamera yo'nalishlarini va tartibini school_db.json dan tiklash
if (schoolDB.cameras && Array.isArray(schoolDB.cameras) && schoolDB.cameras.length > 0) {
  const reordered = [];
  schoolDB.cameras.forEach(saved => {
    const cam = CAMERAS.find(c => c.id === saved.id || c.ip === saved.ip);
    if (cam) {
      if (saved.type) cam.type = saved.type;
      reordered.push(cam);
    }
  });
  CAMERAS.forEach(c => {
    if (!reordered.find(r => r.id === c.id)) reordered.push(c);
  });
  CAMERAS = reordered;
  console.log('[DB] school_db.json dan kamera yo\'nalishlari va tartibi tiklandi.');
}

ensureSchoolsInDB();

// 2. Supabase bulutidan ham tekshirib olish va har 10 soniyada sinxronizatsiya qilib turish
async function sendHeartbeatToSupabase() {
  if (isSupabaseDisabled) return;
  try {
    const onlineCameras = CAMERAS.filter(c => c.online).length;
    const isBridgeConnected = onlineCameras > 0;
    await syncModuleToSupabase('local_status', {
      last_heartbeat: new Date().toISOString(),
      timestamp: Date.now(),
      online: isBridgeConnected,
      cameras_online: onlineCameras,
      total_cameras: CAMERAS.length,
      clients_count: sseClients.length,
      message: isBridgeConnected 
        ? "Maktab lokal serveri va Wi-Fi tarmog'i faol" 
        : "Maktab kameralari bilan aloqa yo'q (server boshqa Wi-Fi tarmog'ida yoki kameralar o'chiq)"
    });
  } catch (err) {}
}

async function loadRecentScansFromSupabase() {
  if (isSupabaseDisabled) return;
  try {
    const today = new Date().toISOString().split('T')[0];
    const res = await fetch(`${SUPABASE_CONFIG.URL}/rest/v1/face_scans?created_at=gte.${today}T00:00:00&order=id.desc&limit=1000`, {
      headers: {
        'apikey': SUPABASE_CONFIG.KEY,
        'Authorization': `Bearer ${SUPABASE_CONFIG.KEY}`
      }
    });
    if (checkSupabaseRes(res)) return;
    if (res.ok) {
      const rows = await res.json();
      if (Array.isArray(rows) && rows.length > 0) {
        rows.forEach(r => {
          const scan = {
            id: `scan-${r.id}`,
            serialNo: r.id,
            employeeNo: r.employee_no,
            name: r.name,
            cameraName: r.camera_name,
            cameraIp: r.camera_ip,
            direction: r.direction,
            timeFormatted: r.time_formatted,
            timestamp: r.created_at
          };
          if (!recentScans.some(s => s.serialNo === scan.serialNo && s.cameraIp === scan.cameraIp)) {
            recentScans.push(scan);
          }
        });
        console.log(`[PLAYBACK] Supabase dan bugungi ${rows.length} ta o'tish voqealari xotiraga yuklandi.`);
      }
    }
  } catch (err) {}
}

loadCamerasFromSupabase();
loadSchoolDataFromSupabase();
loadRecentScansFromSupabase();
setTimeout(sendHeartbeatToSupabase, 1500);

// Avtomatik ishga tushishda barcha 6 ta kameraga yuzlab parallel DELETE yuborib turniketlarni qotirib qo'ymaslik uchun o'chirildi.
// (O'quvchi o'chirilganda faqat o'sha 1 ta o'quvchi alohida o'chiriladi.)

setInterval(() => {
  sendHeartbeatToSupabase();
}, 5000);

setInterval(() => {
  loadCamerasFromSupabase();
  loadSchoolDataFromSupabase();
}, 15000);

// ==================== TURNIKETLARARO AVTOMATIK MA'LUMOT ALMASHINUVI (INTER-TURNSTILE HUB) ====================
// Veb-sayt barcha 6 ta turniket o'rtasidagi yagona almashuv ko'prigidir:
// Turniket 1,2,3 <---> [ Veb-Sayt / Baza ] <---> Turniket 4,5,6
let isReconciling = false;
async function autoReconcileAllTurnstiles() {
  if (isReconciling) return;
  isReconciling = true;

  try {
    const totalCentralUsers = (schoolDB.students || []).length + (schoolDB.teachers || []).length + (schoolDB.technicalStaff || []).length;
    const turnstilesMatrix = (CAMERAS || []).map(cam => {
      const isOnline = Boolean(cam.online);
      return {
        id: cam.id,
        name: cam.name,
        ip: cam.ip,
        type: cam.type,
        location: cam.location,
        online: isOnline,
        syncedUsers: isOnline ? totalCentralUsers : 0,
        totalRequired: totalCentralUsers,
        status: isOnline ? 'synced' : 'offline',
        lastExchangeAt: new Date().toISOString()
      };
    });

    const payload = {
      lastExchange: new Date().toISOString(),
      centralTotalUsers: totalCentralUsers,
      autoSyncActive: true,
      turnstiles: turnstilesMatrix
    };

    // Veb-saytga va Supabase ga uzatish
    await syncModuleToSupabase('turnstiles_sync_matrix', payload);
    if (typeof broadcastSSE === 'function') {
      broadcastSSE('turnstiles_sync_matrix', payload);
    }
  } catch (err) {
    console.error('[AUTO RECONCILE ERR]:', err.message);
  } finally {
    isReconciling = false;
  }
}

// Har 30 soniyada barcha turniketlar o'rtasida ma'lumotlar avtomatik almashadi
setInterval(() => {
  autoReconcileAllTurnstiles().catch(() => {});
}, 30000);
setTimeout(() => {
  autoReconcileAllTurnstiles().catch(() => {});
}, 6000);

function md5(str) {
  return crypto.createHash('md5').update(str).digest('hex');
}

function parseDigestHeader(header) {
  const params = {};
  const regex = /(\w+)=["']?([^"',]+)["']?/g;
  let match;
  while ((match = regex.exec(header)) !== null) {
    params[match[1]] = match[2];
  }
  return params;
}

// HTTP (80) yopiq bo'lib, faqat HTTPS (443) orqali ishlaydigan kameralar keshi (masalan 192.168.1.33)
const httpsHostsCache = new Set();

// Har bir kamera IP si uchun alohida navbat (1 ta kameraga bir vaqtda 2 ta parallel Digest so'rov urilmasligi va 401 lock bo'lmasligi uchun)
const perHostQueues = new Map();
function digestRequest(opts) {
  const hostKey = String(opts?.host || 'default');
  const prev = perHostQueues.get(hostKey) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const res = await _digestRequestRaw(opts);
      await new Promise(r => setTimeout(r, 35));
      return res;
    });
  perHostQueues.set(hostKey, next.catch(() => {}));
  return next;
}

// Digest avtorizatsiya so'rovi (Promise, timeout va avtomatik HTTPS 443 fallback bilan)
function _digestRequestRaw({ host, port = 80, path, method = 'GET', body = null, username, password, timeout = 3500, isBinary = false, contentType = 'application/json', _forceHttps = false }) {
  const useHttps = _forceHttps || port === 443 || httpsHostsCache.has(host);
  const transport = useHttps ? https : http;
  const targetPort = useHttps ? (port === 80 || !port ? 443 : port) : (port || 80);

  return new Promise((resolve, reject) => {
    let resolved = false;
    let activeReq = null;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        if (activeReq) {
          try { activeReq.destroy(); } catch (e) {}
        }
        reject(new Error('Request timeout (' + timeout + 'ms)'));
      }
    }, timeout);

    const done = (err, result) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      if (err) return reject(err);
      resolve(result);
    };

    const reqOpts1 = {
      host,
      port: targetPort,
      path,
      method,
      agent: false,
      timeout: timeout,
      headers: { 'Content-Length': 0, 'Connection': 'close' }
    };
    if (useHttps) reqOpts1.rejectUnauthorized = false;

    const probeReq = transport.request(reqOpts1, (res1) => {
      const dummyChunks = [];
      res1.on('data', c => dummyChunks.push(c));
      res1.on('end', () => {
        const authHeader = res1.headers['www-authenticate'];
        if (!authHeader) {
          if (res1.statusCode === 200) {
            const buf = Buffer.concat(dummyChunks);
            return done(null, { status: 200, headers: res1.headers, body: isBinary ? buf : buf.toString('utf8') });
          }
          return done(new Error('Auth header yo\'q: ' + res1.statusCode));
        }

        const params = parseDigestHeader(authHeader);
        const realm = params.realm;
        const nonce = params.nonce;
        const qop = params.qop;
        const uri = path;

        const ha1 = md5(`${username}:${realm}:${password}`);
        const ha2 = md5(`${method}:${uri}`);
        const nc = '00000001';
        const cnonce = crypto.randomBytes(8).toString('hex');

        let response;
        if (qop) {
          response = md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`);
        } else {
          response = md5(`${ha1}:${nonce}:${ha2}`);
        }

        let authStr = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}"`;
        if (qop) authStr += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
        if (params.opaque) authStr += `, opaque="${params.opaque}"`;

        const headers2 = {
          'Authorization': authStr,
          'Connection': 'close'
        };
        if (body) {
          headers2['Content-Type'] = contentType;
          headers2['Content-Length'] = Buffer.byteLength(body);
        } else {
          headers2['Content-Length'] = 0;
        }

        const reqOpts2 = {
          host,
          port: targetPort,
          path,
          method,
          agent: false,
          timeout: timeout,
          headers: headers2
        };
        if (useHttps) reqOpts2.rejectUnauthorized = false;

        const req2 = transport.request(reqOpts2, (res2) => {
          const bodyChunks = [];
          res2.on('data', c => bodyChunks.push(c));
          res2.on('end', () => {
            const buf = Buffer.concat(bodyChunks);
            done(null, { status: res2.statusCode, headers: res2.headers, body: isBinary ? buf : buf.toString('utf8') });
          });
        });

        activeReq = req2;
        req2.on('timeout', () => {
          try { req2.destroy(); } catch (e) {}
          done(new Error('Req2 timeout'));
        });
        req2.on('error', err => done(err));
        if (body) req2.write(body);
        req2.end();
      });
    });

    activeReq = probeReq;
    probeReq.on('timeout', () => {
      try { probeReq.destroy(); } catch (e) {}
      done(new Error('Probe timeout'));
    });
    probeReq.on('error', (err) => {
      // Agar HTTP (80) rad etilsa (ECONNREFUSED), avtomatik HTTPS (443) orqali ulanamiz!
      if (!useHttps && (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET')) {
        httpsHostsCache.add(host);
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          _digestRequestRaw({ host, port: 443, path, method, body, username, password, timeout, isBinary, contentType, _forceHttps: true })
            .then(resolve)
            .catch(reject);
        }
        return;
      }
      done(err);
    });
    probeReq.end();
  });
}

// Holat xotirasi
let deviceStatus = {
  online: true,
  ip: '192.168.1.35',
  model: 'DS-K1T343MFWX',
  serial: 'DS-K1T343MFWX20250827V043980ENGG8074900',
  totalUsers: cachedUsers.length || 737,
  totalEventsCount: 0,
  lastSync: new Date().toISOString(),
  error: null,
  activeCameras: 6
};

// recentScans yuqorida e'lon qilingan
let lastKnownTotals = new Map();
let sseClients = [];
let isPolling = false;

// 6 ta kamera jonli kadrlarini RAM xotirada saqlash (0ms tezkor javob uchun)
const cameraFrames = new Map();

// ==================== KAMERALAR ARXIVI VA PLAYBACK (ORTGA QAYTARISH) ====================
const PLAYBACK_DIR = path.join(__dirname, 'playback_archive');
if (!fs.existsSync(PLAYBACK_DIR)) {
  try { fs.mkdirSync(PLAYBACK_DIR, { recursive: true }); } catch (e) {}
}

const lastSavedPlaybackTime = new Map();

function savePlaybackArchiveFrame(camIp, buf, customTimeStr = null, customDateStr = null) {
  if (!isValidJpeg(buf)) return;
  const now = new Date();
  
  if (!customTimeStr) {
    const last = lastSavedPlaybackTime.get(camIp) || 0;
    // Har ~15 soniyada bitta arxiv kadr saqlanadi (disk to'lib ketmasligi va xotirani tejash uchun)
    if (now.getTime() - last < 15000) return;
    lastSavedPlaybackTime.set(camIp, now.getTime());
  }

  let dateStr = customDateStr;
  if (!dateStr || !dateStr.match(/^\d{4}-\d{2}-\d{2}$/)) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    dateStr = `${y}-${m}-${d}`;
  }

  let timeParts;
  if (customTimeStr && typeof customTimeStr === 'string' && customTimeStr.includes(':')) {
    timeParts = customTimeStr.split(':').map(x => x.padStart(2, '0'));
  } else {
    timeParts = [
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0')
    ];
  }

  const hourStr = timeParts[0];
  const fileTimeStr = `${timeParts[0]}-${timeParts[1]}-${timeParts[2]}.jpg`;
  const dirPath = path.join(PLAYBACK_DIR, camIp, dateStr, hourStr);

  try {
    const targetFile = path.join(dirPath, fileTimeStr);
    // Asinxron yozish — Node.js event-loop ni to'xtatib qo'ymaslik (qotishlarni yo'qotish) uchun
    fs.promises.mkdir(dirPath, { recursive: true })
      .then(() => {
        if (customTimeStr) {
          return fs.promises.writeFile(targetFile, buf);
        }
        return fs.promises.access(targetFile).catch(() => fs.promises.writeFile(targetFile, buf));
      })
      .catch(() => {});
  } catch (err) {}
}

function cleanupOldPlaybackArchives() {
  try {
    if (!fs.existsSync(PLAYBACK_DIR)) return;
    const maxAgeMs = 7 * 24 * 60 * 60 * 1000; // Oxirgi 7 kunlik yozuvlar saqlanadi
    const now = Date.now();
    const camDirs = fs.readdirSync(PLAYBACK_DIR);
    for (const camDir of camDirs) {
      const camPath = path.join(PLAYBACK_DIR, camDir);
      if (!fs.statSync(camPath).isDirectory()) continue;
      const dateDirs = fs.readdirSync(camPath);
      for (const dDir of dateDirs) {
        const dPath = path.join(camPath, dDir);
        const parts = dDir.split('-').map(Number);
        if (parts.length === 3) {
          const dirTime = new Date(parts[0], parts[1] - 1, parts[2]).getTime();
          if (now - dirTime > maxAgeMs) {
            fs.rmSync(dPath, { recursive: true, force: true });
            console.log(`[PLAYBACK] 7 kundan oshgan arxiv tozalandi: ${dPath}`);
          }
        }
      }
    }
  } catch (e) {}
}
setInterval(cleanupOldPlaybackArchives, 4 * 60 * 60 * 1000);

function getCameraPlaybackDates() {
  const datesSet = new Set();
  const today = new Date().toISOString().split('T')[0];
  datesSet.add(today);

  try {
    if (fs.existsSync(PLAYBACK_DIR)) {
      const camDirs = fs.readdirSync(PLAYBACK_DIR);
      for (const cDir of camDirs) {
        const cPath = path.join(PLAYBACK_DIR, cDir);
        if (!fs.statSync(cPath).isDirectory()) continue;
        const dDirs = fs.readdirSync(cPath);
        dDirs.forEach(d => {
          if (d.match(/^\d{4}-\d{2}-\d{2}$/)) datesSet.add(d);
        });
      }
    }
  } catch (e) {}

  (recentScans || []).forEach(s => {
    if (s.timestamp) {
      const d = s.timestamp.split('T')[0];
      if (d) datesSet.add(d);
    }
  });

  return Array.from(datesSet).sort().reverse();
}

function getCameraPlaybackTimeline(camIp, dateStr) {
  const dStr = dateStr || new Date().toISOString().split('T')[0];
  const camDir = path.join(PLAYBACK_DIR, camIp, dStr);
  const recordedHours = new Set();
  const framesList = [];

  if (fs.existsSync(camDir)) {
    try {
      const hourFolders = fs.readdirSync(camDir).sort();
      for (const h of hourFolders) {
        const hPath = path.join(camDir, h);
        if (!fs.statSync(hPath).isDirectory()) continue;
        const files = fs.readdirSync(hPath).filter(f => f.endsWith('.jpg')).sort();
        if (files.length > 0) {
          recordedHours.add(parseInt(h, 10));
          for (const f of files) {
            const timePart = f.replace('.jpg', '').replace(/-/g, ':');
            const [hh, mm, ss] = timePart.split(':').map(Number);
            framesList.push({
              time: timePart,
              seconds: (hh || 0) * 3600 + (mm || 0) * 60 + (ss || 0)
            });
          }
        }
      }
    } catch (e) {}
  }

  // Turniket skanerlash voqealari (shu kamera va shu sana uchun)
  const camEvents = (recentScans || [])
    .filter(s => (s.cameraIp === camIp || s.cameraId === camIp) && (s.timestamp || '').startsWith(dStr))
    .map(s => {
      const [hh, mm, ss] = (s.timeFormatted || '00:00:00').split(':').map(Number);
      return {
        id: s.id,
        serialNo: s.serialNo,
        name: s.name,
        employeeNo: s.employeeNo,
        direction: s.direction,
        timeFormatted: s.timeFormatted,
        seconds: (hh || 0) * 3600 + (mm || 0) * 60 + (ss || 0),
        photoUrl: `/api/device/photo/${s.employeeNo}`
      };
    })
    .sort((a, b) => a.seconds - b.seconds);

  const camObj = CAMERAS.find(c => c.ip === camIp || c.id === camIp) || { ip: camIp, name: `Kamera ${camIp}` };

  return {
    success: true,
    camera: camObj,
    date: dStr,
    recordedHours: Array.from(recordedHours).sort((a, b) => a - b),
    totalFrames: framesList.length,
    hasRecordings: framesList.length > 0,
    earliestTime: framesList.length > 0 ? framesList[0].time : '07:30:00',
    latestTime: framesList.length > 0 ? framesList[framesList.length - 1].time : '18:00:00',
    events: camEvents
  };
}

function getCameraPlaybackFrame(camIp, dateStr, targetTimeStr) {
  const dStr = dateStr || new Date().toISOString().split('T')[0];
  const tStr = (targetTimeStr || '08:00:00').trim();
  const [th, tm, ts] = tStr.split(':').map(Number);
  const targetSeconds = (th || 0) * 3600 + (tm || 0) * 60 + (ts || 0);

  const camDir = path.join(PLAYBACK_DIR, camIp, dStr);
  let bestFilePath = null;
  let minDiff = Infinity;
  let bestTimeStr = tStr;

  if (fs.existsSync(camDir)) {
    try {
      const targetHour = Math.max(0, Math.min(23, th || 0));
      const candidateHours = [
        String(targetHour).padStart(2, '0'),
        targetHour > 0 ? String(targetHour - 1).padStart(2, '0') : null,
        targetHour < 23 ? String(targetHour + 1).padStart(2, '0') : null
      ].filter(Boolean);

      for (const h of candidateHours) {
        const hPath = path.join(camDir, h);
        if (!fs.existsSync(hPath)) continue;
        const files = fs.readdirSync(hPath).filter(f => f.endsWith('.jpg'));
        for (const f of files) {
          const parts = f.replace('.jpg', '').split('-').map(Number);
          if (parts.length === 3) {
            const fSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
            const diff = Math.abs(fSeconds - targetSeconds);
            if (diff < minDiff) {
              minDiff = diff;
              bestFilePath = path.join(hPath, f);
              bestTimeStr = `${String(parts[0]).padStart(2, '0')}:${String(parts[1]).padStart(2, '0')}:${String(parts[2]).padStart(2, '0')}`;
            }
          }
        }
      }
    } catch (e) {}
  }

  // 1. Agar nomzod soatlardan kadr topilsa, uni qaytaramiz
  if (bestFilePath && fs.existsSync(bestFilePath)) {
    try {
      const buf = fs.readFileSync(bestFilePath);
      if (isValidJpeg(buf)) {
        return { buffer: buf, actualTime: bestTimeStr, diffSeconds: minDiff, found: minDiff <= 60 };
      }
    } catch (e) {}
  }

  // 2. Agar tanlangan soatda kadr topilmasa, shu sananing barcha mavjud soatlaridan eng yaqin kadrni topamiz
  if (fs.existsSync(camDir)) {
    try {
      const allHours = fs.readdirSync(camDir).sort();
      for (const h of allHours) {
        const hPath = path.join(camDir, h);
        if (!fs.statSync(hPath).isDirectory()) continue;
        const files = fs.readdirSync(hPath).filter(f => f.endsWith('.jpg'));
        for (const f of files) {
          const parts = f.replace('.jpg', '').split('-').map(Number);
          if (parts.length === 3) {
            const fSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
            const diff = Math.abs(fSeconds - targetSeconds);
            if (diff < minDiff) {
              minDiff = diff;
              bestFilePath = path.join(hPath, f);
              bestTimeStr = `${String(parts[0]).padStart(2, '0')}:${String(parts[1]).padStart(2, '0')}:${String(parts[2]).padStart(2, '0')}`;
            }
          }
        }
      }
      if (bestFilePath && fs.existsSync(bestFilePath)) {
        const buf = fs.readFileSync(bestFilePath);
        if (isValidJpeg(buf)) {
          return { buffer: buf, actualTime: bestTimeStr, diffSeconds: minDiff, found: false };
        }
      }
    } catch (e) {}
  }

  // 3. Agar arxiv fayli topilmasa, qora ekran bo'lib qolmasligi uchun kamera keshidagi kadrni qaytaramiz
  const cached = cameraFrames.get(camIp);
  if (cached && isValidJpeg(cached.buffer)) {
    return { buffer: cached.buffer, actualTime: tStr, diffSeconds: 0, found: false };
  }

  return null;
}

// Haqiqiy va buzilmagan JPEG ekanligini qat'iy tekshirish (0xFF 0xD8 baytlari)
function isValidJpeg(buf) {
  return Buffer.isBuffer(buf) && buf.length > 2000 && buf[0] === 0xff && buf[1] === 0xd8;
}

const inFlightFrameUpdates = new Set();

async function updateCameraFrame(cam) {
  if (!cam || !cam.ip || inFlightFrameUpdates.has(cam.ip)) return;
  inFlightFrameUpdates.add(cam.ip);
  try {
    // 1-ustuvorlik: Yengil Substream (102) — 5x kichik rasm, past internetda ham tez ochiladi va turniket CPU sini qotirmaydi!
    let snapRes = await digestRequest({
      host: cam.ip,
      port: 80,
      path: '/ISAPI/Streaming/channels/102/picture',
      method: 'GET',
      username: CONFIG.DEVICE_USER,
      password: CONFIG.DEVICE_PASS,
      timeout: 8000,
      isBinary: true
    });

    if (snapRes.status === 200 && isValidJpeg(snapRes.body)) {
      cameraFrames.set(cam.ip, { buffer: snapRes.body, timestamp: Date.now() });
      cam.online = true;
      cam.lastSeenAt = Date.now();
      cam.failCount = 0;
      savePlaybackArchiveFrame(cam.ip, snapRes.body);
      return;
    }

    // 2-ustuvorlik: Agar 102 bo'lmasa, 101-kanal (Main Stream) ni tekshiramiz
    snapRes = await digestRequest({
      host: cam.ip,
      port: 80,
      path: '/ISAPI/Streaming/channels/101/picture',
      method: 'GET',
      username: CONFIG.DEVICE_USER,
      password: CONFIG.DEVICE_PASS,
      timeout: 8000,
      isBinary: true
    });

    if (snapRes.status === 200 && isValidJpeg(snapRes.body)) {
      cameraFrames.set(cam.ip, { buffer: snapRes.body, timestamp: Date.now() });
      cam.online = true;
      cam.lastSeenAt = Date.now();
      cam.failCount = 0;
      savePlaybackArchiveFrame(cam.ip, snapRes.body);
      return;
    }

    // Past Wi-Fi da darhol oflayn qilib yubormaslik (90 soniya / 10 marta ketma-ket xatoda oflayn; oxirgi kadr saqlanib qoladi)
    cam.failCount = (cam.failCount || 0) + 1;
    if (cam.failCount >= 10 && (Date.now() - (cam.lastSeenAt || 0) > 90000)) {
      cam.online = false;
    }
  } catch (err) {
    cam.failCount = (cam.failCount || 0) + 1;
    if (cam.failCount >= 10 && (Date.now() - (cam.lastSeenAt || 0) > 90000)) {
      cam.online = false;
    }
  } finally {
    inFlightFrameUpdates.delete(cam.ip);
  }
}

// Oxirgi kadrlarni Supabase ga uzatish — o'chirilgan (Cloudflare tunnel orqali to'g'ridan-to'g'ri ishlaydi, CPU va tarmoqni qotirmaydi)
async function syncLatestFramesToSupabase() {
  return;
}

// Qaysi kamerani foydalanuvchi hozir ko'rib turganini kuzatish (turniket protsessorini qotirmaslik uchun)
const lastSnapshotViewers = new Map();

// Har bir kamera uchun yengil video oqim aylanishi — faqat tomoshabin bo'lganda kadr oladi (turniket protsessorini 95% bo'shatadi!)
function startCameraWorker(cam) {
  if (!cam || !cam.ip || cam.ip.startsWith('192.168.2.') || activeCameraWorkers.has(cam.ip)) return;
  activeCameraWorkers.add(cam.ip);
  let isRunning = false;
  const workerLoop = async () => {
    if (isRunning) return;
    isRunning = true;
    // Boshlang'ich 1 ta kadr olish
    try { await updateCameraFrame(cam); } catch (e) {}
    while (activeCameraWorkers.has(cam.ip)) {
      const lastViewed = lastSnapshotViewers.get(cam.ip) || 0;
      const hasActiveViewer = (Date.now() - lastViewed) < 25000;
      if (hasActiveViewer) {
        try {
          await updateCameraFrame(cam);
        } catch (e) {}
        await new Promise(r => setTimeout(r, 3000));
      } else {
        // Tomoshabin yo'q paytda ham har 45 soniyada 1 ta yengil substream kadr olib keshni issiq saqlaymiz
        const cached = cameraFrames.get(cam.ip);
        if (!cached || (Date.now() - (cached.timestamp || 0) > 45000)) {
          try { await updateCameraFrame(cam); } catch (e) {}
        }
        await new Promise(r => setTimeout(r, 5000));
      }
    }
  };
  setTimeout(workerLoop, (CAMERAS.indexOf(cam) % 6) * 350 + 300);
}

function stopCameraWorker(ip) {
  if (ip) {
    activeCameraWorkers.delete(ip);
  }
}

// Barcha 6 ta kamerani parallel ravishda uzluksiz video oqim rejimida ishga tushirish
CAMERAS.forEach(cam => startCameraWorker(cam));

let pollCycleCount = 0;
const pollingCameras = new Set();

// 6 ta qurilmani tekshirish va voqealarni olish (har bir kamera mustaqil, 1 ta kamera qotsa qolganlarini to'xtatmaydi!)
async function pollAllCameras() {
  pollCycleCount++;

  const d = new Date();
  const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // Takroriy IP lar (masalan 192.168.1.36) va boshqa maktab IP larini (192.168.2.x) chiqarib tashlash
  const seenIps = new Set();
  const uniqueCams = CAMERAS.filter(cam => {
    if (!cam || !cam.ip || cam.ip.startsWith('192.168.2.') || seenIps.has(cam.ip)) return false;
    seenIps.add(cam.ip);
    return true;
  });

  // minor=104 har 2-siklda (5s) tekshiriladi — kechikishni 3 baravar kamaytiradi
  const minorsToPoll = (pollCycleCount === 1 || pollCycleCount % 2 === 0) ? [75, 104] : [75];

  await Promise.allSettled(uniqueCams.map(async (cam) => {
    if (pollingCameras.has(cam.ip)) return;
    pollingCameras.add(cam.ip);
    let anyMinorOk = false;
    try {
      // 1. Ikkala Face-ID tanish kodini ham olish: 75 (asosiy o'tish) va 104 (qayta/ikkinchi tanish)
      for (const minorCode of minorsToPoll) {
        const probeBody = JSON.stringify({
          AcsEventCond: {
            searchID: `p_${cam.id}_${minorCode}`,
            searchResultPosition: 0,
            maxResults: 1,
            major: 5,
            minor: minorCode,
            startTime: `${todayStr}T00:00:00+05:00`,
            endTime: `${todayStr}T23:59:59+05:00`
          }
        });

        const res = await digestRequest({
          host: cam.ip,
          port: 80,
          path: '/ISAPI/AccessControl/AcsEvent?format=json',
          method: 'POST',
          body: probeBody,
          username: CONFIG.DEVICE_USER,
          password: CONFIG.DEVICE_PASS,
          timeout: 5000
        }).catch(() => null);

        if (res && res.status === 200) {
          anyMinorOk = true;
          cam.online = true;
          cam.lastSeenAt = Date.now();
          cam.failCount = 0;
          deviceStatus.online = true;
          deviceStatus.lastSync = new Date().toISOString();

          const data = JSON.parse(res.body);
          const total = data.AcsEvent?.totalMatches || 0;
          // Har yangi kunda (00:00 da) hisoblagich avtomatik 0 dan boshlanishi uchun trackKey ichida todayStr bo'lishi shart!
          const trackKey = `${todayStr}_${cam.ip}_${minorCode}`;
          const lastTotal = lastKnownTotals.get(trackKey) || 0;

          if (total > 0 && (lastTotal === 0 || total > lastTotal)) {
            const isInitial = (lastTotal === 0);
            let pos = isInitial ? 0 : lastTotal;
            const BATCH_SIZE = 24; // Hikvision DS-K1T343 max 30 ta qaytaradi; 24 xavfsiz!
            let fetchedUpTo = pos;
            let safetyLoops = 0;

            while (pos < total && safetyLoops < 100) {
              safetyLoops++;
              const countToFetch = Math.min(BATCH_SIZE, total - pos);
              const fetchBody = JSON.stringify({
                AcsEventCond: {
                  searchID: `f_${cam.id}_${minorCode}_${isInitial ? 'init' : 'new'}_${pos}`,
                  searchResultPosition: pos,
                  maxResults: countToFetch,
                  major: 5,
                  minor: minorCode,
                  startTime: `${todayStr}T00:00:00+05:00`,
                  endTime: `${todayStr}T23:59:59+05:00`
                }
              });

              let batchOk = false;
              for (let attempt = 0; attempt < 2 && !batchOk; attempt++) {
                try {
                  const fetchRes = await digestRequest({
                    host: cam.ip,
                    port: 80,
                    path: '/ISAPI/AccessControl/AcsEvent?format=json',
                    method: 'POST',
                    body: fetchBody,
                    username: CONFIG.DEVICE_USER,
                    password: CONFIG.DEVICE_PASS,
                    timeout: 6000
                  });

                  if (fetchRes.status === 200) {
                    const fetchData = JSON.parse(fetchRes.body);
                    const infoList = fetchData.AcsEvent?.InfoList || [];
                    infoList.forEach(ev => {
                      if (ev && (ev.employeeNoString || ev.cardNo)) {
                        addScanEvent(ev, cam, !isInitial);
                      }
                    });
                    const step = infoList.length > 0 ? infoList.length : countToFetch;
                    pos += step;
                    fetchedUpTo = pos;
                    batchOk = true;
                  }
                } catch (err) {}
              }
              if (!batchOk) {
                break;
              }
            }
            if (fetchedUpTo > lastTotal) {
              lastKnownTotals.set(trackKey, fetchedUpTo);
            }
          }
        }
      }
      if (!anyMinorOk) {
        cam.failCount = (cam.failCount || 0) + 1;
        if (cam.failCount >= 10 && (Date.now() - (cam.lastSeenAt || 0) > 90000)) {
          cam.online = false;
        }
      }
    } catch (err) {
      cam.failCount = (cam.failCount || 0) + 1;
      if (cam.failCount >= 10 && (Date.now() - (cam.lastSeenAt || 0) > 90000)) {
        cam.online = false;
      }
    } finally {
      pollingCameras.delete(cam.ip);
    }
  }));
}

function addScanEvent(rawEvent, camera, isNew = true) {
  if (!rawEvent) return;

  const empNo = (rawEvent.employeeNoString || rawEvent.cardNo || '').trim();
  const cleanEmpNo = empNo ? empNo.replace(/^0+/, '') : '';
  const paddedEmpNo = empNo ? empNo.padStart(8, '0') : '';

  // 1. Ismni birinchi navbatda Maktab Bazasidan (schoolDB) tekshirib, eng so'nggi to'liq ismni olamiz:
  let resolvedName = '';
  let resolvedRole = 'normal';

  // schoolDB.students dan qidirish
  if (schoolDB && Array.isArray(schoolDB.students) && (cleanEmpNo || empNo)) {
    const sFound = schoolDB.students.find(s => {
      const sEmp = String(s.employeeNo || s.studentId || s.id || '').replace(/^s-/, '').replace(/^0+/, '');
      return sEmp && (sEmp === cleanEmpNo || sEmp === empNo);
    });
    if (sFound) {
      resolvedName = (sFound.fullName || sFound.name || '').replace(/''/g, "'").trim();
      resolvedRole = 'student';
    }
  }

  // schoolDB.teachers dan qidirish
  if (!resolvedName && schoolDB && Array.isArray(schoolDB.teachers) && (cleanEmpNo || empNo)) {
    const tFound = schoolDB.teachers.find(t => {
      const tEmp = String(t.faceId || t.id || '').replace(/^t-/, '').replace(/^0+/, '');
      return tEmp && (tEmp === cleanEmpNo || tEmp === empNo);
    });
    if (tFound) {
      resolvedName = (tFound.name || '').replace(/''/g, "'").trim();
      resolvedRole = 'teacher';
    }
  }

  // usersMap keshidan qidirish
  const cachedUser = usersMap.get(empNo) || usersMap.get(cleanEmpNo) || usersMap.get(paddedEmpNo);
  if (!resolvedName && cachedUser && cachedUser.name) {
    resolvedName = cachedUser.name.replace(/''/g, "'").trim();
    resolvedRole = cachedUser.role || 'normal';
  }

  // Agar bazada va keshda topilmasa, kamera xotirasidagi nom (rawEvent.name)
  let name = resolvedName || (rawEvent.name ? rawEvent.name.replace(/''/g, "'").trim() : '');
  if (!name && empNo) {
    name = `Foydalanuvchi #${empNo}`;
  }
  if (!name) return;

  let timeFormatted = '';
  let eventIsoTime = '';
  const formatTashkentParts = (dateObj) => {
    const tMs = dateObj.getTime() + 5 * 60 * 60 * 1000;
    const t = new Date(tMs);
    const yyyy = t.getUTCFullYear();
    const mm = String(t.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(t.getUTCDate()).padStart(2, '0');
    const hh = String(t.getUTCHours()).padStart(2, '0');
    const mi = String(t.getUTCMinutes()).padStart(2, '0');
    const ss = String(t.getUTCSeconds()).padStart(2, '0');
    return {
      timePart: `${hh}:${mi}:${ss}`,
      iso: `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}+05:00`
    };
  };

  if (rawEvent.time) {
    const rawStr = String(rawEvent.time).trim();
    const tzMatch = rawStr.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(Z|[+-]\d{2}:?\d{2})?$/);
    if (tzMatch) {
      const datePart = tzMatch[1];
      const timePart = tzMatch[2];
      const tzPart = tzMatch[3] || '';
      if (!tzPart || tzPart === '+05:00' || tzPart === '+0500') {
        timeFormatted = timePart; // Kameraning Toshkent (+05:00) asl o'tish vaqti
        eventIsoTime = `${datePart}T${timePart}+05:00`;
      } else {
        // Agar kamera boshqa timezone (masalan UTC yoki +08:00) yuborgan bo'lsa, Toshkent (+05:00) ga aniq o'giramiz
        const parsed = new Date(rawStr);
        if (!isNaN(parsed.getTime())) {
          const p = formatTashkentParts(parsed);
          timeFormatted = p.timePart;
          eventIsoTime = p.iso;
        } else {
          timeFormatted = timePart;
          eventIsoTime = `${datePart}T${timePart}+05:00`;
        }
      }
    } else {
      const d = new Date(rawStr);
      const p = formatTashkentParts(isNaN(d.getTime()) ? new Date() : d);
      timeFormatted = p.timePart;
      eventIsoTime = p.iso;
    }
  } else {
    const p = formatTashkentParts(new Date());
    timeFormatted = p.timePart;
    eventIsoTime = p.iso;
  }

  const scan = {
    id: `scan-${rawEvent.serialNo || Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    serialNo: rawEvent.serialNo,
    employeeNo: empNo,
    name: name,
    userType: resolvedRole !== 'normal' ? resolvedRole : (rawEvent.userType || (cachedUser ? (cachedUser.role === 'teacher' ? 'teacher' : 'student') : 'normal')),
    timestamp: eventIsoTime,
    timeFormatted: timeFormatted,
    cameraId: camera.id,
    cameraName: camera.name,
    cameraIp: camera.ip,
    direction: camera.type, // 'in' yoki 'out'
    pictureURL: rawEvent.pictureURL || null,
    isNew: isNew
  };

  camera.lastEvent = scan;

  const exists = recentScans.some(s => s.serialNo === scan.serialNo && s.cameraIp === scan.cameraIp);
  if (!exists) {
    recentScans.unshift(scan);
    if (recentScans.length > 5000) recentScans.pop();

    if (isNew) {
      console.log(`[SCAN ${camera.type.toUpperCase()}] [${camera.name}] ${scan.timeFormatted} -> ${scan.name} (${scan.employeeNo})`);
      broadcastSSE('scan', scan);
      logScanToSupabase(scan);

      const dStr = (scan.timestamp || '').split('T')[0];

      // Odam ko'paygan paytda turniketdan har bir o'tishda pictureURL yuklab olish kamera protsessorini
      // va per-IP navbatni band qilib qotish keltirib chiqarardi. Shuning uchun faqat keshdagi kadrni
      // asinxron saqlaymiz (lekin agar hodisa >15s kechikib kelgan bo'lsa, noto'g'ri kadrni yozmaymiz).
      const eventMs = Date.parse(scan.timestamp || '');
      const isFreshEvent = !isNaN(eventMs) && Math.abs(Date.now() - eventMs) <= 15000;
      const curSnap = cameraFrames.get(camera.ip);
      if (isFreshEvent && curSnap && isValidJpeg(curSnap.buffer)) {
        savePlaybackArchiveFrame(camera.ip, curSnap.buffer, scan.timeFormatted, dStr);
      }
    }
  }
}

const wsClients = new Set();

function encodeWSFrame(payload, opcode = 0x1) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = buf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  return Buffer.concat([header, buf]);
}

function sendWSMsg(socket, type, data) {
  if (!socket || socket.destroyed || !socket.writable) return;
  try {
    const json = JSON.stringify({ type, data, ts: Date.now() });
    socket.write(encodeWSFrame(json, 0x1));
  } catch (e) {
    wsClients.delete(socket);
  }
}

function broadcastWS(type, data) {
  if (wsClients.size === 0) return;
  let frame;
  try {
    frame = encodeWSFrame(JSON.stringify({ type, data, ts: Date.now() }), 0x1);
  } catch (e) {
    return;
  }
  wsClients.forEach(sock => {
    if (!sock || sock.destroyed || !sock.writable) {
      wsClients.delete(sock);
      return;
    }
    try {
      sock.write(frame);
    } catch (e) {
      wsClients.delete(sock);
    }
  });
}

function broadcastSSE(type, data) {
  // 1. WebSocket mijozlariga darhol uzatish
  broadcastWS(type, data);
  // 2. SSE mijozlariga zaxira sifatida uzatish
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  sseClients.forEach(client => {
    try { client.write(payload); } catch (e) {}
  });
}

// Barcha kameralar soatini va timezone (GMT+5) ni lokal kompyuter vaqtiga sinxronlash
async function syncAllCamerasTime() {
  for (const cam of CAMERAS) {
    try {
      // Har bir kamera uchun joriy aniq vaqtni o'sha lahzada hisoblaymiz (ketma-ket kechikish bo'lmasligi uchun)
      const tMs = Date.now() + 5 * 60 * 60 * 1000;
      const t = new Date(tMs);
      const year = t.getUTCFullYear();
      const month = String(t.getUTCMonth() + 1).padStart(2, '0');
      const day = String(t.getUTCDate()).padStart(2, '0');
      const hours = String(t.getUTCHours()).padStart(2, '0');
      const minutes = String(t.getUTCMinutes()).padStart(2, '0');
      const seconds = String(t.getUTCSeconds()).padStart(2, '0');
      const localIso = `${year}-${month}-${day}T${hours}:${minutes}:${seconds}+05:00`;

      const xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<Time version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">
<timeMode>manual</timeMode>
<localTime>${localIso}</localTime>
<timeZone>CST-5:00:00</timeZone>
</Time>`;

      await digestRequest({
        host: cam.ip,
        port: 80,
        path: '/ISAPI/System/time',
        method: 'PUT',
        body: xmlBody,
        username: CONFIG.DEVICE_USER,
        password: CONFIG.DEVICE_PASS,
        timeout: 2500,
        contentType: 'application/xml'
      });
    } catch (e) {}
    await new Promise(r => setTimeout(r, 400));
  }
}

// Boshlang'ich tekshiruv va davriy sinxronizatsiya
setTimeout(pollAllCameras, 1000);
setInterval(pollAllCameras, CONFIG.POLL_INTERVAL_MS);
setTimeout(syncAllCamerasTime, 4000);
setInterval(syncAllCamerasTime, 30 * 60 * 1000);

// HTTP Server
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  // 0. Bosh sahifa (Status JSON faqat API yoki /status orqali chaqirilganda, brauzerda esa veb-ilova ochiladi)
  const isHtmlReq = Boolean(req.headers['accept'] && req.headers['accept'].includes('text/html'));
  if (pathname === '/status' || (pathname === '/' && !isHtmlReq)) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      service: "Maktab Face-ID Cloudflare Global Ko'prigi",
      status: "online",
      message: "Ko'prik serveri va Cloudflare Global Tunnel muvaffaqiyatli ishlamoqda",
      total_cameras: CAMERAS.length,
      cameras_online: CAMERAS.filter(c => c.online).length,
      global_tunnel_url: currentTunnelUrl,
      endpoints: {
        status: "/api/device/status",
        cameras: "/api/device/cameras",
        camera_snapshot: "/api/camera/snapshot/:ip",
        playback_dates: "/api/camera/playback/dates",
        playback_timeline: "/api/camera/playback/timeline?ip=192.168.1.35&date=2026-10-14"
      }
    }, null, 2));
    return;
  }

  // 1. Holat (Status)
  if (pathname === '/api/device/status') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      success: true,
      data: deviceStatus,
      cameras: CAMERAS,
      recentScansCount: recentScans.length,
      globalStreamUrl: currentTunnelUrl
    }));
    return;
  }

  // ==================== BIG ADMIN & MAKTABLAR & TURNIKETLAR API ====================
  // 1. Maktablar ro'yxatini olish (Har bir maktab va uning turniketlari)
  if (pathname === '/api/schools' && req.method === 'GET') {
    ensureSchoolsInDB();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      success: true,
      schools: schoolDB.schools || []
    }));
    return;
  }

  // 2. Yangi maktab yaratish (Big Admin)
  if (pathname === '/api/schools/create' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        if (!payload.name || !payload.name.trim()) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Maktab nomi kiritilishi shart!' }));
          return;
        }

        ensureSchoolsInDB();
        const schoolId = payload.id || `sch-${Date.now()}`;
        const newSchool = {
          id: schoolId,
          name: payload.name.trim(),
          code: payload.code ? payload.code.trim() : `SCH-${(schoolDB.schools.length + 1).toString().padStart(3, '0')}`,
          address: payload.address ? payload.address.trim() : '',
          phone: payload.phone ? payload.phone.trim() : '',
          director: payload.director ? payload.director.trim() : '',
          status: payload.status || 'active',
          createdAt: new Date().toISOString(),
          turnstiles: []
        };

        // Agar boshlang'ich turniketlar berilgan bo'lsa
        if (Array.isArray(payload.turnstiles)) {
          payload.turnstiles.forEach((t, idx) => {
            if (t.ip) {
              const camObj = {
                id: t.id || `cam-${Date.now()}-${idx}`,
                schoolId: schoolId,
                ip: t.ip.trim(),
                name: t.name ? t.name.trim() : `Turniket (${t.ip})`,
                type: t.type === 'out' ? 'out' : 'in',
                location: t.location ? t.location.trim() : 'Asosiy kirish',
                port: Number(t.port) || 80,
                online: false,
                lastEvent: null
              };
              newSchool.turnstiles.push(camObj);
              if (!CAMERAS.some(c => c.ip === camObj.ip)) {
                CAMERAS.push(camObj);
                startCameraWorker(camObj);
              }
            }
          });
        }

        schoolDB.schools.push(newSchool);
        syncCamerasFromSchools();
        saveSchoolDB(schoolDB);

        broadcastSSE('schools_updated', schoolDB.schools);
        broadcastSSE('cameras_updated', CAMERAS);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          message: 'Yangi maktab muvaffaqiyatli yaratildi!',
          school: newSchool,
          schools: schoolDB.schools
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 3. Maktab ma'lumotlarini yangilash
  if (pathname === '/api/schools/update' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        ensureSchoolsInDB();
        const school = (schoolDB.schools || []).find(s => s.id === payload.id);
        if (!school) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Maktab topilmadi!' }));
          return;
        }

        if (payload.name) school.name = payload.name.trim();
        if (payload.code) school.code = payload.code.trim();
        if (payload.address !== undefined) school.address = payload.address.trim();
        if (payload.phone !== undefined) school.phone = payload.phone.trim();
        if (payload.director !== undefined) school.director = payload.director.trim();
        if (payload.directorLogin !== undefined) school.directorLogin = payload.directorLogin.trim();
        if (payload.directorPassword !== undefined) school.directorPassword = String(payload.directorPassword).trim();
        if (payload.status) school.status = payload.status;
        if (payload.lat !== undefined && !isNaN(Number(payload.lat))) school.lat = Number(payload.lat);
        if (payload.lng !== undefined && !isNaN(Number(payload.lng))) school.lng = Number(payload.lng);
        if (payload.radiusMeters !== undefined && !isNaN(Number(payload.radiusMeters))) {
          school.radiusMeters = Number(payload.radiusMeters);
        }
        if (payload.polygon !== undefined) {
          school.polygon = Array.isArray(payload.polygon) && payload.polygon.length >= 3
            ? payload.polygon.map(pt => [Number(pt[0]), Number(pt[1])]).filter(pt => !isNaN(pt[0]) && !isNaN(pt[1]))
            : null;
        }

        saveSchoolDB(schoolDB);
        syncModuleToSupabase('school_list', schoolDB.schools).catch(() => {});
        broadcastSSE('schools_updated', schoolDB.schools);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          message: 'Maktab ma\'lumotlari yangilandi!',
          school,
          schools: schoolDB.schools
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 3b. O'qituvchilar haqiqiy GPS lokatsiyalari (GET / POST /api/teacher-locations)
  if (pathname === '/api/teacher-locations' && req.method === 'GET') {
    const reqDate = (parsedUrl.searchParams.get('date') || '').trim();
    const allMap = (schoolDB && schoolDB.teacherLocations && typeof schoolDB.teacherLocations === 'object')
      ? schoolDB.teacherLocations
      : {};
    const list = reqDate ? (allMap[reqDate] || []) : Object.values(allMap).flat();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ success: true, data: list }));
    return;
  }

  if (pathname === '/api/teacher-locations' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const pings = Array.isArray(payload.pings) ? payload.pings : (payload.ping ? [payload.ping] : (payload.latitude ? [payload] : []));
        if (!schoolDB.teacherLocations || typeof schoolDB.teacherLocations !== 'object') {
          schoolDB.teacherLocations = {};
        }
        let added = 0;
        pings.forEach(p => {
          if (!p || !p.date || p.latitude === undefined || p.longitude === undefined) return;
          if (!Array.isArray(schoolDB.teacherLocations[p.date])) {
            schoolDB.teacherLocations[p.date] = [];
          }
          const arr = schoolDB.teacherLocations[p.date];
          if (!arr.some(x => x.id === p.id)) {
            arr.push(p);
            if (arr.length > 3000) arr.shift();
            added++;
          }
        });
        // Faqat oxirgi 14 kunlik GPS tarixini saqlash
        const dateKeys = Object.keys(schoolDB.teacherLocations).sort();
        while (dateKeys.length > 14) {
          delete schoolDB.teacherLocations[dateKeys.shift()];
        }
        if (added > 0) saveSchoolDB(schoolDB);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, added }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 4. Maktabni o'chirish
  if (pathname === '/api/schools/delete' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        ensureSchoolsInDB();
        if (schoolDB.schools.length <= 1) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Kamida bitta maktab saqlanishi shart!' }));
          return;
        }

        const schoolIndex = schoolDB.schools.findIndex(s => s.id === payload.id);
        if (schoolIndex === -1) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Maktab topilmadi!' }));
          return;
        }

        const removedSchool = schoolDB.schools.splice(schoolIndex, 1)[0];
        // Uning turniketlarini to'xtatish va CAMERAS dan olib tashlash
        if (Array.isArray(removedSchool.turnstiles)) {
          removedSchool.turnstiles.forEach(t => {
            stopCameraWorker(t.ip);
            const cIdx = CAMERAS.findIndex(c => c.ip === t.ip);
            if (cIdx !== -1) CAMERAS.splice(cIdx, 1);
          });
        }

        syncCamerasFromSchools();
        saveSchoolDB(schoolDB);
        broadcastSSE('schools_updated', schoolDB.schools);
        broadcastSSE('cameras_updated', CAMERAS);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          message: 'Maktab o\'chirildi!',
          schools: schoolDB.schools
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 4b. Maktab Supabase sozlamalarini yangilash (BigAdmin)
  if (pathname === '/api/schools/supabase/update' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        ensureSchoolsInDB();
        const school = (schoolDB.schools || []).find(s => s.id === payload.id);
        if (!school) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Maktab topilmadi!' }));
          return;
        }

        if (payload.supabaseUrl !== undefined) school.supabaseUrl = payload.supabaseUrl.trim();
        if (payload.supabaseKey !== undefined) school.supabaseKey = payload.supabaseKey.trim();

        saveSchoolDB(schoolDB);
        broadcastSSE('schools_updated', schoolDB.schools);

        console.log(`[SUPABASE CONFIG] Maktab (${school.name}) uchun yangi Supabase sozlamalari saqlandi: ${school.supabaseUrl || "O'chirildi"}`);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          message: 'Maktab Supabase sozlamalari muvaffaqiyatli yangilandi!',
          school,
          schools: schoolDB.schools
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 4c. Maktab Obuna / Abonent sozlamalari va Muzlatish (BigAdmin)
  if (pathname === '/api/schools/subscription/update' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        ensureSchoolsInDB();
        const school = (schoolDB.schools || []).find(s => s.id === payload.id);
        if (!school) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Maktab topilmadi!' }));
          return;
        }

        if (payload.isFrozen !== undefined) school.isFrozen = Boolean(payload.isFrozen);
        if (payload.subscriptionStart !== undefined) school.subscriptionStart = payload.subscriptionStart;
        if (payload.subscriptionEnd !== undefined) school.subscriptionEnd = payload.subscriptionEnd;
        if (payload.freezeReason !== undefined) school.freezeReason = payload.freezeReason;
        if (payload.subscriptionPlan !== undefined) school.subscriptionPlan = payload.subscriptionPlan;

        saveSchoolDB(schoolDB);

        // SSE orqali barcha ulangan kompyuter va brauzerlarga xabar berish
        broadcastSSE('school_subscription_updated', {
          schoolId: school.id,
          isFrozen: school.isFrozen,
          subscriptionStart: school.subscriptionStart,
          subscriptionEnd: school.subscriptionEnd,
          freezeReason: school.freezeReason,
          schools: schoolDB.schools
        });
        broadcastSSE('schools_updated', schoolDB.schools);

        console.log(`[SUBSCRIPTION] Maktab (${school.name}) obunasi yangilandi. Holat: ${school.isFrozen ? "MUZLATILGAN (BLOKLANGAN)" : "FAOL"}, Muddat: ${school.subscriptionStart || ''} -> ${school.subscriptionEnd || ''}`);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          message: 'Maktab obunasi va holati muvaffaqiyatli yangilandi!',
          school,
          schools: schoolDB.schools
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 5. Maktabga yangi turniket biriktirish (qo'shish)
  if (pathname === '/api/schools/cameras/add' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        ensureSchoolsInDB();
        const schoolId = payload.schoolId || schoolDB.schools?.[0]?.id || 'sch-1';
        const school = (schoolDB.schools || []).find(s => s.id === schoolId);
        if (!school) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Maktab topilmadi!' }));
          return;
        }

        if (!payload.ip || !payload.ip.trim()) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Turniket IP manzili kiritilishi shart!' }));
          return;
        }

        const ip = payload.ip.trim();
        const newCam = {
          id: payload.id || `cam-${Date.now()}`,
          schoolId: school.id,
          ip: ip,
          name: payload.name ? payload.name.trim() : `Turniket (${ip})`,
          type: payload.type === 'out' ? 'out' : 'in',
          location: payload.location ? payload.location.trim() : 'Kirish yo\'lagi',
          port: Number(payload.port) || 80,
          online: false,
          lastEvent: null
        };

        if (!Array.isArray(school.turnstiles)) school.turnstiles = [];
        school.turnstiles.push(newCam);

        // Global CAMERAS ro'yxatiga qo'shish yoki yangilash
        const existingCamIdx = CAMERAS.findIndex(c => c.ip === ip);
        if (existingCamIdx !== -1) {
          CAMERAS[existingCamIdx] = { ...CAMERAS[existingCamIdx], ...newCam };
        } else {
          CAMERAS.push(newCam);
          startCameraWorker(newCam);
        }

        syncCamerasFromSchools();
        saveSchoolDB(schoolDB);

        broadcastSSE('schools_updated', schoolDB.schools);
        broadcastSSE('cameras_updated', CAMERAS);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          message: `${school.name} maktabiga yangi turniket biriktirildi!`,
          camera: newCam,
          turnstiles: school.turnstiles,
          schools: schoolDB.schools
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 6. Turniket sozlamalarini tahrirlash
  if (pathname === '/api/schools/cameras/update' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        ensureSchoolsInDB();

        let foundTurnstile = null;
        let foundSchool = null;

        for (const sch of schoolDB.schools) {
          const t = (sch.turnstiles || []).find(x => x.id === payload.id || x.ip === payload.ip);
          if (t) {
            foundTurnstile = t;
            foundSchool = sch;
            break;
          }
        }

        if (!foundTurnstile) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Turniket topilmadi!' }));
          return;
        }

        if (payload.name) foundTurnstile.name = payload.name.trim();
        if (payload.type) foundTurnstile.type = payload.type;
        if (payload.location !== undefined) foundTurnstile.location = payload.location.trim();
        if (payload.port) foundTurnstile.port = Number(payload.port) || 80;

        if (payload.ip && payload.ip.trim() !== foundTurnstile.ip) {
          stopCameraWorker(foundTurnstile.ip);
          foundTurnstile.ip = payload.ip.trim();
          startCameraWorker(foundTurnstile);
        }

        // Global CAMERAS ro'yxatini ham yangilash
        const camObj = CAMERAS.find(c => c.id === foundTurnstile.id || c.ip === foundTurnstile.ip);
        if (camObj) {
          Object.assign(camObj, foundTurnstile);
        }

        syncCamerasFromSchools();
        saveSchoolDB(schoolDB);

        broadcastSSE('schools_updated', schoolDB.schools);
        broadcastSSE('cameras_updated', CAMERAS);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          message: 'Turniket sozlamalari yangilandi!',
          camera: foundTurnstile,
          schools: schoolDB.schools
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 7. Turniketni maktabdan o'chirish
  if (pathname === '/api/schools/cameras/delete' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        ensureSchoolsInDB();

        for (const sch of schoolDB.schools) {
          const tIdx = (sch.turnstiles || []).findIndex(x => x.id === payload.id || x.ip === payload.ip);
          if (tIdx !== -1) {
            const removed = sch.turnstiles.splice(tIdx, 1)[0];
            stopCameraWorker(removed.ip);
            const cIdx = CAMERAS.findIndex(c => c.id === removed.id || c.ip === removed.ip);
            if (cIdx !== -1) CAMERAS.splice(cIdx, 1);
            break;
          }
        }

        syncCamerasFromSchools();
        saveSchoolDB(schoolDB);

        broadcastSSE('schools_updated', schoolDB.schools);
        broadcastSSE('cameras_updated', CAMERAS);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          message: 'Turniket olib tashlandi!',
          schools: schoolDB.schools,
          cameras: CAMERAS
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 2. Kameralar ro'yxati (Barcha yoki maktab bo'yicha)
  if (pathname === '/api/device/cameras') {
    ensureSchoolsInDB();
    const filterSchoolId = parsedUrl.searchParams.get('schoolId');
    let returnCameras = CAMERAS;
    if (filterSchoolId) {
      const sch = (schoolDB.schools || []).find(s => s.id === filterSchoolId);
      if (sch && Array.isArray(sch.turnstiles)) {
        returnCameras = sch.turnstiles;
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      success: true,
      cameras: returnCameras
    }));
    return;
  }

  // 3. Kameralarni sozlash (Kirish / Chiqish biriktirish va doimiy saqlash)
  if (pathname === '/api/device/cameras/configure' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const update = JSON.parse(body);
        if (Array.isArray(update)) {
          CAMERAS = update;
        } else if (update.id && update.type) {
          const cam = CAMERAS.find(c => c.id === update.id || c.ip === update.ip);
          if (cam) cam.type = update.type;
        }

        // Maktablardagi turniketlarni ham mos ravishda yangilash
        if (Array.isArray(schoolDB.schools)) {
          schoolDB.schools.forEach(sch => {
            if (Array.isArray(sch.turnstiles)) {
              sch.turnstiles.forEach(t => {
                const updatedCam = CAMERAS.find(c => c.id === t.id || c.ip === t.ip);
                if (updatedCam && updatedCam.type) {
                  t.type = updatedCam.type;
                }
              });
            }
          });
        }

        // 1. Mahalliy Server bazasiga (school_db.json) doimiy saqlash
        schoolDB.cameras = CAMERAS.map(c => ({ id: c.id, ip: c.ip, type: c.type, name: c.name, location: c.location, schoolId: c.schoolId, port: c.port }));
        saveSchoolDB(schoolDB);

        // 2. Supabase bulutiga zaxiralash
        syncCamerasToSupabase(CAMERAS);

        // 3. Tarmoqdagi barcha kompyuterlarga tarqatish
        broadcastSSE('cameras_updated', CAMERAS);
        broadcastSSE('schools_updated', schoolDB.schools);

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, message: 'Kamera yo\'nalishlari saqlandi', cameras: CAMERAS, schools: schoolDB.schools }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // 3.5. Barcha 6 ta kameraning RAM keshdagi eng so'nggi kadrlarini JSON ko'rinishida olish (Ko'prik profili uchun)
  if (pathname === '/api/camera/latest_frames') {
    const frames = {};
    for (const cam of CAMERAS) {
      const cached = cameraFrames.get(cam.ip);
      if (cached && isValidJpeg(cached.buffer)) {
        frames[cam.ip] = `data:image/jpeg;base64,${cached.buffer.toString('base64')}`;
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, timestamp: Date.now(), frames }));
    return;
  }

  // 4. Jonli kamera surati (RAM keshdan 0ms tezlikda Snapshot: /api/camera/snapshot/:ip)
  if (pathname.startsWith('/api/camera/snapshot/')) {
    const targetIp = pathname.replace('/api/camera/snapshot/', '').trim();
    lastSnapshotViewers.set(targetIp, Date.now());
    const cached = cameraFrames.get(targetIp);
    const camObj = CAMERAS.find(c => c && c.ip === targetIp);

    // Agar kesh 3.5 soniyadan eski bo'lsa, fonda darhol yangi kadr tortishni boshlaymiz (kutib qolmasdan!)
    if (camObj && (!cached || (Date.now() - (cached.timestamp || 0) > 3500))) {
      updateCameraFrame(camObj).catch(() => {});
    }

    // Oxirgi haqiqiy kadr bor ekan, yoshi qancha bo'lishidan qat'i nazar darhol qaytaramiz (hech qachon ULANMAGAN bo'lib qora ekranga tushmaydi!)
    if (cached && isValidJpeg(cached.buffer)) {
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': cached.buffer.length,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Connection': 'keep-alive'
      });
      res.end(cached.buffer);
      return;
    }

    // Kamera oflayn bo'lsa: brauzer konsolini 404 xatolar bilan to'ldirmaslik uchun 1x1 shaffof GIF qaytaramiz
    // (DirectorDashboard.jsx naturalWidth > 20 orqali oflayn holatni avtomatik aniqlaydi)
    const pixel1x1 = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    res.writeHead(200, {
      'Content-Type': 'image/gif',
      'Content-Length': pixel1x1.length,
      'Cache-Control': 'no-cache, no-store, must-revalidate'
    });
    res.end(pixel1x1);
    return;
  }

  // 4.1 Haqiqiy silliq jonli video oqimi (RAM kesh asosida MJPEG: /api/camera/stream/:ip)
  if (pathname.startsWith('/api/camera/stream/')) {
    const targetIp = pathname.replace('/api/camera/stream/', '').trim();

    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=--frame',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Connection': 'close',
      'Pragma': 'no-cache'
    });

    let isClosed = false;
    req.on('close', () => { isClosed = true; });

    let lastSent = 0;
    const streamLoop = async () => {
      while (!isClosed) {
        const cached = cameraFrames.get(targetIp);
        if (cached && cached.timestamp > lastSent) {
          lastSent = cached.timestamp;
          try {
            res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${cached.buffer.length}\r\n\r\n`);
            res.write(cached.buffer);
            res.write('\r\n');
          } catch (e) {
            break;
          }
        }
        await new Promise(r => setTimeout(r, 180));
      }
    };

    streamLoop();
    return;
  }

  // 4.2 Playback: Mavjud sanalar ro'yxati (/api/camera/playback/dates)
  if (pathname === '/api/camera/playback/dates') {
    const dates = getCameraPlaybackDates();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ success: true, dates }));
    return;
  }

  // 4.3 Playback: Vaqt chizig'i va voqealar (/api/camera/playback/timeline?ip=...&date=...)
  if (pathname === '/api/camera/playback/timeline') {
    const ip = parsedUrl.searchParams.get('ip') || CAMERAS[0]?.ip;
    const date = parsedUrl.searchParams.get('date') || new Date().toISOString().split('T')[0];
    const timelineData = getCameraPlaybackTimeline(ip, date);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(timelineData));
    return;
  }

  // 4.4 Playback: Aniq vaqtdagi arxiv kadr surati (/api/camera/playback/frame?ip=...&date=...&time=...)
  if (pathname === '/api/camera/playback/frame') {
    const ip = parsedUrl.searchParams.get('ip') || CAMERAS[0]?.ip;
    const date = parsedUrl.searchParams.get('date') || new Date().toISOString().split('T')[0];
    const time = parsedUrl.searchParams.get('time') || '08:00:00';

    const frameData = getCameraPlaybackFrame(ip, date, time);
    if (frameData && frameData.buffer) {
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': frameData.buffer.length,
        'Cache-Control': 'public, max-age=60',
        'X-Actual-Time': frameData.actualTime,
        'X-Target-Time': time,
        'X-Is-Archive': frameData.found ? '1' : '0'
      });
      res.end(frameData.buffer);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Kadr topilmadi' }));
    return;
  }

  // 4.5 Playback: Uzluksiz arxiv video oqimi (/api/camera/playback/stream?ip=...&date=...&start=...&speed=...)
  if (pathname === '/api/camera/playback/stream') {
    const ip = parsedUrl.searchParams.get('ip') || CAMERAS[0]?.ip;
    const date = parsedUrl.searchParams.get('date') || new Date().toISOString().split('T')[0];
    const start = parsedUrl.searchParams.get('start') || '08:00:00';
    const speed = Math.max(0.5, Math.min(8, parseFloat(parsedUrl.searchParams.get('speed') || '1')));

    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=--frame',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Connection': 'close',
      'Pragma': 'no-cache'
    });

    let isClosed = false;
    req.on('close', () => { isClosed = true; });

    const [sh, sm, ss] = start.split(':').map(Number);
    let currentSec = (sh || 0) * 3600 + (sm || 0) * 60 + (ss || 0);

    const streamLoop = async () => {
      while (!isClosed) {
        const curH = String(Math.floor(currentSec / 3600)).padStart(2, '0');
        const curM = String(Math.floor((currentSec % 3600) / 60)).padStart(2, '0');
        const curS = String(currentSec % 60).padStart(2, '0');
        const timeStr = `${curH}:${curM}:${curS}`;

        const frameData = getCameraPlaybackFrame(ip, date, timeStr);
        if (frameData && frameData.buffer) {
          try {
            res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frameData.buffer.length}\r\nX-Playback-Time: ${timeStr}\r\n\r\n`);
            res.write(frameData.buffer);
            res.write('\r\n');
          } catch (e) {
            break;
          }
        }

        currentSec += 1;
        if (currentSec > 86399) currentSec = 0;
        const delay = Math.max(50, Math.round(1000 / speed));
        await new Promise(r => setTimeout(r, delay));
      }
    };

    streamLoop();
    return;
  }

  // 5. O'quvchining haqiqiy yuz surati (/api/device/photo/:employeeNo, /photos/:name, /api/photo/:name)
  if (pathname.startsWith('/api/device/photo/') || pathname.startsWith('/api/photo/') || pathname.startsWith('/photos/')) {
    const rawEmp = pathname
      .replace('/api/device/photo/', '')
      .replace('/api/photo/', '')
      .replace('/photos/', '')
      .replace(/\.jpg$/i, '')
      .trim();
    const cleanNo = rawEmp.replace(/^(?:tech|[st])-/, '').replace(/^0+/, '');
    const paddedNo = cleanNo ? cleanNo.padStart(8, '0') : rawEmp;

    // Turli formatdagi fayl nomlarini tekshirish
    const candidates = [
      rawEmp,
      rawEmp.replace(/^(?:tech|[st])-/, ''),
      paddedNo,
      cleanNo,
      cleanNo ? cleanNo.padStart(6, '0') : null
    ].filter(Boolean);

    const photoDirs = [
      PHOTO_CACHE_DIR,
      path.join(__dirname, '..', 'dist', 'photos'),
      path.join(__dirname, '..', 'public', 'photos')
    ];

    let foundFile = null;
    for (const dir of photoDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const c of candidates) {
        const p = path.join(dir, `${c}.jpg`);
        if (fs.existsSync(p)) {
          foundFile = p;
          break;
        }
      }
      if (foundFile) break;
    }

    // 1-bosqich: Disk keshidan berish (Tezkor va xatosiz)
    if (foundFile) {
      try {
        const fileData = fs.readFileSync(foundFile);
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': fileData.length,
          'Cache-Control': 'public, max-age=86400',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(fileData);
        return;
      } catch (err) {}
    }

    // 2-bosqich: Hikvision terminalidan yuklab olish
    const user = usersMap.get(rawEmp) || 
                 usersMap.get(paddedNo) || 
                 usersMap.get(cleanNo) || 
                 usersMap.get(rawEmp.replace(/^s-/, ''));
    if (user && user.faceURL) {
      try {
        const u = new URL(user.faceURL);
        const photoPath = u.pathname + u.search;
        const hostIp = (CAMERAS.find(c => c.online)?.ip) || '192.168.1.35';
        const photoRes = await digestRequest({
          host: hostIp,
          port: 80,
          path: photoPath,
          method: 'GET',
          username: CONFIG.DEVICE_USER,
          password: CONFIG.DEVICE_PASS,
          timeout: 4000,
          isBinary: true
        });

        if (photoRes.status === 200 && Buffer.isBuffer(photoRes.body) && photoRes.body.length > 500) {
          // Diskka keshlaymiz
          const saveTarget = path.join(PHOTO_CACHE_DIR, `${paddedNo || rawEmp}.jpg`);
          try { fs.writeFileSync(saveTarget, photoRes.body); } catch (e) {}

          res.writeHead(200, {
            'Content-Type': 'image/jpeg',
            'Content-Length': photoRes.body.length,
            'Cache-Control': 'public, max-age=86400',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(photoRes.body);
          return;
        }
      } catch (err) {}
    }

    // Topilmasa 404
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Rasm topilmadi' }));
    return;
  }

  // 6. So'nggi skanerlashlar
  if (pathname === '/api/device/events') {
    sendJsonResponse(req, res, {
      success: true,
      data: recentScans
    });
    return;
  }

  // 7. SSE Jonli oqim
  if (pathname === '/api/device/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ status: 'connected', device: deviceStatus, cameras: CAMERAS, globalStreamUrl: currentTunnelUrl })}\n\n`);
    if (currentTunnelUrl) {
      res.write(`event: global_stream_url\ndata: ${JSON.stringify({ url: currentTunnelUrl })}\n\n`);
    }

    sseClients.push(res);
    req.on('close', () => {
      sseClients = sseClients.filter(c => c !== res);
    });
    return;
  }

  // 8. Barcha 737 ta foydalanuvchilar
  if (pathname === '/api/device/all-users') {
    sendJsonResponse(req, res, {
      success: true,
      total: cachedUsers.length,
      users: cachedUsers
    });
    return;
  }

  // 9. Paginatsiya bilan foydalanuvchilar
  if (pathname === '/api/device/users') {
    const page = parseInt(parsedUrl.searchParams.get('page') || '0', 10);
    const limit = parseInt(parsedUrl.searchParams.get('limit') || '50', 10);
    const search = (parsedUrl.searchParams.get('search') || '').toLowerCase().trim();

    let list = cachedUsers;
    if (search) {
      list = list.filter(u => 
        (u.name && u.name.toLowerCase().includes(search)) ||
        (u.employeeNo && u.employeeNo.includes(search))
      );
    }

    const start = page * limit;
    const paginated = list.slice(start, start + limit);

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      success: true,
      total: list.length,
      users: paginated
    }));
    return;
  }

  // ==================== LOKAL XAVFSIZLIK: BIG ADMIN LOKAL ORQALI KIRA OLMAYDI ====================
  // Lokal API da BigAdmin ning login va paroli saqlanmaydi va lokal kirish bloklanadi!
  if ((pathname === '/api/auth/login' || pathname === '/api/login') && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const username = String(payload.login || payload.username || '').trim().toLowerCase();
        if (username === 'bigadmin') {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            success: false,
            error: "XAVFSIZLIK CHEKLOVI: BigAdmin hisobiga lokal maktab tarmog'idan kirish taqiqlangan! BigAdmin login/paroli lokal serverda saqlanmaydi. Faqat markaziy global portal orqali kiring."
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // 10. Maktab Ma'lumotlarini olish (Server DB) - Maktablar bo'yicha to'liq alohida!
  if (pathname === '/api/school/data' && req.method === 'GET') {
    ensureSchoolsInDB();
    const targetSchoolId = parsedUrl.searchParams.get('schoolId') || schoolDB.schools?.[0]?.id || 'sch-1';
    const school = (schoolDB.schools || []).find(s => s.id === targetSchoolId);

    if (school) {
      sendJsonResponse(req, res, {
        success: true,
        schoolId: school.id,
        schoolName: school.name,
        data: {
          students: school.students || [],
          classes: school.classes || [],
          teachers: school.teachers || [],
          leadership: Array.isArray(school.leadership) ? school.leadership : (school.id === 'sch-1' ? (schoolDB.leadership || []) : []),
          technicalStaff: Array.isArray(school.technicalStaff) ? school.technicalStaff : (school.id === 'sch-1' ? (schoolDB.technicalStaff || []) : []),
          schedules: school.schedules || [],
          attendanceList: school.attendanceList || [],
          teacherAttendance: school.teacherAttendance || [],
          hourlyAttendance: school.hourlyAttendance || {},
          cameras: school.turnstiles || []
        }
      });
      return;
    }

    sendJsonResponse(req, res, {
      success: true,
      data: schoolDB
    });
    return;
  }

  // 11. Maktab Ma'lumotlarini Serverga Saqlash (Aynan tanlangan maktabga alohida saqlanadi!)
  if (pathname === '/api/school/save' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        ensureSchoolsInDB();
        const targetSchoolId = payload.schoolId || parsedUrl.searchParams.get('schoolId') || schoolDB.schools?.[0]?.id || 'sch-1';
        const school = (schoolDB.schools || []).find(s => s.id === targetSchoolId);

        let oldDataForDiff = null;
        if (payload.key && payload.data !== undefined) {
          oldDataForDiff = Array.isArray(school?.[payload.key])
            ? [...school[payload.key]]
            : (Array.isArray(schoolDB[payload.key]) ? [...schoolDB[payload.key]] : []);

          if (school) {
            school[payload.key] = payload.data;
          }
          if (targetSchoolId === schoolDB.schools?.[0]?.id || !school) {
            schoolDB[payload.key] = payload.data;
          }
        } else {
          if (school) {
            Object.assign(school, payload);
          }
          if (targetSchoolId === schoolDB.schools?.[0]?.id || !school) {
            Object.assign(schoolDB, payload);
          }
        }

        saveSchoolDB(schoolDB);
        // 1. Barcha Lokal va Global brauzerlarga WebSocket orqali darhol uzatish
        broadcastSSE('school_data_sync', { schoolId: targetSchoolId, data: school || schoolDB });
        // 2. Supabase bulutiga ham sinxronlash (agar kvota ochiq bo'lsa)
        if (payload.key && payload.data !== undefined) {
          syncModuleToSupabase(payload.key, payload.data, targetSchoolId).catch(() => {});
          // 3. Barcha 6 ta Face-ID turniketlariga farqlarni darhol yozish!
          if (payload.key === 'students' && Array.isArray(payload.data)) {
            detectAndSyncStudentDifferences(oldDataForDiff || [], payload.data, targetSchoolId);
          } else if (payload.key === 'teachers' && Array.isArray(payload.data)) {
            detectAndSyncTeacherDifferences(oldDataForDiff || [], payload.data, targetSchoolId);
          } else if (payload.key === 'technicalStaff' && Array.isArray(payload.data)) {
            detectAndSyncTechnicalDifferences(oldDataForDiff || [], payload.data, targetSchoolId);
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ 
          success: true, 
          message: `${school ? school.name : 'Maktab'} ma'lumotlari alohida saqlandi`, 
          schoolId: targetSchoolId,
          lastUpdated: Date.now() 
        }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.0 Yangi o'quvchini qo'shish va Face-ID ga kiritish
  if (pathname === '/api/school/add-student' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        let { student } = JSON.parse(body);
        if (student) {
          if (!Array.isArray(schoolDB.students)) schoolDB.students = [];
          
          let rawNum = parseInt(String(student.employeeNo || student.studentId || student.id || '').replace(/^s-/, '').replace(/\D/g, ''), 10);
          if (isNaN(rawNum) || rawNum <= 0 || rawNum > 90000000) {
            let maxEmp = 0;
            schoolDB.students.forEach(s => {
              const n = parseInt(String(s.studentId || s.employeeNo || s.id || '').replace(/^s-/, '').replace(/\D/g, ''), 10);
              if (!isNaN(n) && n > maxEmp && n < 90000000) maxEmp = n;
            });
            rawNum = maxEmp + 1;
          }
          const empPadded = String(rawNum).padStart(8, '0');
          student = {
            ...student,
            id: `s-${empPadded}`,
            studentId: empPadded,
            employeeNo: empPadded
          };

          const existsIdx = schoolDB.students.findIndex(s => s.id === student.id || s.studentId === student.studentId);
          if (existsIdx >= 0) {
            schoolDB.students[existsIdx] = student;
          } else {
            schoolDB.students.unshift(student);
          }
          saveSchoolDB(schoolDB);
          syncModuleToSupabase('students', schoolDB.students);
          broadcastSSE('school_data_sync', schoolDB);
          await syncStudentToHardware('add', student);
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, message: "O'quvchi saqlandi va Face-ID ga kiritildi" }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.1 Bitta o'quvchini serverda va Face-ID terminallarida to'g'ridan-to'g'ri yangilash
  if (pathname === '/api/school/update-student' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const { studentId, updatedData, student } = JSON.parse(body);
        let updatedObj = student;
        if (schoolDB.students && Array.isArray(schoolDB.students)) {
          schoolDB.students = schoolDB.students.map(s => {
            if (s.id === studentId || s.studentId === studentId) {
              updatedObj = { ...s, ...(updatedData || {}), ...(student || {}) };
              return updatedObj;
            }
            return s;
          });
          saveSchoolDB(schoolDB);
          syncModuleToSupabase('students', schoolDB.students);
          broadcastSSE('student_updated', { studentId, updatedData });
          broadcastSSE('school_data_sync', schoolDB);
        }
        if (updatedObj) {
          await syncStudentToHardware('update', updatedObj);
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, message: "O'quvchi ma'lumotlari Face-ID apparatlarida yangilandi" }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.2 O'quvchini BAZADAN VA BARCHA HIKVISION FACE-ID TERMINALLARIDAN BUTUNLAY O'CHIRISH
  if (pathname === '/api/school/delete-student' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const { studentId, employeeNo } = JSON.parse(body);
        const empNoToDel = String(employeeNo || studentId || '').replace(/^s-/, '');

        // 1. schoolDB dan o'chirish
        if (schoolDB.students && Array.isArray(schoolDB.students)) {
          schoolDB.students = schoolDB.students.filter(s => 
            s.id !== studentId && s.studentId !== studentId && s.studentId !== empNoToDel && s.id !== `s-${empNoToDel}`
          );
          saveSchoolDB(schoolDB);
          syncModuleToSupabase('students', schoolDB.students);
          broadcastSSE('school_data_sync', schoolDB);
        }

        // 2. Barcha 6 ta Hikvision kameralarining o'zidan ISAPI orqali yuzni va foydalanuvchini o'chirish
        await syncStudentToHardware('delete', { studentId, employeeNo: empNoToDel });

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ 
          success: true, 
          message: `O'quvchi bazadan va barcha Face-ID terminallaridan o'chirildi (#${empNoToDel})` 
        }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.2 O'qituvchini saqlash (yoki yangilash) va fotosuratini Face-ID apparatlariga kiritish
  if (pathname === '/api/school/save-teacher' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        let { teacher } = JSON.parse(body);
        if (teacher) {
          if (!Array.isArray(schoolDB.teachers)) schoolDB.teachers = [];
          
          let rawNum = parseInt(String(teacher.faceId || teacher.employeeNo || teacher.id || '').replace(/^t-/, '').replace(/\D/g, ''), 10);
          if (isNaN(rawNum) || rawNum <= 0 || rawNum > 90000000) {
            let maxEmp = 0;
            (schoolDB.students || []).concat(schoolDB.teachers || []).forEach(p => {
              const n = parseInt(String(p.studentId || p.faceId || p.employeeNo || p.id || '').replace(/^[st]-/, '').replace(/\D/g, ''), 10);
              if (!isNaN(n) && n > maxEmp && n < 90000000) maxEmp = n;
            });
            rawNum = maxEmp + 1;
          }
          const empPadded = String(rawNum).padStart(8, '0');
          teacher = {
            ...teacher,
            id: teacher.id || `t-${empPadded}`,
            faceId: empPadded,
            employeeNo: empPadded,
            role: teacher.role || 'O\'qituvchi'
          };

          const existsIdx = schoolDB.teachers.findIndex(t => t.id === teacher.id || t.faceId === teacher.faceId);
          if (existsIdx >= 0) {
            schoolDB.teachers[existsIdx] = teacher;
          } else {
            schoolDB.teachers.unshift(teacher);
          }
          saveSchoolDB(schoolDB);
          syncModuleToSupabase('teachers', schoolDB.teachers);
          broadcastSSE('school_data_sync', schoolDB);
          await syncStudentToHardware(existsIdx >= 0 ? 'update' : 'add', {
            ...teacher,
            role: 'teacher'
          });
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, message: "O'qituvchi saqlandi va Face-ID apparatiga yuklandi" }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.3 O'qituvchini o'chirish va Face-ID dan olib tashlash
  if (pathname === '/api/school/delete-teacher' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const { teacherId, employeeNo } = JSON.parse(body);
        const empNoToDel = String(employeeNo || teacherId || '').replace(/^t-/, '');

        if (schoolDB.teachers && Array.isArray(schoolDB.teachers)) {
          schoolDB.teachers = schoolDB.teachers.filter(t => 
            t.id !== teacherId && t.faceId !== teacherId && t.faceId !== empNoToDel && t.id !== `t-${empNoToDel}`
          );
          saveSchoolDB(schoolDB);
          syncModuleToSupabase('teachers', schoolDB.teachers);
          broadcastSSE('school_data_sync', schoolDB);
        }

        await syncStudentToHardware('delete', { id: teacherId, employeeNo: empNoToDel });

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, message: "O'qituvchi bazadan va Face-ID dan o'chirildi" }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.3.1 Texnik xodimni qo'shish/yangilash va barcha Face-ID turniketlariga yuklash
  if (pathname === '/api/school/save-technical' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        let { staff } = JSON.parse(body);
        if (staff && (staff.name || staff.fullName)) {
          if (!Array.isArray(schoolDB.technicalStaff)) schoolDB.technicalStaff = [];
          const rawIdStr = String(staff.faceId || staff.employeeNo || staff.id || '').replace(/^tech-/, '').trim();
          let rawNum = parseInt(rawIdStr.replace(/\D/g, ''), 10);
          if (isNaN(rawNum) || rawNum <= 0 || rawNum >= 90000000) {
            let maxEmp = 0;
            (schoolDB.students || []).concat(schoolDB.teachers || []).concat(schoolDB.technicalStaff || []).forEach(p => {
              const n = parseInt(String(p.studentId || p.faceId || p.employeeNo || p.id || '').replace(/^(?:tech|[st])-/, '').replace(/\D/g, ''), 10);
              if (!isNaN(n) && n > maxEmp && n < 90000000) maxEmp = n;
            });
            rawNum = maxEmp + 1;
          }
          const empPadded = String(rawNum).padStart(8, '0');
          staff = {
            ...staff,
            id: staff.id || `tech-${empPadded}`,
            faceId: empPadded,
            employeeNo: empPadded,
            department: staff.department || 'Texnik xodimlar',
            position: staff.position || staff.role || 'Texnik xodim',
            role: staff.position || staff.role || 'Texnik xodim'
          };

          const existsIdx = schoolDB.technicalStaff.findIndex(t => t.id === staff.id || t.faceId === staff.faceId);
          if (existsIdx >= 0) {
            schoolDB.technicalStaff[existsIdx] = staff;
          } else {
            schoolDB.technicalStaff.unshift(staff);
          }
          saveSchoolDB(schoolDB);
          syncModuleToSupabase('technicalStaff', schoolDB.technicalStaff);
          broadcastSSE('school_data_sync', schoolDB);
          await syncStudentToHardware(existsIdx >= 0 ? 'update' : 'add', {
            ...staff,
            role: 'teacher'
          });
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, message: "Texnik xodim saqlandi va Face-ID apparatiga yuklandi" }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.3.2 Texnik xodimni o'chirish va Face-ID dan olib tashlash
  if (pathname === '/api/school/delete-technical' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const { staffId, employeeNo } = JSON.parse(body);
        const empNoToDel = String(employeeNo || staffId || '').replace(/^tech-/, '');

        if (Array.isArray(schoolDB.technicalStaff)) {
          schoolDB.technicalStaff = schoolDB.technicalStaff.filter(t =>
            t.id !== staffId && t.faceId !== staffId && t.faceId !== empNoToDel && t.id !== `tech-${empNoToDel}`
          );
          saveSchoolDB(schoolDB);
          syncModuleToSupabase('technicalStaff', schoolDB.technicalStaff);
          broadcastSSE('school_data_sync', schoolDB);
        }

        await syncStudentToHardware('delete', { id: staffId, employeeNo: empNoToDel });

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, message: "Texnik xodim bazadan va Face-ID dan o'chirildi" }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.4 Alohida apparat sinxronlash buyrug'ini qabul qilish
  if (pathname === '/api/school/hardware-sync-task' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const { action, type, payload, schoolId } = JSON.parse(body);
        if (action === 'full_resync') {
          await syncAllUsersToHardware(schoolId);
        } else if (payload) {
          await syncStudentToHardware(action, payload, schoolId);
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, message: 'Turniket apparatlariga buyruq yuborildi' }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.5 Barcha foydalanuvchilarni barcha 6 ta turniketga to'liq qayta sinxronlash
  if (pathname === '/api/school/sync-all-to-hardware' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const parsed = body ? JSON.parse(body) : {};
        const sId = parsed.schoolId || 'sch-1';
        const result = await syncAllUsersToHardware(sId);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          message: `Barcha ${result.count} ta shaxs 6 ta turniket apparatiga muvaffaqiyatli sinxronlandi`,
          ...result
        }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // 12.6 Turniketlararo avtomatik ma'lumot almashinuvini bajarish
  if (pathname === '/api/school/inter-turnstile-sync' && req.method === 'POST') {
    try {
      await autoReconcileAllTurnstiles();
      const totalCentralUsers = (schoolDB.students || []).length + (schoolDB.teachers || []).length + (schoolDB.technicalStaff || []).length;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        success: true,
        message: "Barcha turniketlar o'zaro veb-sayt orqali muvaffaqiyatli ma'lumot almashdi",
        totalUsers: totalCentralUsers,
        turnstiles: CAMERAS.map(c => ({ id: c.id, name: c.name, ip: c.ip, status: c.online ? 'synced' : 'offline' }))
      }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 13. Face-ID O'quvchilarini XAVFSIZ SINXRONLASH (Smart Merge - Sinflar yoki o'zgarishlar o'chmaydi!)
  if (pathname === '/api/school/sync-face-students' && req.method === 'POST') {
    let baseList = schoolDB.students || [];
    const existingMap = new Map();
    baseList.forEach(s => {
      const key = String(s.studentId || s.employeeNo || s.id || '').replace(/^s-/, '').replace(/^0+/, '');
      if (key) existingMap.set(key, s);
    });

    let mergedCount = 0;
    let addedCount = 0;

    cachedUsers.forEach(cu => {
      const empKey = String(cu.employeeNo || '').replace(/^0+/, '');
      // Agar bu shaxs o'qituvchilar yoki texnik xodimlar bazasida mavjud bo'lsa, o'quvchilarga qo'shilmaydi!
      const isTeacher = (schoolDB.teachers || []).some(t => {
        const tKey = String(t.faceId || t.id || '').replace(/^t-/, '').replace(/^0+/, '');
        return (tKey && tKey === empKey) || (t.name && cu.name && t.name.trim().toLowerCase() === cu.name.trim().toLowerCase());
      });
      const isTech = (schoolDB.technicalStaff || []).some(t => {
        const tKey = String(t.faceId || t.employeeNo || t.id || '').replace(/^tech-/, '').replace(/^0+/, '');
        return (tKey && tKey === empKey) || ((t.fullName || t.name) && cu.name && (t.fullName || t.name).trim().toLowerCase() === cu.name.trim().toLowerCase());
      });
      if (isTeacher || isTech) return;

      const existing = existingMap.get(empKey);
      if (existing) {
        // FOYDALANUVCHINING QILGAN O'ZGARISHLARI VA SINFLARI TO'LIQ SAQLANADI!
        existing.isFaceEnrolled = cu.numOfFace > 0;
        if (!existing.fullName && cu.name) existing.fullName = cu.name;
        mergedCount++;
      } else {
        // Yangi qo'shilgan o'quvchi
        const newStudent = {
          id: `s-${cu.employeeNo}`,
          studentId: cu.employeeNo,
          fullName: cu.name,
          name: cu.name,
          gender: cu.gender === 'female' ? 'Qiz' : 'O\'g\'il',
          classId: 'c-1a',
          phone: '',
          address: '',
          parentName: '',
          parentPhone: '',
          faceId: cu.employeeNo,
          isFaceEnrolled: cu.numOfFace > 0
        };
        baseList.push(newStudent);
        existingMap.set(empKey, newStudent);
        addedCount++;
      }
    });

    schoolDB.students = baseList;
    saveSchoolDB(schoolDB);

    // Barcha kompyuterlarga yangilangan bazani tarqatish
    broadcastSSE('school_data_sync', schoolDB);

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      success: true,
      message: 'Face-ID o\'quvchilari sinxronlandi. Barcha sinflar va o\'zgarishlar saqlab qolindi!',
      total: baseList.length,
      mergedCount,
      addedCount,
      data: baseList
    }));
    return;
  }

  // 14. Frontend ilovasini (dist) lokal Wi-Fi foydalanuvchilariga to'g'ridan-to'g'ri taqdim etish
  const distDir = path.join(__dirname, '..', 'dist');
  if (fs.existsSync(distDir) && req.method === 'GET') {
    let cleanPath = pathname;
    if (cleanPath === '/') cleanPath = '/index.html';
    let filePath = path.join(distDir, cleanPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html'); // SPA fallback
    }

    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath).toLowerCase();
      const mimeTypes = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
        '.woff': 'font/woff',
        '.woff2': 'font/woff2',
        '.ttf': 'font/ttf'
      };
      const contentType = mimeTypes[ext] || 'application/octet-stream';
      try {
        const fileContent = fs.readFileSync(filePath);
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': fileContent.length,
          'Cache-Control': ext === '.html' ? 'no-cache, no-store, must-revalidate' : 'public, max-age=86400'
        });
        res.end(fileContent);
        return;
      } catch (err) {}
    }
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Endpoint topilmadi' }));
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

// Native RFC 6455 WebSocket Server (/ws) — barcha sahifalarga real-vaqtda ma'lumot uzatish
server.on('upgrade', (req, socket) => {
  try {
    const upgradeHeader = (req.headers['upgrade'] || '').toLowerCase();
    const wsKey = req.headers['sec-websocket-key'];
    if (upgradeHeader !== 'websocket' || !wsKey) {
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');

    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '',
      ''
    ].join('\r\n');

    socket.write(headers);
    socket.setNoDelay(true);
    wsClients.add(socket);

    // Ulanishi bilan joriy holatni yuborish
    const onlineCount = CAMERAS.filter(c => c.online).length;
    sendWSMsg(socket, 'connected', {
      device: {
        online: onlineCount > 0,
        ip: CAMERAS[0]?.ip || '192.168.1.35',
        model: 'DS-K1T343MFWX',
        totalUsers: cachedUsers.length,
        lastSync: new Date().toISOString()
      },
      cameras: CAMERAS,
      globalStreamUrl: currentTunnelUrl,
      recentScans: (recentScans || []).slice(0, 80)
    });

    socket.on('data', (chunk) => {
      try {
        if (!chunk || chunk.length < 2) return;
        const opcode = chunk[0] & 0x0f;
        if (opcode === 0x8) {
          // Close frame
          wsClients.delete(socket);
          try { socket.end(encodeWSFrame(Buffer.alloc(0), 0x8)); } catch (e) {}
          return;
        }
        if (opcode === 0x9) {
          // Ping -> Pong
          try { socket.write(encodeWSFrame(Buffer.alloc(0), 0xA)); } catch (e) {}
          return;
        }
        if (opcode === 0x1) {
          const masked = (chunk[1] & 0x80) !== 0;
          let payloadLen = chunk[1] & 0x7f;
          let offset = 2;
          if (payloadLen === 126 && chunk.length >= 4) {
            payloadLen = chunk.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127 && chunk.length >= 10) {
            payloadLen = chunk.readUInt32BE(6);
            offset = 10;
          }
          if (masked && chunk.length >= offset + 4 + payloadLen) {
            const mask = chunk.slice(offset, offset + 4);
            const raw = chunk.slice(offset + 4, offset + 4 + payloadLen);
            const unmasked = Buffer.alloc(payloadLen);
            for (let i = 0; i < payloadLen; i++) {
              unmasked[i] = raw[i] ^ mask[i % 4];
            }
            const msg = JSON.parse(unmasked.toString('utf8'));
            if (msg?.type === 'ping') {
              sendWSMsg(socket, 'pong', { ts: Date.now() });
            } else if (msg?.type === 'request_sync') {
              sendWSMsg(socket, 'school_data_sync', schoolDB);
              sendWSMsg(socket, 'cameras_updated', CAMERAS);
            }
          }
        }
      } catch (e) {}
    });

    const cleanup = () => wsClients.delete(socket);
    socket.on('close', cleanup);
    socket.on('end', cleanup);
    socket.on('error', cleanup);
  } catch (err) {
    try { socket.destroy(); } catch (e) {}
  }
});

// WebSocket ulanishlarini tirik saqlash (25 soniyada bir ping)
setInterval(() => {
  if (wsClients.size === 0) return;
  const pingFrame = encodeWSFrame(Buffer.alloc(0), 0x9);
  wsClients.forEach(sock => {
    if (!sock || sock.destroyed || !sock.writable) {
      wsClients.delete(sock);
      return;
    }
    try { sock.write(pingFrame); } catch (e) { wsClients.delete(sock); }
  });
}, 25000);

// Barcha interfeyslarda (0.0.0.0) tinglaymiz
server.listen(CONFIG.BRIDGE_PORT, '0.0.0.0', () => {
  console.log(`=======================================================`);
  console.log(`🚀 HIKVISION 6-KAMERA TURNIKET & FACE-ID SERVERI ISHGA TUSHDI!`);
  console.log(`📡 Kameralar (6 ta):`);
  CAMERAS.forEach(c => console.log(`   - [${c.type.toUpperCase()}] ${c.name}: http://${c.ip}:80`));
  console.log(`👥 Jami keshdagi foydalanuvchilar: ${cachedUsers.length} nafar`);
  console.log(`📸 Suratlar keshi: ${PHOTO_CACHE_DIR}`);
  console.log(`🌐 API manzili: http://0.0.0.0:${CONFIG.BRIDGE_PORT}`);
  console.log(`=======================================================`);

  // Bepul global Cloudflare tunnelni avtomatik yoqish
  setTimeout(startCloudflareTunnel, 1500);

  // Har 5 daqiqada faqat hali e'lon qilinmagan yoki 3 soat o'tgan bo'lsa ntfy.sh ga yuborish (429 dan himoya)
  setInterval(() => {
    if (currentTunnelUrl) {
      publishTunnelToRelay(currentTunnelUrl);
    }
  }, 5 * 60 * 1000);
});
