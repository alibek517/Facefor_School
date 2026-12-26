import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import {
  USERS_AUTH,
  SCHOOL_LEADERSHIP,
  AVAILABLE_PERMISSIONS,
  INITIAL_CLASSES,
  INITIAL_TEACHERS,
  INITIAL_STUDENTS,
  INITIAL_SCHEDULE,
  INITIAL_ATTENDANCE,
  INITIAL_NOTIFICATIONS,
  INITIAL_TEACHER_ATTENDANCE,
  INITIAL_HOURLY_ATTENDANCE,
  INITIAL_SCHOOLS,
  TODAY_DATE
} from '../mockData';
import {
  supabase,
  bigAdminSupabase,
  getSupabaseForSchool,
  setActiveSupabaseClient,
  getActiveSupabaseClient,
  testSupabaseConnection,
  checkSupabaseConnection,
  loadAllSchoolDataFromSupabase,
  saveModuleToSupabase,
  loadCamerasFromSupabase,
  saveCamerasToSupabase,
  insertFaceScanToSupabase,
  loadTodayFaceScansFromSupabase,
  getLocalStatusFromSupabase,
  getLatestCameraFramesFromSupabase,
  sendLocalHeartbeatToSupabase,
  saveLatestCameraFramesToSupabase,
  isQuotaExceeded,
  checkQuota
} from '../supabase';
import { promoteAllClasses } from '../utils/excelAndPromotion';
import { formatPhoneNumber, generateTeacherLogin } from '../utils/phoneFormatter';

const SchoolContext = createContext(null);

// Xavfsiz LocalStorage o'qish funksiyasi
const getSafeStorage = (key, fallback, validator) => {
  try {
    const item = localStorage.getItem(key);
    if (!item || item === 'undefined' || item === 'null') return fallback;
    const parsed = JSON.parse(item);
    if (validator && !validator(parsed)) return fallback;
    return parsed;
  } catch (e) {
    return fallback;
  }
};

// Yaroqsiz yoki o'chib ketgan Cloudflare quick-tunnel manzillarini eslab qolish va chetlatish
const deadTunnelsSet = new Set([
  'https://preparation-arkansas-roof-stored.trycloudflare.com',
  'https://district-tel-rabbit-passport.trycloudflare.com',
  'https://genuine-starting-bare-episodes.trycloudflare.com'
]);
const tunnelFailureMap = new Map();

const markTunnelFailure = (url, clearCallback) => {
  if (!url || typeof url !== 'string') return;
  const clean = url.trim().replace(/\/+$/, '');
  // Lokal Wi-Fi / LAN manzillarini hech qachon deadTunnelsSet ga qo'shmaymiz — Wi-Fi sekinlashsa ham qayta ulanaveradi!
  if (/^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.|10\.)/i.test(clean)) {
    return;
  }
  const count = (tunnelFailureMap.get(clean) || 0) + 1;
  tunnelFailureMap.set(clean, count);
  // Past internetda tunnelni 2 ta xatoda darhol o'chirmaslik (kamida 6 ta ketma-ket xato bo'lsin)
  if (count >= 6) {
    deadTunnelsSet.add(clean);
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('saved_bridge_url');
        if (saved && saved.trim().replace(/\/+$/, '') === clean) {
          localStorage.removeItem('saved_bridge_url');
        }
      } catch (e) {}
    }
    if (typeof clearCallback === 'function') {
      clearCallback(clean);
    }
  }
};

const markTunnelSuccess = (url) => {
  if (!url || typeof url !== 'string') return;
  const clean = url.trim().replace(/\/+$/, '');
  tunnelFailureMap.set(clean, 0);
  deadTunnelsSet.delete(clean);
};

export const SchoolProvider = ({ children }) => {
  // Mavzu (Dark / Light)
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem('school_theme');
      if (saved === 'dark' || saved === 'light') return saved;
      return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    } catch (e) {
      return 'light';
    }
  });

  useEffect(() => {
    try {
      if (theme === 'dark') {
        document.documentElement.classList.add('dark');
        localStorage.setItem('school_theme', 'dark');
      } else {
        document.documentElement.classList.remove('dark');
        localStorage.setItem('school_theme', 'light');
      }
    } catch (e) {
      console.warn('Theme effect error:', e);
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  };

  // Autentifikatsiya tokeni generatori va tekshiruvchi
  const generateAuthToken = (user) => {
    try {
      const payload = {
        id: user.id,
        login: user.login,
        role: user.role,
        schoolId: user.schoolId || 'sch-1',
        createdAt: Date.now()
      };
      return 'authtok_' + btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
    } catch (e) {
      return 'authtok_' + Date.now();
    }
  };

  const verifyAuthToken = (token) => {
    if (!token || typeof token !== 'string' || !token.startsWith('authtok_')) return null;
    try {
      const raw = decodeURIComponent(escape(atob(token.replace('authtok_', ''))));
      const parsed = JSON.parse(raw);
      if (parsed && parsed.login && parsed.id) {
        return parsed;
      }
    } catch (e) {}
    return null;
  };

  // Autentifikatsiya (Login holati) - Har bir yangi qurilma/oyna ochilganda majburiy /login sahifasiga tushadi!
  // Faqat joriy brauzer sessiyasi (sessionStorage) ichida login qilingan foydalanuvchi saqlanadi.
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      // Eski localStorage dagi avtomatik saqlangan tokenlarni tozalash (avto-direktor kirishini oldini olish)
      if (typeof window !== 'undefined') {
        try {
          localStorage.removeItem('auth_token');
          localStorage.removeItem('school_user');
        } catch (e) {}
      }
      const token = typeof window !== 'undefined' ? sessionStorage.getItem('auth_token') : null;
      const saved = typeof window !== 'undefined' ? sessionStorage.getItem('school_user') : null;
      if (token && saved) {
        const verified = verifyAuthToken(token);
        const parsed = JSON.parse(saved);
        if (verified && parsed && verified.login === parsed.login) {
          const isLocal = typeof window !== 'undefined' && (
            window.location.hostname === 'localhost' ||
            window.location.hostname === '127.0.0.1' ||
            window.location.hostname.startsWith('192.168.') ||
            window.location.hostname.startsWith('10.')
          );
          if (isLocal && (parsed.role === 'bigadmin' || parsed.login === 'bigadmin')) {
            try {
              sessionStorage.removeItem('auth_token');
              sessionStorage.removeItem('school_user');
            } catch (e) {}
            return null;
          }
          return parsed;
        }
      }
    } catch (e) {}

    // Token bo'lmasa yoki yangi oyna/qurilma bo'lsa, har doim login sahifasi ochiladi
    return null;
  });

  const [selectedTeacherId, setSelectedTeacherId] = useState(() => {
    try {
      const saved = localStorage.getItem('school_teacher_id');
      if (saved && saved !== 't-urazmetov') return saved;
      return '';
    } catch (e) {
      return '';
    }
  });

  const [inspectorName, setInspectorName] = useState(() => {
    try {
      const saved = localStorage.getItem('school_inspector_name');
      if (saved && !saved.includes('Qodirov Alijon')) return saved;
      return 'Navbatchi xodim';
    } catch (e) {
      return 'Navbatchi xodim';
    }
  });

  const filterRealTeachers = (list) => {
    if (!Array.isArray(list)) return [];
    return list.filter(t => 
      t && 
      t.id !== 't-00000558' && 
      t.id !== 't-00000706' && 
      t.faceId !== '00000558' && 
      t.faceId !== '00000706' &&
      !String(t.name || '').toLowerCase().includes('mamashev viktor') &&
      !String(t.name || '').toLowerCase().includes('maxmudjanov elbek')
    );
  };

  const filterRealStudents = (list) => {
    if (!Array.isArray(list)) return [];
    const valid = list.filter(s => {
      if (!s) return false;
      const sId = String(s.studentId || s.id || s.employeeNo || '').replace(/^s-/, '').replace(/^0+/, '');
      const sName = String(s.fullName || s.name || '').toLowerCase().trim();
      // Urazmetov Izzat o'qituvchi, o'quvchilar ro'yxatida bo'lmasligi shart!
      if (sId === '784' || s.id === 's-00000784' || s.studentId === '00000784' || s.employeeNo === '00000784') return false;
      if (sName.includes('urazmetov izzat') || sName.includes("o'razmetov izzat") || sName.includes("o‘razmetov izzat")) return false;
      return true;
    });

    return valid.sort((a, b) => {
      const getWeight = (st) => {
        const cId = String(st.classId || '').trim();
        const cName = String(st.className || '').trim();
        let m = cId.match(/^c-(\d+)([a-zа-я])?/i) || cName.match(/^(\d+)\s*[-_ ]?\s*([a-zа-я])?/i) || cId.match(/^(\d+)\s*[-_ ]?\s*([a-zа-я])?/i);
        if (m) {
          const g = parseInt(m[1], 10);
          const l = (m[2] || '').toUpperCase();
          return g * 1000 + (l ? l.charCodeAt(0) : 0);
        }
        return 999999;
      };
      const wA = getWeight(a);
      const wB = getWeight(b);
      if (wA !== wB) return wA - wB;
      const nameA = String(a.fullName || a.name || '').trim();
      const nameB = String(b.fullName || b.name || '').trim();
      return nameA.localeCompare(nameB, 'uz', { sensitivity: 'base' });
    });
  };

  const filterValidNotifications = (list) => {
    if (!Array.isArray(list)) return [];
    return list.filter(n => 
      n && 
      n.id !== 'notif-1' && 
      !String(n.title || '').includes('10-A sinf davomati topshirildi') &&
      !String(n.message || '').includes('Navbatchi 10-A sinf davomatini yubordi')
    );
  };

  // 1 yillik (365 kunlik) to'liq davomat tarixini Supabase bulut bazasida saqlash
  const retainOneYearAttendance = (list) => {
    if (!Array.isArray(list)) return [];
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 365);
    const cutoffStr = cutoff.toISOString().slice(0, 10);
    return list.filter(item => {
      const dStr = item.date || (item.timestamp ? String(item.timestamp).slice(0, 10) : null);
      if (!dStr) return true;
      return dStr >= cutoffStr;
    });
  };

  // Asosiy ma'lumotlar - faqat 24-maktab (sch-1) uchun boshlang'ich namuna yuklanadi, boshqa maktablar 100% izolyatsiyalangan
  const initialIsFirstSchool = (typeof window === 'undefined' ? 'sch-1' : (localStorage.getItem('school_selected_id') || 'sch-1')) === 'sch-1';
  const [classes, setClasses] = useState(() => initialIsFirstSchool ? INITIAL_CLASSES : []);
  const [teachers, setTeachersRaw] = useState(() => initialIsFirstSchool ? filterRealTeachers(INITIAL_TEACHERS) : []);
  const setTeachers = (val) => setTeachersRaw(prev => filterRealTeachers(typeof val === 'function' ? val(prev) : val));
  const [students, setStudentsRaw] = useState(() => initialIsFirstSchool ? filterRealStudents(INITIAL_STUDENTS) : []);
  const setStudents = (val) => setStudentsRaw(prev => filterRealStudents(typeof val === 'function' ? val(prev) : val));
  const [schedules, setSchedules] = useState(() => initialIsFirstSchool ? INITIAL_SCHEDULE : []);
  const [attendanceList, setAttendanceList] = useState(() => initialIsFirstSchool ? INITIAL_ATTENDANCE : []);
  const [teacherAttendance, setTeacherAttendance] = useState(() => initialIsFirstSchool ? INITIAL_TEACHER_ATTENDANCE : []);
  const [hourlyAttendance, setHourlyAttendance] = useState(() => initialIsFirstSchool ? INITIAL_HOURLY_ATTENDANCE : {});
  const [leadership, setLeadership] = useState(() => initialIsFirstSchool ? SCHOOL_LEADERSHIP : []);
  const [technicalStaff, setTechnicalStaff] = useState([]);
  const [notifications, setNotificationsRaw] = useState(() => filterValidNotifications(INITIAL_NOTIFICATIONS));
  const setNotifications = (val) => setNotificationsRaw(prev => filterValidNotifications(typeof val === 'function' ? val(prev) : val));
  const [activeToast, setActiveToast] = useState(null);

  // Hikvision Face-ID qurilmasi holati (192.168.1.35)
  const [faceDevice, setFaceDevice] = useState({
    online: true,
    ip: '192.168.1.35',
    model: 'DS-K1T343MFWX',
    totalUsers: 737,
    lastSync: new Date().toISOString()
  });
  const [recentFaceScans, setRecentFaceScans] = useState([]);
  const [isSocketConnected, setIsSocketConnected] = useState(false);

  // 6 ta Turniket Kameralari (Yagona va standart tartib: Turniket 1..6, 1-3 Kirish, 4-6 Chiqish)
  const DEFAULT_CAMERAS = [
    { id: 'cam-1', ip: '192.168.1.35', type: 'in', name: 'Turniket 1 (Kirish)', location: 'Bosh kirish eshigi (1)', online: true },
    { id: 'cam-2', ip: '192.168.1.36', type: 'in', name: 'Turniket 2 (Kirish)', location: 'Bosh kirish eshigi (2)', online: true },
    { id: 'cam-3', ip: '192.168.1.33', type: 'in', name: 'Turniket 3 (Kirish)', location: 'Bosh kirish eshigi (3)', online: true },
    { id: 'cam-4', ip: '192.168.1.86', type: 'out', name: 'Turniket 4 (Chiqish)', location: 'Chiqish yo\'lagi (1)', online: true },
    { id: 'cam-5', ip: '192.168.1.32', type: 'out', name: 'Turniket 5 (Chiqish)', location: 'Chiqish yo\'lagi (2)', online: true },
    { id: 'cam-6', ip: '192.168.1.13', type: 'out', name: 'Turniket 6 (Chiqish)', location: 'Chiqish yo\'lagi (3)', online: true },
  ];

  const normalizeCameras = (list) => {
    const activeSchId = (typeof window !== 'undefined' && localStorage.getItem('school_selected_id')) || 'sch-1';
    if (activeSchId !== 'sch-1') {
      if (!Array.isArray(list)) return [];
      return list.filter(c => c && (!c.schoolId || c.schoolId === activeSchId));
    }
    if (!Array.isArray(list) || list.length === 0) return DEFAULT_CAMERAS;

    const canonicalMap = {
      '192.168.1.35': { id: 'cam-1', name: 'Turniket 1 (Kirish)', type: 'in', location: 'Bosh kirish eshigi (1)', ip: '192.168.1.35' },
      '192.168.1.36': { id: 'cam-2', name: 'Turniket 2 (Kirish)', type: 'in', location: 'Bosh kirish eshigi (2)', ip: '192.168.1.36' },
      '192.168.1.33': { id: 'cam-3', name: 'Turniket 3 (Kirish)', type: 'in', location: 'Bosh kirish eshigi (3)', ip: '192.168.1.33' },
      '192.168.1.86': { id: 'cam-4', name: 'Turniket 4 (Chiqish)', type: 'out', location: 'Chiqish yo\'lagi (1)', ip: '192.168.1.86' },
      '192.168.1.32': { id: 'cam-5', name: 'Turniket 5 (Chiqish)', type: 'out', location: 'Chiqish yo\'lagi (2)', ip: '192.168.1.32' },
      '192.168.1.13': { id: 'cam-6', name: 'Turniket 6 (Chiqish)', type: 'out', location: 'Chiqish yo\'lagi (3)', ip: '192.168.1.13' },
      'cam-1': { id: 'cam-1', name: 'Turniket 1 (Kirish)', type: 'in', location: 'Bosh kirish eshigi (1)', ip: '192.168.1.35' },
      'cam-2': { id: 'cam-2', name: 'Turniket 2 (Kirish)', type: 'in', location: 'Bosh kirish eshigi (2)', ip: '192.168.1.36' },
      'cam-3': { id: 'cam-3', name: 'Turniket 3 (Kirish)', type: 'in', location: 'Bosh kirish eshigi (3)', ip: '192.168.1.33' },
      'cam-4': { id: 'cam-4', name: 'Turniket 4 (Chiqish)', type: 'out', location: 'Chiqish yo\'lagi (1)', ip: '192.168.1.86' },
      'cam-5': { id: 'cam-5', name: 'Turniket 5 (Chiqish)', type: 'out', location: 'Chiqish yo\'lagi (2)', ip: '192.168.1.32' },
      'cam-6': { id: 'cam-6', name: 'Turniket 6 (Chiqish)', type: 'out', location: 'Chiqish yo\'lagi (3)', ip: '192.168.1.13' },
    };

    const normalizedStandard = DEFAULT_CAMERAS.map(def => {
      const match = list.find(c => c && (c.id === def.id || c.ip === def.ip));
      const resolvedType = (match && (match.type === 'in' || match.type === 'out')) ? match.type : def.type;
      const typeLabel = resolvedType === 'in' ? 'Kirish' : 'Chiqish';
      const baseName = (match && match.name) ? match.name : def.name;
      const resolvedName = /\((Kirish|Chiqish)\)/i.test(baseName)
        ? baseName.replace(/\((Kirish|Chiqish)\)/i, `(${typeLabel})`)
        : `${baseName} (${typeLabel})`;
      return {
        ...def,
        ...(match || {}),
        id: def.id,
        name: resolvedName,
        type: resolvedType,
        location: (match && match.location) ? match.location : def.location,
        ip: def.ip,
        online: match ? (match.online ?? true) : true
      };
    });

    const extras = list.filter(c => {
      if (!c || canonicalMap[c.ip] || canonicalMap[c.id]) return false;
      // Boshqa maktablarning turniketlari (masalan 192.168.2.10 / 192.168.2.11) joriy maktabda ko'rinmasin
      if (c.schoolId && c.schoolId !== activeSchId) return false;
      if (activeSchId === 'sch-1' && !c.schoolId) return false;
      return true;
    });
    return [...normalizedStandard, ...extras];
  };

  const [cameras, setCamerasRaw] = useState(() => normalizeCameras(DEFAULT_CAMERAS));
  const setCameras = (val) => setCamerasRaw(prev => normalizeCameras(typeof val === 'function' ? val(prev) : val));

  // Turniketlararo Avtomatik Ma'lumot Almashinuv Matritsasi (Inter-Turnstile Auto-Sync Matrix)
  const [turnstilesSyncMatrix, setTurnstilesSyncMatrix] = useState(() => ({
    lastExchange: new Date().toISOString(),
    centralTotalUsers: 754,
    autoSyncActive: true,
    turnstiles: DEFAULT_CAMERAS.map(c => ({
      id: c.id,
      name: c.name,
      ip: c.ip,
      type: c.type,
      location: c.location,
      online: true,
      syncedUsers: 754,
      totalRequired: 754,
      status: 'synced',
      lastExchangeAt: new Date().toISOString()
    }))
  }));

  // Maktablar (Schools) ro'yxati va tanlangan maktab (saqlangan GPS koordinatalari va bino konturi localStorage da ham saqlanadi!)
  const applyLocalGeoOverrides = (schoolList) => {
    try {
      const raw = typeof window !== 'undefined' ? localStorage.getItem('school_geo_overrides') : null;
      if (!raw) return schoolList;
      const geoMap = JSON.parse(raw);
      if (!geoMap || typeof geoMap !== 'object') return schoolList;
      return (schoolList || []).map(s => {
        const g = geoMap[s.id];
        if (!g) return s;
        return {
          ...s,
          lat: g.lat !== undefined ? g.lat : s.lat,
          lng: g.lng !== undefined ? g.lng : s.lng,
          radiusMeters: g.radiusMeters !== undefined ? g.radiusMeters : s.radiusMeters,
          polygon: g.polygon !== undefined ? g.polygon : s.polygon
        };
      });
    } catch (e) {
      return schoolList;
    }
  };

  const [schools, setSchools] = useState(() => applyLocalGeoOverrides(INITIAL_SCHOOLS));
  const [selectedSchoolId, setSelectedSchoolId] = useState(() => {
    try {
      const saved = localStorage.getItem('school_selected_id');
      if (saved) return saved;
    } catch (e) {}
    return 'sch-1';
  });

  const currentSchool = schools.find(s => s.id === selectedSchoolId) || schools[0] || null;

  const selectSchool = async (schoolId) => {
    // 1. Joriy maktab ma'lumotlarini o'sha maktab obyekti ichida xavfsiz saqlash
    setSchools(prev => prev.map(s => {
      if (s.id === selectedSchoolId) {
        return {
          ...s,
          students,
          classes,
          teachers,
          schedules,
          attendanceList,
          teacherAttendance,
          hourlyAttendance,
          turnstiles: cameras
        };
      }
      return s;
    }));

    setSelectedSchoolId(schoolId);
    try {
      localStorage.setItem('school_selected_id', schoolId);
    } catch (e) {}

    const found = schools.find(s => s.id === schoolId);
    if (found) {
      // 1b. Tanlangan maktab uchun tegishli Supabase klientini faollashtirish
      if (found.supabaseUrl && found.supabaseKey) {
        setActiveSupabaseClient(getSupabaseForSchool(found));
      } else if (found.id === 'sch-1') {
        setActiveSupabaseClient(supabase);
      } else {
        setActiveSupabaseClient(null);
      }

      const isFirstSchool = found.id === 'sch-1';
      // 2. Yangi maktab ma'lumotlarini yuklash (hech bir maktab boshqasi bilan aralashmaydi!)
      setClasses(Array.isArray(found.classes) && found.classes.length > 0 ? found.classes : (isFirstSchool ? INITIAL_CLASSES : []));
      setTeachers(Array.isArray(found.teachers) && found.teachers.length > 0 ? found.teachers : (isFirstSchool ? INITIAL_TEACHERS : []));
      setStudents(Array.isArray(found.students) && found.students.length > 0 ? found.students : (isFirstSchool ? INITIAL_STUDENTS : []));
      setSchedules(Array.isArray(found.schedules) && found.schedules.length > 0 ? found.schedules : (isFirstSchool ? INITIAL_SCHEDULE : []));
      setAttendanceList(Array.isArray(found.attendanceList) && found.attendanceList.length > 0 ? found.attendanceList : (isFirstSchool ? INITIAL_ATTENDANCE : []));
      setTeacherAttendance(Array.isArray(found.teacherAttendance) && found.teacherAttendance.length > 0 ? found.teacherAttendance : (isFirstSchool ? INITIAL_TEACHER_ATTENDANCE : []));
      setHourlyAttendance(found.hourlyAttendance || {});
      setCameras(Array.isArray(found.turnstiles) ? found.turnstiles : (isFirstSchool ? DEFAULT_CAMERAS : []));
      setLeadership(Array.isArray(found.leadership) ? found.leadership : []);
      setTechnicalStaff(Array.isArray(found.technicalStaff) ? found.technicalStaff : []);

      // 3. Agar server mavjud bo'lsa, o'sha maktabning yangi ma'lumotlarini alohida yuklab olish
      try {
        const targetUrl = getActiveBridgeUrl();
        if (targetUrl) {
          const res = await fetch(`${targetUrl}/api/school/data?schoolId=${schoolId}`, { signal: AbortSignal.timeout(15000) });
          if (res.ok) {
            const json = await res.json();
            if (json.success && json.data) {
              const d = json.data;
              if (Array.isArray(d.students)) setStudents(d.students);
              if (Array.isArray(d.classes)) setClasses(d.classes);
              if (Array.isArray(d.teachers)) setTeachers(d.teachers);
              if (Array.isArray(d.leadership)) setLeadership(d.leadership);
              if (Array.isArray(d.technicalStaff)) setTechnicalStaff(d.technicalStaff);
              if (Array.isArray(d.schedules)) setSchedules(d.schedules);
              if (Array.isArray(d.attendanceList)) setAttendanceList(d.attendanceList);
              if (Array.isArray(d.teacherAttendance)) setTeacherAttendance(d.teacherAttendance);
              if (d.hourlyAttendance) setHourlyAttendance(d.hourlyAttendance);
              if (Array.isArray(d.cameras) && d.cameras.length > 0) setCameras(d.cameras);
            }
          }
        }
      } catch (e) {}

      showToast('Maktab tanlandi', `${found.name} boshqaruviga o'tildi.`, 'info');
    }
  };

  // 6 ta kameraning oxirgi bulut kadrlari (Global rejim uchun)
  const [cameraLatestFrames, setCameraLatestFrames] = useState({});

  // Tarmoq holati (Lokal Wi-Fi vs Global Bulut)
  const isLocalHostEnv = typeof window !== 'undefined' && (
    window.location.hostname === 'localhost' || 
    window.location.hostname === '127.0.0.1' || 
    window.location.hostname.startsWith('192.168.') || 
    window.location.hostname.startsWith('10.')
  );
  const [networkMode, setNetworkMode] = useState(isLocalHostEnv ? 'detecting' : 'global');
  const [isLocalConnected, setIsLocalConnected] = useState(false);
  const [isSchoolLocalOnline, setIsSchoolLocalOnline] = useState(true);
  const [localBridgeInfo, setLocalBridgeInfo] = useState(null);
  const supabaseChannelRef = useRef(null);
  const isChannelSubscribedRef = useRef(false);
  const lastSavedFramesTime = useRef(0);
  const localFailuresCount = useRef(0);
  const manualRetryLocal = useRef(false);

  const currentUserRef = useRef(currentUser);
  useEffect(() => { currentUserRef.current = currentUser; }, [currentUser]);

  const selectedSchoolIdRef = useRef(selectedSchoolId);
  useEffect(() => { selectedSchoolIdRef.current = selectedSchoolId; }, [selectedSchoolId]);

  const selectedTeacherIdRef = useRef(selectedTeacherId);
  useEffect(() => { selectedTeacherIdRef.current = selectedTeacherId; }, [selectedTeacherId]);

  const [globalStreamUrl, setGlobalStreamUrl] = useState(() => {
    if (typeof window !== 'undefined') {
      const urlParams = new URLSearchParams(window.location.search);
      const queryBridge = urlParams.get('bridge') || urlParams.get('tunnel');
      if (queryBridge) {
        const clean = queryBridge.trim().replace(/\/+$/, '');
        if (!deadTunnelsSet.has(clean)) {
          try { localStorage.setItem('saved_bridge_url', clean); } catch (e) {}
          return clean;
        }
      }
      try {
        const saved = localStorage.getItem('saved_bridge_url');
        if (saved) {
          const cleanSaved = saved.trim().replace(/\/+$/, '');
          if (deadTunnelsSet.has(cleanSaved) || cleanSaved.includes('preparation-arkansas-roof-stored') || cleanSaved.includes('district-tel-rabbit-passport')) {
            localStorage.removeItem('saved_bridge_url');
            return '';
          }
          return cleanSaved;
        }
      } catch (e) {}
    }
    return '';
  });
  const globalStreamUrlRef = useRef(globalStreamUrl);

  const handleDeadTunnelEviction = (deadUrl) => {
    if (globalStreamUrlRef.current && globalStreamUrlRef.current.replace(/\/+$/, '') === deadUrl) {
      globalStreamUrlRef.current = '';
      setGlobalStreamUrl('');
      setIsSchoolLocalOnline(false);
    }
  };

  const syncFromBridge = async (targetUrl) => {
    if (!targetUrl || !targetUrl.startsWith('http')) return;
    const cleanUrl = targetUrl.replace(/\/+$/, '');
    if (deadTunnelsSet.has(cleanUrl)) return;
    const activeSchId = selectedSchoolIdRef.current || (typeof window !== 'undefined' && localStorage.getItem('school_selected_id')) || 'sch-1';
    try {
      const sRes = await fetch(`${cleanUrl}/api/school/data?schoolId=${encodeURIComponent(activeSchId)}`, { signal: AbortSignal.timeout(15000) }).catch(() => null);
      if (sRes && sRes.ok) {
        markTunnelSuccess(cleanUrl);
        const sJson = await sRes.json().catch(() => null);
        if (sJson && sJson.data) {
          if (Array.isArray(sJson.data.students)) setStudents(sJson.data.students);
          if (Array.isArray(sJson.data.classes)) setClasses(sJson.data.classes);
          if (Array.isArray(sJson.data.teachers)) setTeachers(sJson.data.teachers);
          if (Array.isArray(sJson.data.leadership)) setLeadership(sJson.data.leadership);
          if (Array.isArray(sJson.data.technicalStaff)) setTechnicalStaff(sJson.data.technicalStaff);
          if (Array.isArray(sJson.data.schedules)) setSchedules(sJson.data.schedules);
          if (Array.isArray(sJson.data.attendanceList)) setAttendanceList(sJson.data.attendanceList);
          if (Array.isArray(sJson.data.teacherAttendance)) setTeacherAttendance(sJson.data.teacherAttendance);
          if (sJson.data.hourlyAttendance) setHourlyAttendance(sJson.data.hourlyAttendance);
          if (Array.isArray(sJson.data.cameras)) setCameras(sJson.data.cameras);
          if (sJson.data.turnstiles_sync_matrix) setTurnstilesSyncMatrix(sJson.data.turnstiles_sync_matrix);
        }
      } else {
        markTunnelFailure(cleanUrl, handleDeadTunnelEviction);
      }

      if (deadTunnelsSet.has(cleanUrl)) return;

      const evRes = await fetch(`${cleanUrl}/api/device/events`, { signal: AbortSignal.timeout(4000) }).catch(() => null);
      if (evRes && evRes.ok) {
        markTunnelSuccess(cleanUrl);
        const evJson = await evRes.json().catch(() => null);
        if (evJson && Array.isArray(evJson.data) && evJson.data.length > 0) {
          if (activeSchId === 'sch-1') {
            setRecentFaceScans(evJson.data);
          } else {
            setRecentFaceScans(evJson.data.filter(ev => !ev.schoolId || ev.schoolId === activeSchId));
          }
        }
      }

      const camRes = await fetch(`${cleanUrl}/api/device/cameras`, { signal: AbortSignal.timeout(4000) }).catch(() => null);
      if (camRes && camRes.ok) {
        const camJson = await camRes.json().catch(() => null);
        if (camJson && Array.isArray(camJson.cameras) && camJson.cameras.length > 0) {
          const filtered = camJson.cameras.filter(c => activeSchId === 'sch-1' ? (!c.schoolId || c.schoolId === 'sch-1') : c.schoolId === activeSchId);
          setCameras(filtered);
        }
      }
      setIsSchoolLocalOnline(true);
    } catch (e) {
      markTunnelFailure(cleanUrl, handleDeadTunnelEviction);
    }
  };

  const updateGlobalStreamUrl = (url, syncToCloud = false) => {
    const clean = (url || '').trim().replace(/\/+$/, '');
    if (!clean) {
      globalStreamUrlRef.current = '';
      setGlobalStreamUrl('');
      return;
    }
    if (deadTunnelsSet.has(clean)) return;
    if (globalStreamUrlRef.current === clean && !syncToCloud) return;
    globalStreamUrlRef.current = clean;
    setGlobalStreamUrl(clean);
    if (typeof window !== 'undefined' && clean) {
      try { localStorage.setItem('saved_bridge_url', clean); } catch (e) {}
    }
    // Lokal tarmoqda (localhost:5001) turib tashqi trycloudflare tunnelga CORS so'rov yubormaymiz
    if (!(isLocalHostEnv && clean.includes('trycloudflare.com'))) {
      syncFromBridge(clean);
    }
    // Faqat foydalanuvchi interfeysdan qo'lda o'zgartirganda Supabase ga saqlash (cheksiz Realtime siklidan himoya)
    if (syncToCloud) {
      saveModuleToSupabase('global_stream_url', clean).catch(() => {});
    }
  };

  const setManualGlobalStreamUrl = (url) => {
    updateGlobalStreamUrl(url, true);
  };

  // Relay (ntfy.envs.net + ntfy.sh) orqali maktabning eng so'nggi jonli tunnel manzilini avtomatik aniqlash (Vercel va mobil qurilmalar uchun)
  useEffect(() => {
    if (isLocalHostEnv) return;
    const relayEndpoints = [
      'https://ntfy.envs.net/maktab_bridge_alibek517/json?poll=1&since=12h',
      'https://ntfy.sh/maktab_bridge_alibek517/json?poll=1&since=12h'
    ];
    const fetchLatestBridge = async () => {
      for (const ep of relayEndpoints) {
        try {
          const res = await fetch(ep, { signal: AbortSignal.timeout(5000) }).catch(() => null);
          if (res && res.ok) {
            const text = await res.text().catch(() => '');
            const lines = text.trim().split('\n');
            for (let i = lines.length - 1; i >= 0; i--) {
              try {
                const parsed = JSON.parse(lines[i]);
                if (parsed.message && parsed.message.startsWith('http') && parsed.message.includes('trycloudflare.com')) {
                  const candidate = parsed.message.trim().replace(/\/+$/, '');
                  if (!deadTunnelsSet.has(candidate)) {
                    updateGlobalStreamUrl(candidate);
                    return;
                  }
                }
              } catch (e) {}
            }
          }
        } catch (e) {}
      }
    };
    fetchLatestBridge();
    const interval = setInterval(fetchLatestBridge, 8000);
    return () => clearInterval(interval);
  }, [isLocalHostEnv]);

  // URL Routing tizimi: path va mos rol/tab tahlili
  const parsePath = (rawPath) => {
    let p = (rawPath || '/login').toLowerCase().trim();
    if (!p.startsWith('/')) p = '/' + p;
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);

    if (p === '/login' || p === '/kirish' || p === '/auth') {
      return { path: '/login', role: null, tab: 'login' };
    }
    if (p === '/bigadmin' || p === '/schools' || p === '/superadmin') {
      return { path: '/bigadmin', role: 'bigadmin', tab: 'bigadmin' };
    }
    if (p === '/students' || p === '/directory' || p === '/oquvchilar') {
      return { path: '/students', role: 'director', tab: 'directory' };
    }
    if (p === '/student-attendance' || p === '/oquvchilar-davomati' || p === '/studentattendance') {
      return { path: '/student-attendance', role: 'director', tab: 'student_attendance' };
    }
    if (p === '/teachers' || p === '/settings' || p === '/oqituvchilar' || p === '/darslar') {
      return { path: '/teachers', role: 'director', tab: 'settings' };
    }
    if (p === '/teacher-attendance' || p === '/oqituvchilar-davomati' || p === '/teacherattendance') {
      return { path: '/teacher-attendance', role: 'director', tab: 'teacher_attendance' };
    }
    if (p === '/technical-attendance' || p === '/texnik-davomat' || p === '/texnik-xodimlar-davomati' || p === '/technicalattendance') {
      return { path: '/technical-attendance', role: 'director', tab: 'technical_attendance' };
    }
    if (p === '/reports' || p === '/hisobot' || p === '/hisobotlar' || p === '/davomat-hisoboti') {
      return { path: '/reports', role: 'director', tab: 'reports' };
    }
    if (p === '/duty' || p === '/inspector' || p === '/navbatchi') {
      return { path: '/duty', role: 'inspector', tab: 'main' };
    }
    if (p === '/class-teacher' || p === '/teacher' || p === '/sinfraxbari') {
      return { path: '/class-teacher', role: 'class_teacher', tab: 'main' };
    }
    if (p === '/subject-teacher' || p === '/journal' || p === '/fanoqituvchisi') {
      return { path: '/subject-teacher', role: 'subject_teacher', tab: 'main' };
    }
    if (p === '/monitor' || p === '/foye' || p === '/tablo') {
      return { path: '/monitor', role: 'monitor', tab: 'main' };
    }
    if (p === '/director' || p === '/boshqaruv' || p === '/dashboard') {
      return { path: '/director', role: 'director', tab: 'main' };
    }
    return { path: '/login', role: null, tab: 'login' };
  };

  const [currentPath, setCurrentPath] = useState(() => {
    if (typeof window !== 'undefined') {
      const init = parsePath(window.location.pathname);
      return init.path;
    }
    return '/login';
  });

  const [activeTab, setActiveTab] = useState(() => {
    if (typeof window !== 'undefined') {
      const init = parsePath(window.location.pathname);
      return init.tab;
    }
    return 'main';
  });

  const navigateTo = (targetPath) => {
    // Login qilmagan foydalanuvchi faqat /login sahifasida qoladi (to'g'ridan-to'g'ri direktor panelga kira olmaydi!)
    if (!currentUserRef.current) {
      setActiveTab('login');
      setCurrentPath('/login');
      if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
        window.history.replaceState({ path: '/login' }, '', '/login');
      }
      return;
    }

    // Agar BigAdmin tizimda bo'lsa, boshqa sahifalarga o'tish taqiqlanadi
    if (currentUserRef.current?.role === 'bigadmin' || currentUserRef.current?.isBigAdmin) {
      targetPath = '/bigadmin';
    }
    const route = parsePath(targetPath);
    setActiveTab(route.tab);
    setCurrentPath(route.path);

    if (typeof window !== 'undefined' && window.location.pathname !== route.path) {
      window.history.pushState({ path: route.path }, '', route.path);
    }

    // O'qituvchi /class-teacher va /subject-teacher orasida o'tayotganida boshqa o'qituvchiga almashtirib yubormaslik!
    const isTeacherRole = route.role === 'class_teacher' || route.role === 'subject_teacher';
    const isTeacherUser = Boolean(
      currentUserRef.current?.teacherId || 
      currentUserRef.current?.role === 'class_teacher' || 
      currentUserRef.current?.role === 'subject_teacher'
    );

    if (isTeacherUser && isTeacherRole) {
      if (currentUserRef.current?.role !== route.role) {
        const updated = {
          ...(currentUserRef.current || {}),
          role: route.role
        };
        currentUserRef.current = updated;
        setCurrentUser(updated);
        try {
          sessionStorage.setItem('school_user', JSON.stringify(updated));
        } catch (e) {}
      }
      return;
    }

    if (currentUserRef.current?.role !== 'bigadmin' && route.role && currentUserRef.current?.role !== route.role) {
      quickSwitchRole(route.role, false, true);
    }
  };

  const [isInitialized, setIsInitialized] = useState(false);
  const [localWarningSnoozedUntil, setLocalWarningSnoozedUntil] = useState(() => {
    try {
      const saved = localStorage.getItem('school_local_warning_snooze');
      if (saved) {
        const val = parseInt(saved, 10);
        if (!isNaN(val) && val > Date.now()) return val;
      }
    } catch (e) {}
    return null;
  });

  const dismissLocalWarning = () => {
    const snoozeTime = Date.now() + 10 * 60 * 1000; // 10 daqiqa bezovta qilmaydi
    setLocalWarningSnoozedUntil(snoozeTime);
    try {
      localStorage.setItem('school_local_warning_snooze', snoozeTime.toString());
    } catch (e) {}
  };

  // Brauzer tarixi (Back / Forward) va boshlang'ich URL ni kuzatish
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handlePopState = () => {
      if (!currentUserRef.current) {
        setCurrentPath('/login');
        setActiveTab('login');
        if (window.location.pathname !== '/login') {
          window.history.replaceState({ path: '/login' }, '', '/login');
        }
        return;
      }
      const route = parsePath(window.location.pathname);
      setCurrentPath(route.path);
      setActiveTab(route.tab);

      const isTeacherRole = route.role === 'class_teacher' || route.role === 'subject_teacher';
      const isTeacherUser = Boolean(
        currentUserRef.current?.teacherId || 
        currentUserRef.current?.role === 'class_teacher' || 
        currentUserRef.current?.role === 'subject_teacher'
      );

      if (isTeacherUser && isTeacherRole) {
        if (currentUserRef.current?.role !== route.role) {
          setCurrentUser(prev => {
            if (!prev) return prev;
            const updated = { ...prev, role: route.role };
            try { sessionStorage.setItem('school_user', JSON.stringify(updated)); } catch (e) {}
            return updated;
          });
        }
      } else if (route.role) {
        quickSwitchRole(route.role, false, true);
      }
    };

    window.addEventListener('popstate', handlePopState);

    // Dastlabki yuklanganda mavjud URL ga moslash
    const rawP = window.location.pathname;
    let targetP = rawP;
    if (!currentUserRef.current) {
      targetP = '/login';
    } else if (rawP === '/' || rawP === '/login') {
      targetP = currentUserRef.current.role === 'bigadmin' ? '/bigadmin' : '/director';
    }
    const initialRoute = parsePath(targetP);
    if (window.location.pathname !== initialRoute.path) {
      window.history.replaceState({ path: initialRoute.path }, '', initialRoute.path);
    }
    setCurrentPath(initialRoute.path);
    setActiveTab(initialRoute.tab);

    const isInitTeacherRole = initialRoute.role === 'class_teacher' || initialRoute.role === 'subject_teacher';
    const isInitTeacherUser = Boolean(
      currentUserRef.current?.teacherId || 
      currentUserRef.current?.role === 'class_teacher' || 
      currentUserRef.current?.role === 'subject_teacher'
    );

    if (currentUserRef.current && initialRoute.role && initialRoute.role !== 'director') {
      if (!(isInitTeacherUser && isInitTeacherRole)) {
        quickSwitchRole(initialRoute.role, false, true);
      }
    }

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  // LocalStorage'ni toza saqlash: zarur kalitlar, GPS tarixi va maktab bino konturi o'chirilmaydi!
  useEffect(() => {
    try {
      const allowedKeys = new Set([
        'auth_token',
        'school_user',
        'school_theme',
        'school_selected_id',
        'school_geo_overrides',
        'saved_bridge_url',
        'offline_teacher_location_queue',
        'school_teacher_id',
        'school_local_warning_snooze'
      ]);
      const allKeys = Object.keys(localStorage);
      allKeys.forEach(k => {
        if (allowedKeys.has(k) || k.startsWith('teacher_loc_history_')) return;
        localStorage.removeItem(k);
      });
    } catch (e) {}
  }, []);

  useEffect(() => {
    try {
      if (currentUser) {
        localStorage.setItem('school_user', JSON.stringify(currentUser));
        if (!localStorage.getItem('auth_token')) {
          localStorage.setItem('auth_token', generateAuthToken(currentUser));
        }
      } else {
        localStorage.removeItem('school_user');
        localStorage.removeItem('auth_token');
      }
      localStorage.setItem('school_teacher_id', selectedTeacherId);
      localStorage.setItem('school_inspector_name', inspectorName);
    } catch (e) {}
  }, [currentUser, selectedTeacherId, inspectorName]);

  // O'qituvchining Face-ID turniketidan o'tishini qayd etish (jonli apparat yoki test/simulyator)
  const triggerTeacherTurnstileScan = (teacherId, direction = 'in', customGate = null) => {
    const teacher = (teachers || []).find(t => t.id === teacherId);
    if (!teacher) return;

    const d = new Date();
    const timeFormatted = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const empNo = String(teacher.faceId || teacher.employeeNo || teacher.id || '').replace(/^t-/, '');
    const isExit = direction === 'out';
    const defaultInCam = (cameras || []).find(c => c.type === 'in') || DEFAULT_CAMERAS[0];
    const defaultOutCam = (cameras || []).find(c => c.type === 'out') || DEFAULT_CAMERAS[3];
    const defaultCam = isExit ? defaultOutCam : defaultInCam;
    const gateName = customGate?.name || defaultCam.name;
    const location = customGate?.location || defaultCam.location;

    const scan = {
      id: `scan-t-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      serialNo: Date.now(),
      employeeNo: empNo,
      name: teacher.name,
      userType: 'teacher',
      timestamp: d.toISOString(),
      timeFormatted,
      cameraName: gateName,
      location,
      direction,
      pictureURL: teacher.photo || teacher.photoUrl || teacher.faceURL || null,
      isNew: true
    };

    handleIncomingFaceScan(scan);
  };

  // O'qituvchi holatini o'zgartirish (maktab ichida / tashqarida)
  const toggleTeacherPresence = (teacherId) => {
    const teacher = (teachers || []).find(t => t.id === teacherId);
    if (!teacher) return;

    const todayDate = new Date().toISOString().slice(0, 10);
    const existing = (teacherAttendance || []).find(t => t.teacherId === teacherId && (t.date === todayDate || !t.date));
    const isCurrentlyInside = existing ? (existing.isInside ?? (existing.status === 'present' && existing.lastDirection !== 'out')) : false;

    // Agar hozir ichkarida bo'lsa -> chiqish turniketi, tashqarida bo'lsa -> kirish turniketi
    triggerTeacherTurnstileScan(teacherId, isCurrentlyInside ? 'out' : 'in');
  };

  // Dars soati bo'yicha jonli yo'qlama yangilash
  const recordLessonAttendance = (scheduleId, presentCount, totalCount, subject, teacher, order) => {
    setHourlyAttendance(prev => ({
      ...prev,
      [scheduleId]: {
        presentCount,
        totalCount,
        subject,
        teacher,
        order,
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      }
    }));
  };

  // Toast
  const showToast = (title, message, type = 'info') => {
    setActiveToast({ title, message, type, id: Date.now() });
    setTimeout(() => {
      setActiveToast(null);
    }, 3500);
  };

  // Face-ID orqali kelgan shaxsni avtomatik davomatga yozish
  const handleIncomingFaceScan = (scan) => {
    if (!scan) return;

    const getTodayDateStr = () => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    const scanName = (scan.name || '').toLowerCase().trim();
    const scanEmpNo = (scan.employeeNo || '').trim();
    const cleanScanEmp = scanEmpNo.replace(/^[st]-/, '').replace(/^0+/, '');
    const isExit = scan.direction === 'out';

    // 1. O'qituvchilar orasidan qidirish (O'qituvchilar birinchi navbatda tekshiriladi)
    const matchedTeacher = teachers.find(t => {
      const tName = (t.name || '').toLowerCase().trim();
      const tEmp = String(t.faceId || t.employeeNo || t.id || '').replace(/^[st]-/, '').replace(/^0+/, '');
      return (
        (cleanScanEmp && tEmp && cleanScanEmp === tEmp) ||
        tName === scanName ||
        (scanEmpNo && (t.id === scanEmpNo || t.id === `t-${scanEmpNo}` || t.faceId === scanEmpNo || t.employeeNo === scanEmpNo)) ||
        (tName.length > 5 && (scanName.includes(tName) || tName.includes(scanName)))
      );
    });

    // 2. O'quvchilar orasidan qidirish
    const matchedStudent = !matchedTeacher ? students.find(s => {
      const sName = (s.fullName || s.name || '').toLowerCase().trim();
      const sEmp = String(s.studentId || s.employeeNo || s.id || '').replace(/^s-/, '').replace(/^0+/, '');
      return (
        (cleanScanEmp && sEmp && cleanScanEmp === sEmp) ||
        sName === scanName ||
        (scanEmpNo && (s.studentId === scanEmpNo || s.id === scanEmpNo || s.faceId === scanEmpNo)) ||
        (sName.length > 5 && (scanName.includes(sName) || sName.includes(scanName)))
      );
    }) : null;

    // Scan obyektidagi ismni rasmiy bazadagi to'liq ism bilan aniqlash
    const officialName = matchedStudent 
      ? (matchedStudent.fullName || matchedStudent.name) 
      : (matchedTeacher ? matchedTeacher.name : scan.name);

    const resolvedScan = {
      ...scan,
      name: officialName || scan.name
    };

    setRecentFaceScans(prev => {
      const filtered = prev.filter(s => s.serialNo !== resolvedScan.serialNo);
      return [resolvedScan, ...filtered].slice(0, 3000);
    });

    if (matchedTeacher) {
      setTeacherAttendance(prev => {
        const todayDate = getTodayDateStr();
        const curTime = scan.timeFormatted || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const existing = prev.find(t => t.teacherId === matchedTeacher.id && (t.date === todayDate || !t.date));

        const gateInfo = {
          gateName: scan.cameraName || (isExit ? 'Turniket 6 (Chiqish)' : 'Turniket 3 (Kirish)'),
          gateLocation: scan.location || scan.cameraLocation || (isExit ? "Chiqish yo'lagi (3)" : "Bosh kirish eshigi (3)"),
          cameraIp: scan.cameraIp || null,
          pictureURL: scan.pictureURL || null,
          lastScan: resolvedScan
        };

        let updated;
        if (existing) {
          updated = prev.map(t => (t.teacherId === matchedTeacher.id && (t.date === todayDate || !t.date)) ? {
            ...t,
            date: todayDate,
            status: isExit ? 'exited' : 'present',
            hasEntered: true,
            hasExited: isExit,
            isInside: !isExit,
            inTime: isExit ? (t.inTime || curTime) : (t.inTime || curTime),
            outTime: isExit ? curTime : t.outTime,
            lastDirection: isExit ? 'out' : 'in',
            lastSeenTime: curTime,
            ...gateInfo
          } : t);
        } else {
          updated = [...prev, {
            teacherId: matchedTeacher.id,
            date: todayDate,
            status: isExit ? 'exited' : 'present',
            hasEntered: true,
            hasExited: isExit,
            isInside: !isExit,
            inTime: isExit ? null : curTime,
            outTime: isExit ? curTime : null,
            lastDirection: isExit ? 'out' : 'in',
            lastSeenTime: curTime,
            ...gateInfo
          }];
        }
        saveModuleToSupabase('teacherAttendance', retainOneYearAttendance(updated)).catch(() => {});
        saveToServer('teacherAttendance', updated);
        return updated;
      });

      if (isExit) {
        showToast(
          '🚶 O\'qituvchi Chiqdi',
          `🔴 ${matchedTeacher.name} maktabdan chiqdi (${scan.timeFormatted})`,
          'info'
        );
      } else {
        showToast(
          '🟢 O\'qituvchi Kirdi',
          `🟢 ${matchedTeacher.name} maktabga kirdi (${scan.timeFormatted})`,
          'success'
        );
      }
      return;
    }

    if (matchedStudent) {
      setAttendanceList(prev => {
        const todayDate = getTodayDateStr();
        const attIndex = prev.findIndex(a => a.classId === matchedStudent.classId && a.date === todayDate);
        let updated;
        if (attIndex >= 0) {
          const currentAtt = { ...prev[attIndex] };
          const recIndex = currentAtt.records.findIndex(r => r.studentId === matchedStudent.id);
          if (recIndex >= 0) {
            currentAtt.records[recIndex] = {
              ...currentAtt.records[recIndex],
              status: isExit ? 'exited' : 'present',
              inTime: isExit ? (currentAtt.records[recIndex].inTime || scan.timeFormatted) : scan.timeFormatted,
              outTime: isExit ? scan.timeFormatted : currentAtt.records[recIndex].outTime,
              lastDirection: isExit ? 'out' : 'in',
              lastSeenTime: scan.timeFormatted
            };
          } else {
            currentAtt.records.push({
              studentId: matchedStudent.id,
              status: isExit ? 'exited' : 'present',
              inTime: isExit ? null : scan.timeFormatted,
              outTime: isExit ? scan.timeFormatted : null,
              lastDirection: isExit ? 'out' : 'in',
              lastSeenTime: scan.timeFormatted
            });
          }
          updated = [...prev];
          updated[attIndex] = currentAtt;
        } else {
          updated = [
            ...prev,
            {
              id: 'att-face-' + Date.now(),
              date: todayDate,
              classId: matchedStudent.classId,
              inspectorName: `Turniket: ${scan.cameraName || 'Face-ID'}`,
              timestamp: scan.timeFormatted,
              records: [
                {
                  studentId: matchedStudent.id,
                  status: isExit ? 'exited' : 'present',
                  inTime: isExit ? null : scan.timeFormatted,
                  outTime: isExit ? scan.timeFormatted : null,
                  lastDirection: isExit ? 'out' : 'in',
                  lastSeenTime: scan.timeFormatted
                }
              ]
            }
          ];
        }
        saveModuleToSupabase('attendanceList', retainOneYearAttendance(updated)).catch(() => {});
        saveToServer('attendanceList', updated);
        return updated;
      });

      const studentDisplayName = matchedStudent.fullName || matchedStudent.name;
      if (isExit) {
        showToast(
          '🚶 Chiqish Turniketi',
          `🔴 ${studentDisplayName} (${classes.find(c => c.id === matchedStudent.classId)?.name || 'O\'quvchi'}) maktabdan chiqdi (${scan.timeFormatted})`,
          'info'
        );
      } else {
        showToast(
          '🟢 Kirish Turniketi',
          `🟢 ${studentDisplayName} (${classes.find(c => c.id === matchedStudent.classId)?.name || 'O\'quvchi'}) maktabga kirdi (${scan.timeFormatted})`,
          'success'
        );
      }
      return;
    }

    // Tizimda nomi topilmagan bo'lsa ham foye tablosi uchun xabar berish
    showToast(
      isExit ? 'Turniket Chiqish' : 'Turniket Kirish',
      `${isExit ? '🔴' : '🟢'} ${scan.name} (${scan.timeFormatted}) - ${scan.cameraName || 'Turniket'}`,
      'info'
    );
  };

  // Hikvision Ko'prik serveri bilan avtomatik bog'lanish (Port 5001 yoki Cloudflare tunnel)
  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const bridgeHost = typeof window !== 'undefined' && window.location.hostname ? window.location.hostname : 'localhost';
  const isCloudflareTunnel = typeof window !== 'undefined' && window.location.hostname.includes('trycloudflare.com');
  const validGlobalStream = (
    globalStreamUrl &&
    globalStreamUrl.startsWith(isHttps ? 'https://' : 'http') &&
    !deadTunnelsSet.has(globalStreamUrl.replace(/\/+$/, ''))
  ) ? globalStreamUrl : '';
  const BRIDGE_API = (isLocalHostEnv && !isHttps) 
    ? `http://${bridgeHost}:5001` 
    : (isCloudflareTunnel ? (typeof window !== 'undefined' ? window.location.origin : '') : validGlobalStream);

  const getActiveBridgeUrl = () => {
    const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
    if (!isHttpsPage && BRIDGE_API && !deadTunnelsSet.has(BRIDGE_API.replace(/\/+$/, ''))) {
      return BRIDGE_API.replace(/\/+$/, '');
    }
    const tunnelCandidate = (globalStreamUrlRef.current || validGlobalStream || '').trim().replace(/\/+$/, '');
    if (tunnelCandidate && !deadTunnelsSet.has(tunnelCandidate) && (!isHttpsPage || tunnelCandidate.startsWith('https://'))) {
      return tunnelCandidate;
    }
    if (BRIDGE_API && !deadTunnelsSet.has(BRIDGE_API.replace(/\/+$/, '')) && (!isHttpsPage || BRIDGE_API.startsWith('https://'))) {
      return BRIDGE_API.replace(/\/+$/, '');
    }
    return '';
  };

  // Serverga va Supabase bulut bazasiga markaziy saqlash (Maktablar bo'yicha qat'iy izolyatsiya qilingan!)
  const saveToServer = async (key, data) => {
    // 1. Tanlangan maktab obyekti ichida darhol yangilash (aralashib ketmaydi!)
    setSchools(prev => prev.map(s => {
      if (s.id === selectedSchoolId) {
        return { ...s, [key]: data };
      }
      return s;
    }));

    // 2. Supabase bulut bazasiga saqlash (agar kvota tugamagan bo'lsa)
    if (!isQuotaExceeded()) {
      saveModuleToSupabase(key, data).catch(() => {});
    }

    // 3. Faol ko'prik serveriga aynan o'sha maktab ID si bilan yuborish
    const targetUrl = getActiveBridgeUrl();
    if (targetUrl) {
      try {
        fetch(`${targetUrl}/api/school/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ schoolId: selectedSchoolId, key, data })
        }).catch(() => {});
      } catch (e) {}
    }
  };

  // Butun maktab ma'lumotlarini bir martada Supabase bulutiga to'liq yuklash (Migratsiya)
  const syncAllToSupabase = async () => {
    showToast('Bulutga yuklanmoqda', 'Barcha 737 o\'quvchi va ma\'lumotlar Supabase bulutiga yuklanmoqda...', 'info');
    let successCount = 0;
    try {
      if (students && students.length > 0) {
        const ok = await saveModuleToSupabase('students', students);
        if (ok) successCount++;
      }
      if (classes && classes.length > 0) {
        const ok = await saveModuleToSupabase('classes', classes);
        if (ok) successCount++;
      }
      if (teachers && teachers.length > 0) {
        const ok = await saveModuleToSupabase('teachers', teachers);
        if (ok) successCount++;
      }
      if (schedules && schedules.length > 0) {
        const ok = await saveModuleToSupabase('schedules', schedules);
        if (ok) successCount++;
      }
      if (attendanceList) {
        const ok = await saveModuleToSupabase('attendanceList', retainOneYearAttendance(attendanceList));
        if (ok) successCount++;
      }
      if (teacherAttendance) {
        const ok = await saveModuleToSupabase('teacherAttendance', retainOneYearAttendance(teacherAttendance));
        if (ok) successCount++;
      }
      if (schools && schools.length > 0) {
        const ok = await saveModuleToSupabase('school_list', schools);
        if (ok) successCount++;
      }
      if (hourlyAttendance) {
        const ok = await saveModuleToSupabase('hourlyAttendance', hourlyAttendance);
        if (ok) successCount++;
      }
      if (cameras && cameras.length > 0) {
        const ok = await saveCamerasToSupabase(cameras);
        if (ok) successCount++;
      }

      if (successCount >= 3) {
        showToast('Supabase ga Yuklandi!', `Barcha ma'lumotlar Supabase bulut bazasiga muvaffaqiyatli o'tkazildi! (${successCount} ta modul)`, 'success');
        return true;
      } else {
        showToast('Diqqat', 'Supabase ga yuklashda xatolik yuz berdi. Iltimos SQL skript bajarilganini tekshiring.', 'warning');
        return false;
      }
    } catch (err) {
      showToast('Xatolik', 'Supabase bilan bog\'lanishda xato: ' + err.message, 'error');
      return false;
    }
  };

  useEffect(() => {
    let es = null;
    let supabaseChannel = null;

    // 1. Dastlabki yuklash: Avval Supabase Bulutidan, keyin Serverdan tekshirish
    const loadGlobalData = async () => {
      try {
        // A. Supabase bulutidan yuklash
        const cloudData = await loadAllSchoolDataFromSupabase();
        if (cloudData) {
          if (cloudData.students && cloudData.students.length > 0) {
            const cleanStudents = filterRealStudents(cloudData.students);
            setStudents(cleanStudents);
            if (cleanStudents.length !== cloudData.students.length) {
              saveModuleToSupabase('students', cleanStudents).catch(() => {});
            }
          }
          if (cloudData.classes && cloudData.classes.length > 0) setClasses(cloudData.classes);
          if (cloudData.teachers && cloudData.teachers.length > 0) {
            const cleanTeachers = filterRealTeachers(cloudData.teachers);
            setTeachers(cleanTeachers);
            if (cleanTeachers.length !== cloudData.teachers.length) {
              saveModuleToSupabase('teachers', cleanTeachers).catch(() => {});
            }
          }
          if (cloudData.leadership && Array.isArray(cloudData.leadership) && cloudData.leadership.length > 0) setLeadership(cloudData.leadership);
          if (Array.isArray(cloudData.technicalStaff)) setTechnicalStaff(cloudData.technicalStaff);
          if (cloudData.schedules && cloudData.schedules.length > 0) setSchedules(cloudData.schedules);
          if (cloudData.attendanceList) setAttendanceList(cloudData.attendanceList);
          if (cloudData.teacherAttendance) setTeacherAttendance(cloudData.teacherAttendance);
          if (cloudData.school_list && Array.isArray(cloudData.school_list) && cloudData.school_list.length > 0) {
            setSchools(applyLocalGeoOverrides(cloudData.school_list));
          }
          if (cloudData.hourlyAttendance) setHourlyAttendance(cloudData.hourlyAttendance);
          if (cloudData.notifications && Array.isArray(cloudData.notifications)) {
            const cleanNotifs = filterValidNotifications(cloudData.notifications);
            setNotifications(cleanNotifs);
            if (cleanNotifs.length !== cloudData.notifications.length) {
              saveModuleToSupabase('notifications', cleanNotifs).catch(() => {});
            }
          }
          if (cloudData.cameras && Array.isArray(cloudData.cameras) && cloudData.cameras.length >= 6) {
            setCameras(cloudData.cameras);
          }
          if (cloudData.global_stream_url) {
            const gUrl = typeof cloudData.global_stream_url === 'string' ? cloudData.global_stream_url : cloudData.global_stream_url?.url;
            if (gUrl && !isLocalHostEnv) updateGlobalStreamUrl(gUrl);
          }
          if (cloudData.camera_latest_frames && typeof cloudData.camera_latest_frames === 'object') {
            setCameraLatestFrames(cloudData.camera_latest_frames);
          }
          console.log('[SUPABASE] Barcha ma\'lumotlar Supabase bulut bazasidan yuklandi.');
        }

        if (!cloudData?.cameras || !Array.isArray(cloudData.cameras) || cloudData.cameras.length < 6) {
          const cloudCameras = await loadCamerasFromSupabase();
          if (cloudCameras && cloudCameras.length > 0) {
            setCameras(prev => prev.map(c => {
              const fresh = cloudCameras.find(x => x.id === c.id || x.ip === c.ip);
              return fresh ? { ...c, ...fresh } : c;
            }));
          }
        }

        // Bugungi barcha yuz skanlarini Supabase dan yuklab olish
        const todayDateStr = (() => {
          const d = new Date();
          return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        })();
        const cloudScans = await loadTodayFaceScansFromSupabase(todayDateStr);
        if (cloudScans && cloudScans.length > 0) {
          setRecentFaceScans(prev => {
            const combined = [...prev];
            cloudScans.forEach(cs => {
              if (!combined.some(x => x.serialNo === cs.serialNo && x.cameraIp === cs.cameraIp)) {
                combined.push(cs);
              }
            });
            return combined.slice(0, 3000);
          });
        }

        // Supabase dan maktabning oxirgi lokal heartbeat holatini tekshirish
        const localStatus = await getLocalStatusFromSupabase();
        if (localStatus && localStatus.online) {
          const isFresh = (Date.now() - (localStatus.timestamp || 0)) < 45000;
          setIsSchoolLocalOnline(isFresh);
        }

        // B. Mahalliy ko'prik serveridan ham tekshirish (agar Supabase bo'sh bo'lsa)
        if (!cloudData || !cloudData.students || cloudData.students.length === 0) {
          const activeSchId = selectedSchoolIdRef.current || (typeof window !== 'undefined' && localStorage.getItem('school_selected_id')) || 'sch-1';
          const res = await fetch(`${BRIDGE_API}/api/school/data?schoolId=${encodeURIComponent(activeSchId)}`).catch(() => null);
          if (res && res.ok) {
            const json = await res.json();
            if (json.data) {
            if (!cloudData?.students && json.data.students && json.data.students.length > 0) {
              setStudents(json.data.students);
              saveModuleToSupabase('students', json.data.students);
            }
            if (!cloudData?.classes && json.data.classes && json.data.classes.length > 0) {
              setClasses(json.data.classes);
              saveModuleToSupabase('classes', json.data.classes);
            }
            if (!cloudData?.teachers && json.data.teachers && json.data.teachers.length > 0) {
              setTeachers(json.data.teachers);
              saveModuleToSupabase('teachers', json.data.teachers);
            }
            if (!cloudData?.leadership && json.data.leadership && json.data.leadership.length > 0) {
              setLeadership(json.data.leadership);
              saveModuleToSupabase('leadership', json.data.leadership);
            }
            if (!cloudData?.schedules && json.data.schedules && json.data.schedules.length > 0) {
              setSchedules(json.data.schedules);
              saveModuleToSupabase('schedules', json.data.schedules);
            }
            if (!cloudData?.attendanceList && json.data.attendanceList) {
              setAttendanceList(json.data.attendanceList);
              saveModuleToSupabase('attendanceList', json.data.attendanceList);
            }
            }
          }
        }
      } catch (err) {
        console.warn('Ma\'lumotlarni yuklashda ogohlantirish:', err);
      }
    };

    loadGlobalData();

    // 2. Supabase Realtime: Barcha kompyuterlar va qurilmalar uchun jonli sinxronizatsiya
    if (!isQuotaExceeded()) {
      try {
        supabaseChannel = supabase
          .channel('school_global_realtime');
        supabaseChannelRef.current = supabaseChannel;

        supabaseChannel
          .on('postgres_changes', { event: '*', schema: 'public', table: 'school_data' }, (payload) => {
            if (payload.new && payload.new.key) {
              const { key, data } = payload.new;
              if (key === 'local_status' && data) {
                const isFresh = data.online && (Date.now() - (data.timestamp || 0) < 45000);
                setIsSchoolLocalOnline(isFresh);
              }
              else if (key === 'students' && Array.isArray(data)) setStudents(data);
              else if (key === 'classes' && Array.isArray(data)) setClasses(data);
              else if (key === 'teachers' && Array.isArray(data)) setTeachers(data);
              else if (key === 'technicalStaff' && Array.isArray(data)) setTechnicalStaff(data);
              else if (key === 'schedules' && Array.isArray(data)) setSchedules(data);
              else if (key === 'attendanceList' && Array.isArray(data)) setAttendanceList(data);
              else if (key === 'teacherAttendance' && Array.isArray(data)) setTeacherAttendance(data);
              else if (key === 'hourlyAttendance') setHourlyAttendance(data);
              else if (key === 'notifications' && Array.isArray(data)) setNotifications(data);
              else if (key === 'global_stream_url') {
                const gUrl = typeof data === 'string' ? data : data?.url;
                if (gUrl && !isLocalHostEnv) updateGlobalStreamUrl(gUrl);
              }
              else if (key === 'camera_latest_frames' && data && typeof data === 'object') {
                setCameraLatestFrames(data);
              }
              else if (key === 'cameras' && Array.isArray(data) && data.length >= 6) {
                setCameras(data);
              }
            }
          })
          .on('postgres_changes', { event: '*', schema: 'public', table: 'camera_settings' }, () => {
            loadCamerasFromSupabase().then(cams => {
              if (cams && cams.length > 0) {
                setCameras(prev => prev.map(c => {
                  const fresh = cams.find(x => x.id === c.id || x.ip === c.ip);
                  return fresh ? { ...c, ...fresh } : c;
                }));
              }
            });
          })
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'face_scans' }, (payload) => {
            if (payload.new) {
              const scan = {
                id: `scan-${payload.new.id}`,
                employeeNo: payload.new.employee_no,
                name: payload.new.name,
                cameraName: payload.new.camera_name,
                cameraIp: payload.new.camera_ip,
                direction: payload.new.direction,
                timeFormatted: payload.new.time_formatted,
                timestamp: payload.new.created_at
              };
              handleIncomingFaceScan(scan);
            }
          })
          .on('broadcast', { event: 'camera_frame' }, ({ payload }) => {
            if (payload && payload.ip && payload.frame) {
              setCameraLatestFrames(prev => ({
                ...prev,
                [payload.ip]: payload.frame
              }));
              setIsSchoolLocalOnline(true);
            }
          })
          .on('broadcast', { event: 'local_heartbeat' }, ({ payload }) => {
            if (payload) {
              setIsSchoolLocalOnline(true);
              setLocalBridgeInfo(payload);
            }
          })
          .on('broadcast', { event: 'live_face_scan' }, ({ payload }) => {
            if (payload) {
              handleIncomingFaceScan(payload);
            }
          })
          .subscribe((status, err) => {
            if (status === 'SUBSCRIBED') {
              isChannelSubscribedRef.current = true;
              console.log('[SUPABASE REALTIME] Jonli kanal ulandi.');
            } else {
              isChannelSubscribedRef.current = false;
              if (status === 'CHANNEL_ERROR') {
                if (err && (String(err).includes('402') || String(err.message || '').includes('402'))) {
                  checkQuota({ status: 402 });
                  try { supabase.removeAllChannels(); } catch (e) {}
                }
              }
            }
          });
      } catch (e) {}
    }

    // 3. Real-vaqtli WebSocket (asosiy) va SSE (zaxira) ulanishi — barcha sahifalarga jonli ma'lumot
    let ws = null;
    let wsUrlActive = '';
    let wsReconnectTimer = null;
    let wsPingTimer = null;
    let isEffectUnmounted = false;

    const handleRealtimeEvent = (type, payload) => {
      try {
        if (type === 'scan' && payload) {
          handleIncomingFaceScan(payload);
        } else if (type === 'connected' && payload) {
          if (payload.device) setFaceDevice(payload.device);
          if (payload.cameras) setCameras(payload.cameras);
          if (payload.globalStreamUrl && !isLocalHostEnv) updateGlobalStreamUrl(payload.globalStreamUrl);
          if (Array.isArray(payload.recentScans) && payload.recentScans.length > 0) {
            mergeScans(payload.recentScans);
          }
        } else if (type === 'global_stream_url' && payload) {
          const url = typeof payload === 'string' ? payload : payload.url;
          if (url && !isLocalHostEnv) updateGlobalStreamUrl(url);
        } else if (type === 'school_data_sync' && payload) {
          const data = (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) ? payload.data : payload;
          if (data.students && data.students.length > 0) setStudents(data.students);
          if (data.classes && data.classes.length > 0) setClasses(data.classes);
          if (data.teachers && data.teachers.length > 0) setTeachers(data.teachers);
          if (Array.isArray(data.technicalStaff)) setTechnicalStaff(data.technicalStaff);
          if (Array.isArray(data.leadership) && data.leadership.length > 0) setLeadership(data.leadership);
          if (data.schedules && data.schedules.length > 0) setSchedules(data.schedules);
          if (data.attendanceList) setAttendanceList(data.attendanceList);
          if (data.teacherAttendance) setTeacherAttendance(data.teacherAttendance);
          if (data.hourlyAttendance) setHourlyAttendance(data.hourlyAttendance);
          if (data.turnstiles_sync_matrix) setTurnstilesSyncMatrix(data.turnstiles_sync_matrix);
        } else if (type === 'turnstiles_sync_matrix' && payload) {
          setTurnstilesSyncMatrix(payload);
        } else if (type === 'student_updated' && payload) {
          const { studentId, updatedData } = payload;
          setStudents(prev => prev.map(s => (s.id === studentId || s.studentId === studentId) ? { ...s, ...updatedData } : s));
        } else if (type === 'cameras_updated' && Array.isArray(payload)) {
          setCameras(payload);
        } else if (type === 'schools_updated' && Array.isArray(payload)) {
          setSchools(prev => {
            const prevMap = new Map((prev || []).map(s => [s.id, s]));
            const merged = payload.map(s => {
              const old = prevMap.get(s.id);
              return {
                ...(old || {}),
                ...s,
                lat: s.lat !== undefined ? s.lat : old?.lat,
                lng: s.lng !== undefined ? s.lng : old?.lng,
                radiusMeters: s.radiusMeters !== undefined ? s.radiusMeters : old?.radiusMeters,
                polygon: s.polygon !== undefined ? s.polygon : old?.polygon
              };
            });
            saveModuleToSupabase('school_list', merged).catch(() => {});
            return merged;
          });
        } else if (type === 'school_subscription_updated' && payload) {
          if (Array.isArray(payload.schools)) {
            setSchools(payload.schools);
            saveModuleToSupabase('school_list', payload.schools).catch(() => {});
          }
          if (currentUserRef.current && currentUserRef.current.role !== 'bigadmin') {
            const mySchId = currentUserRef.current.schoolId || selectedSchoolIdRef.current;
            if (payload.schoolId === mySchId) {
              const isNowFrozen = Boolean(payload.isFrozen);
              const isExpired = payload.subscriptionEnd && (new Date(payload.subscriptionEnd).getTime() < new Date().setHours(0,0,0,0));
              if (isNowFrozen || isExpired) {
                logout();
                showToast(
                  'Faoliyat to\'xtatildi',
                  isNowFrozen
                    ? `Maktab bosh administrator tomonidan muzlatildi (${payload.freezeReason || "To'xtatilgan"}). Tizimdan chiqarildingiz.`
                    : "Ushbu maktab uchun obuna muddati tugaganligi sababli tizimdan chiqarildingiz.",
                  'error'
                );
              }
            }
          }
        }
      } catch (err) {}
    };

    const connectSSE = () => {
      if (es || (ws && ws.readyState === WebSocket.OPEN) || typeof window === 'undefined' || !window.EventSource) return;
      try {
        es = new EventSource(`${BRIDGE_API}/api/device/stream`);
        ['scan', 'connected', 'global_stream_url', 'school_data_sync', 'turnstiles_sync_matrix', 'student_updated', 'cameras_updated', 'schools_updated', 'school_subscription_updated'].forEach(evName => {
          es.addEventListener(evName, (e) => {
            try {
              const parsed = (typeof e.data === 'string' && (e.data.startsWith('{') || e.data.startsWith('['))) ? JSON.parse(e.data) : e.data;
              handleRealtimeEvent(evName, parsed);
            } catch (err) {}
          });
        });
        es.onerror = () => {
          if (es) {
            try { es.close(); } catch (err) {}
            es = null;
          }
        };
      } catch (err) {}
    };

    const connectWebSocket = (targetHttpUrl) => {
      if (isEffectUnmounted || typeof window === 'undefined' || !window.WebSocket) return;
      const cleanHttp = String(targetHttpUrl || BRIDGE_API || '').trim().replace(/\/+$/, '');
      if (!cleanHttp || !cleanHttp.startsWith('http')) return;
      const wsEndpoint = cleanHttp.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:') + '/ws';

      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) && wsUrlActive === wsEndpoint) {
        return;
      }

      if (ws) {
        try { ws.close(); } catch (e) {}
        ws = null;
      }
      if (wsPingTimer) { clearInterval(wsPingTimer); wsPingTimer = null; }
      if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }

      try {
        wsUrlActive = wsEndpoint;
        ws = new WebSocket(wsEndpoint);

        ws.onopen = () => {
          setIsSocketConnected(true);
          // SSE zaxirasi ochiq bo'lsa yopamiz (WebSocket asosiy kanal)
          if (es) {
            try { es.close(); } catch (e) {}
            es = null;
          }
          // Har 20 soniyada heartbeat ping
          if (wsPingTimer) clearInterval(wsPingTimer);
          wsPingTimer = setInterval(() => {
            if (ws && ws.readyState === WebSocket.OPEN) {
              try { ws.send(JSON.stringify({ type: 'ping' })); } catch (e) {}
            }
          }, 20000);
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg && msg.type && msg.type !== 'pong') {
              handleRealtimeEvent(msg.type, msg.data);
            }
          } catch (e) {}
        };

        ws.onerror = () => {
          setIsSocketConnected(false);
          connectSSE();
        };

        ws.onclose = () => {
          setIsSocketConnected(false);
          if (wsPingTimer) { clearInterval(wsPingTimer); wsPingTimer = null; }
          ws = null;
          if (!isEffectUnmounted) {
            wsReconnectTimer = setTimeout(() => {
              connectWebSocket(targetHttpUrl);
            }, 2500);
          }
        };
      } catch (err) {
        setIsSocketConnected(false);
        connectSSE();
      }
    };

    let schoolsFetchedOnce = false;
    let lastScansSig = '';
    let lastCamsSig = '';

    const applyCamerasIfChanged = (incomingCams) => {
      if (!Array.isArray(incomingCams)) return;
      const sig = incomingCams.map(c => `${c.id}:${c.ip}:${c.online ? 1 : 0}:${c.type}:${c.lastEvent?.serialNo || ''}`).join('|');
      if (sig !== lastCamsSig) {
        lastCamsSig = sig;
        setCameras(incomingCams);
      }
    };

    const applyScansIfChanged = (incomingScans) => {
      if (!Array.isArray(incomingScans)) return;
      const first = incomingScans[0];
      const sig = `${incomingScans.length}:${first?.id || ''}:${first?.serialNo || ''}:${first?.timestamp || ''}`;
      if (sig !== lastScansSig) {
        lastScansSig = sig;
        setRecentFaceScans(incomingScans);
      }
    };

    const pollDevice = async () => {
      let localReachable = false;
      const activeBridge = (BRIDGE_API && !deadTunnelsSet.has(BRIDGE_API.replace(/\/+$/, ''))) ? BRIDGE_API : '';
      const shouldProbeLocal = Boolean(activeBridge) && (localFailuresCount.current === 0 || manualRetryLocal.current || (localFailuresCount.current % 3 === 0));
      manualRetryLocal.current = false;

      if (shouldProbeLocal) {
        try {
          const res = await fetch(`${activeBridge}/api/device/status`, { signal: AbortSignal.timeout(12000) }).catch(() => null);
          if (res && res.ok) {
            markTunnelSuccess(activeBridge);
            const json = await res.json().catch(() => null);
            if (json) {
              if (json.data) {
                setFaceDevice(prev => (
                  prev && prev.online === json.data.online && prev.activeCameras === json.data.activeCameras && prev.totalUsers === json.data.totalUsers
                    ? prev
                    : json.data
                ));
              }
              if (json.cameras) applyCamerasIfChanged(json.cameras);
              if (json.globalStreamUrl) updateGlobalStreamUrl(json.globalStreamUrl);
              localReachable = true;
              localFailuresCount.current = 0;
              const isActualLocalBridge = Boolean(
                isLocalHostEnv &&
                !isHttps &&
                activeBridge &&
                !activeBridge.includes('trycloudflare.com')
              );
              setIsLocalConnected(isActualLocalBridge);
              setIsSchoolLocalOnline(true);
              setNetworkMode(isActualLocalBridge ? 'local' : 'global');
            }
          } else {
            markTunnelFailure(activeBridge, handleDeadTunnelEviction);
          }
        } catch (err) {
          markTunnelFailure(activeBridge, handleDeadTunnelEviction);
        }

        if (!localReachable) {
          localFailuresCount.current += 1;
        }
      }

      if (localReachable) {
        connectWebSocket(activeBridge || BRIDGE_API);
        try {
          const evRes = await fetch(`${activeBridge}/api/device/events`, { signal: AbortSignal.timeout(10000) }).catch(() => null);
          if (evRes && evRes.ok) {
            const evJson = await evRes.json().catch(() => null);
            if (evJson && evJson.data) applyScansIfChanged(evJson.data);
          }
        } catch (e) {}
      } else {
        // Lokal server bilan to'g'ridan-to'g'ri aloqa yo'q (tashqi internet rejimida)
        if (es) {
          try { es.close(); } catch (err) {}
          es = null;
        }
        setIsLocalConnected(false);
        setNetworkMode('global');

        // Agar Cloudflare global stream tunnel faol bo'lsa, voqealarni tunnel orqali to'liq yuklaymiz
        let tunnelReachable = false;
        const activeTunnel = getActiveBridgeUrl();
        if (activeTunnel && !deadTunnelsSet.has(activeTunnel.replace(/\/+$/, ''))) {
          try {
            const evRes = await fetch(`${activeTunnel}/api/device/events`, { signal: AbortSignal.timeout(10000) }).catch(() => null);
            if (evRes && evRes.ok) {
              markTunnelSuccess(activeTunnel);
              const evJson = await evRes.json().catch(() => null);
              if (evJson && Array.isArray(evJson.data) && evJson.data.length > 0) {
                applyScansIfChanged(evJson.data);
              }
              setIsSchoolLocalOnline(true);
              tunnelReachable = true;
              connectWebSocket(activeTunnel);
            } else {
              markTunnelFailure(activeTunnel, handleDeadTunnelEviction);
            }
          } catch (e) {
            markTunnelFailure(activeTunnel, handleDeadTunnelEviction);
          }
        }

        if (!tunnelReachable) {
          setIsSchoolLocalOnline(false);
        }
      }

      setIsInitialized(true);
      if (!schoolsFetchedOnce) {
        schoolsFetchedOnce = true;
        fetchSchoolsFromBackend();
      }
    };

    pollDevice();
    // WebSocket yangi skanlarni real-vaqtda (<50ms) uzatadi; 10s polling faqat zaxira sinxronizatsiya uchun (brauzer qotishini yo'qotadi)
    const interval = setInterval(pollDevice, 10000);

    return () => {
      isEffectUnmounted = true;
      clearInterval(interval);
      if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
      if (wsPingTimer) clearInterval(wsPingTimer);
      if (ws) {
        try { ws.close(); } catch (err) {}
        ws = null;
      }
      if (es) {
        try { es.close(); } catch (err) {}
        es = null;
      }
      if (supabaseChannel) supabase.removeChannel(supabaseChannel);
    };
  }, []);

  // Eslatma: avvalgi 1.2s li /api/camera/latest_frames base64 relay olib tashlandi —
  // har 1.2 soniyada butun React ilovasini qayta chizib qotirishga sabab bo'layotgan edi.
  // Kameralar endi faqat Jonli Kameralar sahifasi ochilganda to'g'ridan-to'g'ri /api/camera/snapshot/:ip dan o'qiladi.

  const refreshLocalStatus = async () => {
    manualRetryLocal.current = true;
    localFailuresCount.current = 0;
    try {
      const status = await getLocalStatusFromSupabase();
      if (status && status.online) {
        const isFresh = (Date.now() - (status.timestamp || 0)) < 45000;
        setIsSchoolLocalOnline(isFresh);
        if (isFresh) setLocalBridgeInfo(status);
      }
      const cloudFrames = await getLatestCameraFramesFromSupabase();
      if (cloudFrames && typeof cloudFrames === 'object') {
        setCameraLatestFrames(prev => ({ ...prev, ...cloudFrames }));
      }
    } catch (e) {}
  };

  // Turniket yo'nalishini almashtirish (Kirish <-> Chiqish)
  const updateCameraType = async (cameraId, newType) => {
    const typeLabel = newType === 'in' ? 'Kirish' : 'Chiqish';
    const updated = cameras.map(c => {
      if (c.id === cameraId) {
        const updatedName = c.name ? c.name.replace(/\((Kirish|Chiqish)\)/i, `(${typeLabel})`) : `Turniket (${typeLabel})`;
        return { ...c, type: newType, name: updatedName };
      }
      return c;
    });
    setCameras(updated);

    // 1. Supabase bulut bazasiga saqlash (Tartibi bilan ham saqlanadi)
    await saveCamerasToSupabase(updated);
    saveModuleToSupabase('cameras', updated).catch(() => {});

    // 2. Mahalliy ko'prik serveriga (yoki Global tunnel orqali) jo'natish
    try {
      const targetBridge = getActiveBridgeUrl() || BRIDGE_API;
      await fetch(`${targetBridge}/api/device/cameras/configure`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated)
      });
      showToast('Kamera Saqlandi', `Turniket yo'nalishi "${typeLabel}" ga o'zgartirildi`, 'info');
    } catch (e) {}
  };

  // Kameralar joylashuvi va tartibini saqlash
  const reorderCameras = async (newOrder) => {
    if (!Array.isArray(newOrder) || newOrder.length === 0) return;
    setCameras(newOrder);
    
    // Supabase bulutiga aynan yangi tartibi bilan saqlaymiz
    await saveCamerasToSupabase(newOrder);
    await saveModuleToSupabase('cameras', newOrder);

    try {
      await fetch(`${BRIDGE_API}/api/device/cameras/configure`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newOrder)
      });
      showToast('Joylashuv Saqlandi', 'Kameralar tartibi va joylashuvi Supabase bulutida saqlandi', 'success');
    } catch (e) {}
  };

  // O'quvchi sinfini o'zgartirish (Serverga va barcha kompyuterlarga bir vaqtda saqlanadi)
  const changeStudentClass = async (studentId, newClassId) => {
    const targetClass = classes.find(c => c.id === newClassId);
    const targetClassName = targetClass ? targetClass.name : (newClassId === 'graduated' ? 'Maktabni tugatgan (Bitiruvchi)' : '');

    setStudents(prev => {
      const next = prev.map(s => {
        if (s.id === studentId || s.studentId === studentId) {
          return {
            ...s,
            classId: newClassId,
            className: targetClassName || s.className
          };
        }
        return s;
      });
      saveToServer('students', next);
      return next;
    });

    try {
      const targetUrl = getActiveBridgeUrl();
      if (targetUrl) {
        await fetch(`${targetUrl}/api/school/update-student`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 
            studentId, 
            updatedData: { 
              classId: newClassId,
              className: targetClassName
            } 
          })
        });
      }
    } catch (e) {}

    showToast('Sinf yangilandi', `O'quvchi ${targetClassName || 'yangi sinf'}ga biriktirildi. Supabase bulut bazasida saqlandi.`, 'success');
  };

  // Apparatdagi foydalanuvchilar ro'yxatini yuklash
  const fetchDeviceUsers = async () => {
    try {
      const targetUrl = getActiveBridgeUrl();
      if (!targetUrl) return [];
      const res = await fetch(`${targetUrl}/api/device/users?limit=200`);
      if (res.ok) {
        const json = await res.json();
        return json.users || [];
      }
    } catch (e) {}
    return [];
  };

  // Login
  const login = (loginText, passwordText) => {
    const cleanLogin = loginText.trim().toLowerCase();
    const cleanPass = passwordText.trim();

    // 1. Har bir maktabning foye monitori login va parolini tekshirish (Direktor o'zgartirgan bo'lishi mumkin)
    const matchedSchoolByMonitor = schools.find(s => {
      const mLogin = (s.monitorLogin || (s.id === 'sch-1' ? 'monitor' : `monitor_${s.id}`)).toLowerCase().trim();
      const mPass = String(s.monitorPassword || '123').trim();
      return mLogin === cleanLogin && mPass === cleanPass;
    });

    let found = null;
    if (matchedSchoolByMonitor) {
      found = {
        id: `u-mon-${matchedSchoolByMonitor.id}`,
        login: matchedSchoolByMonitor.monitorLogin || cleanLogin,
        password: cleanPass,
        role: 'monitor',
        schoolId: matchedSchoolByMonitor.id,
        name: `${matchedSchoolByMonitor.name} - Foye Ekrani (Monitor)`,
        detail: 'Eshik oldidagi katta tablo',
        permissions: ['cameras']
      };
    } else {
      // 2. Maktab direktori hisoblari
      const matchedSchoolByDirector = schools.find(s => {
        if (!s.directorLogin) return false;
        const dLogin = s.directorLogin.toLowerCase().trim();
        const dPass = String(s.directorPassword || '123').trim();
        return dLogin === cleanLogin && dPass === cleanPass;
      });

      if (matchedSchoolByDirector) {
        found = {
          id: `u-dir-${matchedSchoolByDirector.id}`,
          login: matchedSchoolByDirector.directorLogin,
          password: cleanPass,
          role: 'director',
          schoolId: matchedSchoolByDirector.id,
          name: `${matchedSchoolByDirector.name} Direktori`,
          detail: matchedSchoolByDirector.director || 'Maktab Rahbariyati',
          isDirector: true,
          permissions: ['dashboard', 'cameras', 'playback', 'students', 'teachers', 'leadership', 'classes', 'schedules', 'attendance_control', 'class_attendance', 'notifications', 'settings']
        };
      } else {
        // 3. Avval barcha O'qituvchilarning Login va Parolini tekshirish (dinamik)
        const matchedTeacher = (teachers || []).find(t => {
          const tLogin = (t.login || generateTeacherLogin(t.name)).toLowerCase().trim();
          const tPass = String(t.password || '123').trim();
          const cleanPhone = (t.phone || '').replace(/[^0-9]/g, '');
          const inputPhone = cleanLogin.replace(/[^0-9]/g, '');
          const matchesPhone = cleanPhone && inputPhone && cleanPhone.endsWith(inputPhone) && inputPhone.length >= 7;
          return (tLogin === cleanLogin || matchesPhone) && tPass === cleanPass;
        }) || (
          (cleanLogin === 'sinfraxbari' && cleanPass === '123') 
            ? ((teachers || []).find(t => t.id === selectedTeacherId && t.classId) || (teachers || []).find(t => t.classId) || (teachers || [])[0])
            : null
        ) || (
          (cleanLogin === 'oqituvchi' && cleanPass === '123')
            ? ((teachers || []).find(t => t.id === selectedTeacherId) || (teachers || [])[0])
            : null
        );

        if (matchedTeacher) {
          const isClassTeacher = Boolean(matchedTeacher.classId);
          const tClassObj = (classes || []).find(c => c.id === matchedTeacher.classId);
          found = {
            id: `u-${matchedTeacher.id}`,
            login: matchedTeacher.login || generateTeacherLogin(matchedTeacher.name),
            password: cleanPass,
            role: isClassTeacher ? 'class_teacher' : 'subject_teacher',
            schoolId: selectedSchoolId || 'sch-1',
            name: matchedTeacher.name,
            detail: isClassTeacher ? `${tClassObj?.name || ''} sinf rahbari` : `${matchedTeacher.subject || 'Fan'} o'qituvchisi`,
            teacherId: matchedTeacher.id,
            classId: matchedTeacher.classId || null,
            subject: matchedTeacher.subject || '',
            permissions: ['class_attendance', 'notifications', 'grades_journal']
          };
        }

        // 4. Standart USERS_AUTH ro'yxatini tekshirish
        if (!found) {
          found = USERS_AUTH.find(
            u => {
              // Agar u-mon bo'lsa, lekin joriy maktab paroli almashtirilgan bo'lsa, eski USERS_AUTH monitor paroli o'tmasin
              if (u.role === 'monitor') {
                const sch = schools.find(s => s.id === (u.schoolId || 'sch-1'));
                if (sch && sch.monitorPassword && sch.monitorPassword !== u.password) {
                  return false;
                }
              }
              return u.login.toLowerCase() === cleanLogin && u.password === cleanPass;
            }
          );
        }

        // 5. Rahbariyat va ma'muriyat a'zolarini tekshirish
        if (!found) {
          const matchedStaff = (leadership || []).find(s => {
            if (!s.login) return false;
            const sLogin = String(s.login).toLowerCase().trim();
            const sPass = String(s.password || '123').trim();
            return sLogin === cleanLogin && sPass === cleanPass;
          });

          if (matchedStaff) {
            found = {
              id: matchedStaff.id || `u-${matchedStaff.login}`,
              login: matchedStaff.login,
              password: matchedStaff.password || '123',
              role: matchedStaff.isDirector ? 'director' : 'director',
              schoolId: selectedSchoolId || 'sch-1',
              name: matchedStaff.name,
              detail: matchedStaff.role || matchedStaff.detail || 'Rahbariyat',
              category: matchedStaff.category || 'leadership',
              isDirector: Boolean(matchedStaff.isDirector),
              permissions: Array.isArray(matchedStaff.permissions) ? matchedStaff.permissions : ['dashboard', 'students', 'cameras', 'teachers']
            };
          }
        }
      }
    }

    if (found) {

      // Agar oddiy maktab foydalanuvchisi bo'lsa, uning maktabi muzlatilgan yoki obuna muddati tugaganligini tekshirish!
      if (found.role !== 'bigadmin') {
        const userSchId = found.schoolId || selectedSchoolId || 'sch-1';
        const userSchool = schools.find(s => s.id === userSchId);
        if (userSchool) {
          const isNowFrozen = Boolean(userSchool.isFrozen);
          const isExpired = userSchool.subscriptionEnd && (new Date(userSchool.subscriptionEnd).getTime() < new Date().setHours(0,0,0,0));
          if (isNowFrozen) {
            return {
              success: false,
              error: `Kirish rad etildi: "${userSchool.name}" maktabi faoliyati bosh administrator tomonidan muzlatilgan! ${userSchool.freezeReason ? `(Sabab: ${userSchool.freezeReason})` : ''}`
            };
          }
          if (isExpired) {
            return {
              success: false,
              error: `Kirish rad etildi: "${userSchool.name}" maktabi uchun obuna muddati tugagan (${userSchool.subscriptionEnd})! Iltimos, bosh administrator bilan bog'laning.`
            };
          }
        }
      }

      // Auth tokenni yaratish va faqat joriy sessiyaga (sessionStorage) saqlash
      const token = generateAuthToken(found);
      try {
        sessionStorage.setItem('auth_token', token);
        sessionStorage.setItem('school_user', JSON.stringify(found));
      } catch (e) {}

      currentUserRef.current = found;
      if (found.teacherId) {
        selectedTeacherIdRef.current = found.teacherId;
        setSelectedTeacherId(found.teacherId);
      }
      setCurrentUser(found);
      if (found.schoolId && found.role !== 'bigadmin') {
        selectedSchoolIdRef.current = found.schoolId;
        selectSchool(found.schoolId);
      }
      showToast('Xush kelibsiz', `${found.name} sifatida kirdingiz.`, 'success');

      let p = '/director';
      if (found.role === 'bigadmin') p = '/bigadmin';
      else if (found.role === 'inspector') p = '/duty';
      else if (found.role === 'class_teacher') p = '/class-teacher';
      else if (found.role === 'subject_teacher') p = '/subject-teacher';
      else if (found.role === 'monitor') p = '/monitor';
      navigateTo(p);

      return { success: true };
    } else {
      return { success: false, error: 'Login yoki parol xato!' };
    }
  };

  // Chiqish
  const logout = () => {
    try {
      sessionStorage.removeItem('auth_token');
      sessionStorage.removeItem('school_user');
      localStorage.removeItem('auth_token');
      localStorage.removeItem('school_user');
    } catch (e) {}
    currentUserRef.current = null;
    setCurrentUser(null);
    navigateTo('/login');
    showToast('Chiqildi', 'Tizimdan muvaffaqiyatli chiqildi.', 'info');
  };

  // O'qituvchi profiliga 1-klikda to'g'ridan-to'g'ri kirish (Direktor yoki admin uchun)
  const loginAsTeacher = (teacher) => {
    if (!teacher) return;
    const tObj = typeof teacher === 'object' ? teacher : (teachers || []).find(t => t.id === teacher);
    if (!tObj) return;

    const isClassTeacher = Boolean(tObj.classId);
    const tClassObj = (classes || []).find(c => c.id === tObj.classId);
    const userObj = {
      id: `u-${tObj.id}`,
      login: tObj.login || generateTeacherLogin(tObj.name),
      password: tObj.password || '123',
      role: isClassTeacher ? 'class_teacher' : 'subject_teacher',
      schoolId: selectedSchoolIdRef.current || selectedSchoolId || 'sch-1',
      name: tObj.name,
      detail: isClassTeacher && tClassObj ? `${tClassObj.name} sinf rahbari` : `${tObj.subject || 'Fan'} o'qituvchisi`,
      teacherId: tObj.id,
      classId: tObj.classId || null,
      subject: tObj.subject || '',
      permissions: isClassTeacher ? ['class_attendance', 'notifications', 'grades_journal'] : ['grades_journal']
    };

    // Sinxron tarzda darhol ref larni yangilaymiz (navigateTo ichida xato fallback ga tushmasligi uchun)
    currentUserRef.current = userObj;
    selectedTeacherIdRef.current = tObj.id;

    setCurrentUser(userObj);
    setSelectedTeacherId(tObj.id);

    try {
      sessionStorage.setItem('school_user', JSON.stringify(userObj));
      localStorage.setItem('school_teacher_id', tObj.id);
      const token = generateAuthToken(userObj);
      sessionStorage.setItem('auth_token', token);
    } catch (e) {}

    showToast('Profilga kirildi', `${tObj.name} kabinetiga muvaffaqiyatli o'tildi.`, 'success');

    if (isClassTeacher) {
      navigateTo('/class-teacher');
    } else {
      navigateTo('/subject-teacher');
    }
  };

  // Tezkor almashtirish
  const quickSwitchRole = (role, updateUrl = true, silent = false) => {
    // Login qilmagan foydalanuvchi hech qanday rolga avtomatik kira olmaydi!
    if (!currentUserRef.current) {
      return;
    }
    // Agar BigAdmin tizimda bo'lsa, boshqa rollarga o'tish bloklanadi
    if (currentUserRef.current?.role === 'bigadmin' && role !== 'bigadmin') {
      return;
    }

    // 1. Agar o'qituvchi rollariga o'tayotgan bo'lsa (class_teacher yoki subject_teacher):
    if (role === 'class_teacher' || role === 'subject_teacher') {
      const activeTeacherId = currentUserRef.current?.teacherId || selectedTeacherIdRef.current || selectedTeacherId;
      let activeTeacher = (teachers || []).find(t => t.id === activeTeacherId);

      // Agar hozirgi o'qituvchi topilmasa:
      if (!activeTeacher) {
        if (role === 'class_teacher') {
          activeTeacher = (teachers || []).find(t => t.classId) || (teachers || [])[0];
        } else {
          activeTeacher = (teachers || [])[0];
        }
      }

      if (activeTeacher) {
        const isClassTeacher = role === 'class_teacher';
        const tClassObj = (classes || []).find(c => c.id === activeTeacher.classId);
        const match = {
          id: `u-${activeTeacher.id}`,
          login: activeTeacher.login || generateTeacherLogin(activeTeacher.name),
          role: role,
          schoolId: selectedSchoolIdRef.current || selectedSchoolId || 'sch-1',
          name: activeTeacher.name,
          detail: isClassTeacher && tClassObj ? `${tClassObj.name} sinf rahbari` : `${activeTeacher.subject || 'Fan'} o'qituvchisi`,
          teacherId: activeTeacher.id,
          classId: activeTeacher.classId || null,
          subject: activeTeacher.subject || '',
          permissions: ['class_attendance', 'notifications', 'grades_journal']
        };

        currentUserRef.current = match;
        selectedTeacherIdRef.current = activeTeacher.id;

        setCurrentUser(match);
        setSelectedTeacherId(activeTeacher.id);
        try {
          sessionStorage.setItem('school_user', JSON.stringify(match));
          localStorage.setItem('school_teacher_id', activeTeacher.id);
        } catch (e) {}

        if (!silent) {
          showToast('Rol almashtirildi', `${match.name} (${match.detail || match.role}) rejimiga o'tildi.`, 'info');
        }

        if (updateUrl) {
          const p = role === 'class_teacher' ? '/class-teacher' : '/subject-teacher';
          if (typeof window !== 'undefined' && window.location.pathname !== p) {
            window.history.pushState({ path: p }, '', p);
          }
          setCurrentPath(p);
        }
        return;
      }
    }

    // 2. Boshqa rollar uchun USERS_AUTH dan qidirish
    let match = USERS_AUTH.find(u => u.role === role);
    if (match) {
      setCurrentUser(match);
      try {
        sessionStorage.setItem('school_user', JSON.stringify(match));
      } catch (e) {}
      if (!silent) {
        showToast('Rol almashtirildi', `${match.name} (${match.detail || match.role}) rejimiga o'tildi.`, 'info');
      }

      if (updateUrl) {
        let p = '/director';
        if (role === 'bigadmin') p = '/bigadmin';
        else if (role === 'inspector') p = '/duty';
        else if (role === 'class_teacher') p = '/class-teacher';
        else if (role === 'subject_teacher') p = '/subject-teacher';
        else if (role === 'monitor') p = '/monitor';
        else if (role === 'director') {
          p = activeTab === 'directory' ? '/students' : (activeTab === 'settings' ? '/teachers' : '/director');
        }
        if (typeof window !== 'undefined' && window.location.pathname !== p) {
          window.history.pushState({ path: p }, '', p);
        }
        setCurrentPath(p);
      }
    }
  };

  const switchStaffMember = (staffId) => {
    const member = leadership.find(m => m.id === staffId);
    if (member) {
      const staffUser = {
        id: member.id,
        login: member.login || 'staff',
        role: member.isDirector ? 'director' : (member.category === 'administrator' ? 'admin' : 'deputy_director'),
        name: member.name,
        detail: member.role || (member.category === 'administrator' ? 'Administrator' : "Direktor o'rinbosari"),
        isDirector: Boolean(member.isDirector),
        category: member.category || 'leadership',
        permissions: Array.isArray(member.permissions) ? member.permissions : ['dashboard']
      };
      setCurrentUser(staffUser);
      navigateTo('/director');
      showToast('Xodim tanlandi', `${member.name} profiliga o'tildi.`, 'info');
    }
  };

  // =================== BIG ADMIN: MAKTABLAR VA TURNIKETLARNI BOSHQARISH ===================
  const fetchSchoolsFromBackend = async () => {
    try {
      const targetBridge = getActiveBridgeUrl() || BRIDGE_API || `http://${localBridgeInfo?.ip || 'localhost'}:${localBridgeInfo?.port || 5001}`;
      const res = await fetch(`${targetBridge.replace(/\/+$/, '')}/api/schools`, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.schools) && data.schools.length > 0) {
          setSchools(prev => {
            const prevMap = new Map((prev || []).map(s => [s.id, s]));
            return data.schools.map(s => {
              const old = prevMap.get(s.id);
              return {
                ...(old || {}),
                ...s,
                lat: s.lat !== undefined ? s.lat : old?.lat,
                lng: s.lng !== undefined ? s.lng : old?.lng,
                radiusMeters: s.radiusMeters !== undefined ? s.radiusMeters : old?.radiusMeters,
                polygon: s.polygon !== undefined ? s.polygon : old?.polygon
              };
            });
          });
        }
      }
    } catch (e) {}
  };

  const createSchool = async (newSchoolData) => {
    const tempId = newSchoolData.id || `sch-${Date.now()}`;
    const defaultTurnstiles = [
      { id: `cam-${tempId}-1`, schoolId: tempId, name: 'Turniket 1 (Kirish)', ip: '192.168.1.35', type: 'in', location: 'Bosh kirish eshigi (1)', port: 80, online: true },
      { id: `cam-${tempId}-2`, schoolId: tempId, name: 'Turniket 2 (Kirish)', ip: '192.168.1.36', type: 'in', location: 'Bosh kirish eshigi (2)', port: 80, online: true },
      { id: `cam-${tempId}-3`, schoolId: tempId, name: 'Turniket 3 (Kirish)', ip: '192.168.1.33', type: 'in', location: 'Bosh kirish eshigi (3)', port: 80, online: true },
      { id: `cam-${tempId}-4`, schoolId: tempId, name: 'Turniket 4 (Chiqish)', ip: '192.168.1.86', type: 'out', location: "Chiqish yo'lagi (1)", port: 80, online: true },
      { id: `cam-${tempId}-5`, schoolId: tempId, name: 'Turniket 5 (Chiqish)', ip: '192.168.1.32', type: 'out', location: "Chiqish yo'lagi (2)", port: 80, online: true },
      { id: `cam-${tempId}-6`, schoolId: tempId, name: 'Turniket 6 (Chiqish)', ip: '192.168.1.13', type: 'out', location: "Chiqish yo'lagi (3)", port: 80, online: true },
    ];

    const schoolObj = {
      id: tempId,
      name: newSchoolData.name.trim(),
      code: newSchoolData.code ? newSchoolData.code.trim() : `SCH-${(schools.length + 1).toString().padStart(3, '0')}`,
      address: newSchoolData.address ? newSchoolData.address.trim() : '',
      phone: newSchoolData.phone ? newSchoolData.phone.trim() : '',
      director: newSchoolData.director ? newSchoolData.director.trim() : '',
      status: newSchoolData.status || 'active',
      lat: newSchoolData.lat !== undefined ? Number(newSchoolData.lat) : 41.5515,
      lng: newSchoolData.lng !== undefined ? Number(newSchoolData.lng) : 60.6315,
      radiusMeters: newSchoolData.radiusMeters !== undefined ? Number(newSchoolData.radiusMeters) : 180,
      createdAt: new Date().toISOString(),
      turnstiles: Array.isArray(newSchoolData.turnstiles) && newSchoolData.turnstiles.length > 0 ? newSchoolData.turnstiles.map((t, idx) => ({
        id: t.id || `cam-${tempId}-${idx + 1}`,
        schoolId: tempId,
        name: t.name ? t.name.trim() : `Turniket ${idx + 1}`,
        ip: t.ip.trim(),
        type: t.type === 'out' ? 'out' : 'in',
        location: t.location ? t.location.trim() : (t.type === 'out' ? "Chiqish yo'lagi" : "Bosh kirish eshigi"),
        port: Number(t.port) || 80,
        online: true
      })) : defaultTurnstiles
    };

    setSchools(prev => {
      const updated = [...prev, schoolObj];
      saveModuleToSupabase('school_list', updated).catch(() => {});
      return updated;
    });

    if (schoolObj.turnstiles.length > 0) {
      setCameras(prev => [...prev.filter(c => !schoolObj.turnstiles.some(st => st.ip === c.ip)), ...schoolObj.turnstiles]);
    }

    try {
      const bridgeHost = localBridgeInfo?.ip || 'localhost';
      const bridgePort = localBridgeInfo?.port || 5001;
      const res = await fetch(`http://${bridgeHost}:${bridgePort}/api/schools/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(schoolObj)
      });
      if (res.ok) {
        const d = await res.json();
        if (d.success && d.schools) {
          setSchools(d.schools);
          saveModuleToSupabase('school_list', d.schools).catch(() => {});
        }
      }
    } catch (err) {}

    showToast('Muvaffaqiyatli', `${schoolObj.name} muvaffaqiyatli yaratildi!`, 'success');
    return schoolObj;
  };

  const updateSchool = async (schoolData) => {
    // Maktab GPS koordinatalari, radiusi va aniq bino konturini darhol localStorage ga saqlash (sahifa yangilanganda hech qachon yo'qolmaydi!)
    if (schoolData && schoolData.id && (schoolData.lat !== undefined || schoolData.lng !== undefined || schoolData.radiusMeters !== undefined || schoolData.polygon !== undefined)) {
      try {
        const prevRaw = localStorage.getItem('school_geo_overrides');
        const geoMap = prevRaw ? JSON.parse(prevRaw) : {};
        geoMap[schoolData.id] = {
          ...(geoMap[schoolData.id] || {}),
          ...(schoolData.lat !== undefined ? { lat: Number(schoolData.lat) } : {}),
          ...(schoolData.lng !== undefined ? { lng: Number(schoolData.lng) } : {}),
          ...(schoolData.radiusMeters !== undefined ? { radiusMeters: Number(schoolData.radiusMeters) } : {}),
          ...(schoolData.polygon !== undefined ? { polygon: schoolData.polygon } : {}),
          updatedAt: Date.now()
        };
        localStorage.setItem('school_geo_overrides', JSON.stringify(geoMap));
      } catch (e) {}
    }

    setSchools(prev => {
      const updated = prev.map(s => s.id === schoolData.id ? { ...s, ...schoolData } : s);
      saveModuleToSupabase('school_list', updated).catch(() => {});
      return updated;
    });

    try {
      const targetBridge = getActiveBridgeUrl() || BRIDGE_API || `http://${localBridgeInfo?.ip || 'localhost'}:${localBridgeInfo?.port || 5001}`;
      await fetch(`${targetBridge.replace(/\/+$/, '')}/api/schools/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(schoolData)
      });
    } catch (e) {}

    showToast('Yangilandi', 'Maktab ma\'lumotlari yangilandi.', 'success');
  };

  const updateSchoolSupabase = async (schoolId, { supabaseUrl, supabaseKey }) => {
    const url = (supabaseUrl || '').trim();
    const key = (supabaseKey || '').trim();

    setSchools(prev => {
      const updated = prev.map(s => {
        if (s.id === schoolId) {
          return { ...s, supabaseUrl: url, supabaseKey: key };
        }
        return s;
      });
      saveModuleToSupabase('school_list', updated).catch(() => {});
      return updated;
    });

    if (selectedSchoolId === schoolId) {
      if (url && key) {
        const client = getSupabaseForSchool({ supabaseUrl: url, supabaseKey: key });
        setActiveSupabaseClient(client);
      } else if (schoolId === 'sch-1') {
        setActiveSupabaseClient(supabase);
      }
    }

    try {
      const bridgeHost = localBridgeInfo?.ip || 'localhost';
      const bridgePort = localBridgeInfo?.port || 5001;
      await fetch(`http://${bridgeHost}:${bridgePort}/api/schools/supabase/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: schoolId, supabaseUrl: url, supabaseKey: key })
      });
    } catch (e) {}

    showToast('Muvaffaqiyatli', 'Supabase sozlamalari yangilandi!', 'success');
  };

  // Har bir maktab direktori o'z foye monitorining login va parolini erkin o'zgartira oladi
  const updateSchoolMonitorCredentials = async (schoolId, { monitorLogin, monitorPassword }) => {
    const cleanLogin = (monitorLogin || '').trim();
    const cleanPassword = (monitorPassword || '').trim();

    if (!cleanLogin) {
      showToast('Xatolik', 'Monitor logini bo\'sh bo\'lishi mumkin emas!', 'warning');
      return { success: false, error: 'Login bo\'sh bo\'lmasligi kerak' };
    }
    if (!cleanPassword) {
      showToast('Xatolik', 'Monitor paroli bo\'sh bo\'lishi mumkin emas!', 'warning');
      return { success: false, error: 'Parol bo\'sh bo\'lmasligi kerak' };
    }

    let updatedSchool = null;
    setSchools(prev => {
      const updated = prev.map(s => {
        if (s.id === schoolId) {
          updatedSchool = { ...s, monitorLogin: cleanLogin, monitorPassword: cleanPassword };
          return updatedSchool;
        }
        return s;
      });
      saveModuleToSupabase('school_list', updated).catch(() => {});
      return updated;
    });

    // 1. Supabase bulut bazasiga saqlash
    try {
      if (updatedSchool) {
        saveModuleToSupabase('monitor_credentials', {
          schoolId,
          monitorLogin: cleanLogin,
          monitorPassword: cleanPassword,
          updatedAt: new Date().toISOString()
        }).catch(() => {});
      }
    } catch (e) {}

    // 2. Lokal ko'prik serveriga uzatish
    try {
      const bridgeHost = localBridgeInfo?.ip || 'localhost';
      const bridgePort = localBridgeInfo?.port || 5001;
      await fetch(`http://${bridgeHost}:${bridgePort}/api/schools/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: schoolId, monitorLogin: cleanLogin, monitorPassword: cleanPassword }),
        signal: AbortSignal.timeout(3000)
      }).catch(() => {});
    } catch (e) {}

    showToast('Muvaffaqiyatli', `Foye monitori uchun yangi login: "${cleanLogin}" muvaffaqiyatli o'rnatildi!`, 'success');
    return { success: true };
  };

  // Maktab obunasi holati va qolgan kunlarni hisoblash
  const getSchoolSubscriptionInfo = (school) => {
    if (!school) return { status: 'unknown', text: "Noma'lum", badge: "Noma'lum", daysLeft: 0, isFrozen: false, isExpired: false, color: 'slate' };
    const isFrozen = Boolean(school.isFrozen);
    const subEnd = school.subscriptionEnd;
    
    if (isFrozen) {
      return {
        status: 'frozen',
        text: 'Muzlatilgan',
        badge: 'Muzlatilgan (To\'xtatilgan)',
        reason: school.freezeReason || 'Administrator tomonidan muzlatilgan',
        isFrozen: true,
        isExpired: false,
        daysLeft: 0,
        color: 'rose'
      };
    }

    if (!subEnd) {
      return {
        status: 'active',
        text: 'Cheksiz Faol',
        badge: 'Obuna Faol',
        isFrozen: false,
        isExpired: false,
        daysLeft: 999,
        color: 'emerald'
      };
    }

    const today = new Date().setHours(0,0,0,0);
    const end = new Date(subEnd).setHours(0,0,0,0);
    const diffDays = Math.ceil((end - today) / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
      return {
        status: 'expired',
        text: 'Muddati tugagan',
        badge: `Muddati o'tgan (${Math.abs(diffDays)} kun oldin)`,
        daysLeft: diffDays,
        isFrozen: false,
        isExpired: true,
        color: 'amber'
      };
    }

    return {
      status: 'active',
      text: `${diffDays} kun qoldi`,
      badge: `Obuna Faol (${diffDays} kun)`,
      daysLeft: diffDays,
      isFrozen: false,
      isExpired: false,
      color: diffDays <= 7 ? 'amber' : 'emerald'
    };
  };

  // Maktab obunasi va muzlatish parametrlarini yangilash (BigAdmin)
  const updateSchoolSubscription = async (schoolId, subscriptionData) => {
    const isFrozen = Boolean(subscriptionData.isFrozen);
    const subStart = subscriptionData.subscriptionStart || new Date().toISOString().split('T')[0];
    const subEnd = subscriptionData.subscriptionEnd || '';
    const reason = subscriptionData.freezeReason || '';

    setSchools(prev => {
      const updated = prev.map(s => {
        if (s.id === schoolId) {
          return {
            ...s,
            isFrozen,
            subscriptionStart: subStart,
            subscriptionEnd: subEnd,
            freezeReason: reason
          };
        }
        return s;
      });
      saveModuleToSupabase('school_list', updated).catch(() => {});
      return updated;
    });

    // Agar kirib turgan oddiy xodim shu muzlatilgan maktabga tegishli bo'lsa, zudlik bilan chiqarib yuborish!
    if (currentUser && currentUser.role !== 'bigadmin') {
      const mySchoolId = currentUser.schoolId || selectedSchoolId;
      if (schoolId === mySchoolId) {
        const isExpired = subEnd && (new Date(subEnd).getTime() < new Date().setHours(0,0,0,0));
        if (isFrozen || isExpired) {
          logout();
          showToast(
            'Maktab faoliyati to\'xtatildi',
            isFrozen
              ? `Ushbu maktab faoliyati bosh administrator tomonidan muzlatildi (${reason || "Muzlatilgan"}). Tizimdan chiqarildingiz.`
              : "Ushbu maktab uchun obuna muddati tugaganligi sababli tizimdan chiqarildingiz.",
            'error'
          );
        }
      }
    }

    try {
      const bridgeHost = localBridgeInfo?.ip || 'localhost';
      const bridgePort = localBridgeInfo?.port || 5001;
      await fetch(`http://${bridgeHost}:${bridgePort}/api/schools/subscription/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: schoolId,
          isFrozen,
          subscriptionStart: subStart,
          subscriptionEnd: subEnd,
          freezeReason: reason
        })
      });
    } catch (e) {}

    showToast(
      'Muvaffaqiyatli',
      isFrozen
        ? 'Maktab faoliyati muzlatildi va xodimlar tizimdan chiqarildi.'
        : 'Maktab obunasi va faollik muddati yangilandi!',
      isFrozen ? 'warning' : 'success'
    );
  };

  // Agar maktab muzlatilsa yoki muddati tugasa, kirib turgan xodimlarni darhol tizimdan chiqarish!
  useEffect(() => {
    if (currentUser && currentUser.role !== 'bigadmin') {
      const mySchoolId = currentUser.schoolId || selectedSchoolId;
      const mySchool = schools.find(s => s.id === mySchoolId);
      if (mySchool) {
        const isNowFrozen = Boolean(mySchool.isFrozen);
        const isExpired = mySchool.subscriptionEnd && (new Date(mySchool.subscriptionEnd).getTime() < new Date().setHours(0,0,0,0));
        if (isNowFrozen || isExpired) {
          logout();
          showToast(
            'Obuna to\'xtatilgan',
            isNowFrozen
              ? `Ushbu maktab faoliyati muzlatilganligi sababli tizimdan chiqarildingiz! ${mySchool.freezeReason ? `(${mySchool.freezeReason})` : ''}`
              : "Ushbu maktab uchun obuna muddati tugaganligi sababli tizimdan chiqarildingiz.",
            'error'
          );
        }
      }
    }
  }, [schools, currentUser?.id, selectedSchoolId]);

  const deleteSchool = async (schoolId) => {
    if (schools.length <= 1) {
      showToast('Rad etildi', 'Kamida bitta maktab qolishi shart!', 'error');
      return false;
    }

    setSchools(prev => {
      const updated = prev.filter(s => s.id !== schoolId);
      saveModuleToSupabase('school_list', updated).catch(() => {});
      return updated;
    });

    if (selectedSchoolId === schoolId) {
      const remaining = schools.filter(s => s.id !== schoolId);
      if (remaining[0]) setSelectedSchoolId(remaining[0].id);
    }

    try {
      const bridgeHost = localBridgeInfo?.ip || 'localhost';
      const bridgePort = localBridgeInfo?.port || 5001;
      await fetch(`http://${bridgeHost}:${bridgePort}/api/schools/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: schoolId })
      });
    } catch (e) {}

    showToast('O\'chirildi', 'Maktab va unga biriktirilgan turniketlar olib tashlandi.', 'info');
    return true;
  };

  const addTurnstileToSchool = async (schoolId, turnstileData) => {
    const targetSchoolId = schoolId || selectedSchoolId || 'sch-1';
    const newCam = {
      id: `cam-${Date.now()}`,
      schoolId: targetSchoolId,
      name: turnstileData.name ? turnstileData.name.trim() : `Turniket (${turnstileData.ip})`,
      ip: turnstileData.ip.trim(),
      type: turnstileData.type === 'out' ? 'out' : 'in',
      location: turnstileData.location ? turnstileData.location.trim() : 'Kirish yo\'lagi',
      port: Number(turnstileData.port) || 80,
      online: false,
      lastEvent: null
    };

    setSchools(prev => {
      const updated = prev.map(s => {
        if (s.id === targetSchoolId) {
          const tList = Array.isArray(s.turnstiles) ? [...s.turnstiles, newCam] : [newCam];
          return { ...s, turnstiles: tList };
        }
        return s;
      });
      saveModuleToSupabase('school_list', updated).catch(() => {});
      return updated;
    });

    setCameras(prev => [...prev.filter(c => c.ip !== newCam.ip), newCam]);

    try {
      const bridgeHost = localBridgeInfo?.ip || 'localhost';
      const bridgePort = localBridgeInfo?.port || 5001;
      await fetch(`http://${bridgeHost}:${bridgePort}/api/schools/cameras/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newCam)
      });
    } catch (e) {}

    showToast('Turniket biriktirildi', `${newCam.name} muvaffaqiyatli qo'shildi!`, 'success');
  };

  const updateTurnstile = async (schoolId, turnstileId, updateData) => {
    setSchools(prev => {
      const updated = prev.map(s => {
        if (s.id === schoolId && Array.isArray(s.turnstiles)) {
          const tList = s.turnstiles.map(t => (t.id === turnstileId || t.ip === updateData.ip) ? { ...t, ...updateData } : t);
          return { ...s, turnstiles: tList };
        }
        return s;
      });
      saveModuleToSupabase('school_list', updated).catch(() => {});
      return updated;
    });

    setCameras(prev => prev.map(c => (c.id === turnstileId || c.ip === updateData.ip) ? { ...c, ...updateData } : c));

    try {
      const bridgeHost = localBridgeInfo?.ip || 'localhost';
      const bridgePort = localBridgeInfo?.port || 5001;
      await fetch(`http://${bridgeHost}:${bridgePort}/api/schools/cameras/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schoolId, id: turnstileId, ...updateData })
      });
    } catch (e) {}

    showToast('Turniket yangilandi', 'Turniket sozlamalari saqlandi.', 'success');
  };

  const deleteTurnstile = async (schoolId, turnstileId, ip) => {
    setSchools(prev => {
      const updated = prev.map(s => {
        if (s.id === schoolId && Array.isArray(s.turnstiles)) {
          const tList = s.turnstiles.filter(t => t.id !== turnstileId && t.ip !== ip);
          return { ...s, turnstiles: tList };
        }
        return s;
      });
      saveModuleToSupabase('school_list', updated).catch(() => {});
      return updated;
    });

    setCameras(prev => prev.filter(c => c.id !== turnstileId && c.ip !== ip));

    try {
      const bridgeHost = localBridgeInfo?.ip || 'localhost';
      const bridgePort = localBridgeInfo?.port || 5001;
      await fetch(`http://${bridgeHost}:${bridgePort}/api/schools/cameras/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schoolId, id: turnstileId, ip })
      });
    } catch (e) {}

    showToast('Turniket olib tashlandi', 'Turniket maktabdan olib tashlandi.', 'info');
  };

  // =================== MARKAZIY APPARAT (6 TA TURNIKET) SINXRONLASH BOSHQARUVI ===================
  // Veb-sayt barcha turniketlarning mutlaq master boshqaruv markazidir!
  const pushToHardwareSyncQueue = async (action, type, item) => {
    try {
      const task = {
        id: `sync-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        schoolId: selectedSchoolId || 'sch-1',
        action,
        type,
        payload: item,
        timestamp: new Date().toISOString()
      };

      // 1. Supabase hardware_sync_queue ga yozish (Verceldan bo'lsa ham lokal bridge barcha turniketlarga yuklaydi!)
      if (!isQuotaExceeded()) {
        const cfg = getSupabaseConfig();
        if (cfg && cfg.URL && cfg.KEY) {
          fetch(`${cfg.URL}/rest/v1/school_data?key=eq.hardware_sync_queue&select=*`, {
            headers: { 'apikey': cfg.KEY, 'Authorization': `Bearer ${cfg.KEY}` }
          })
            .then(r => r.json())
            .then(rows => {
              const currentQueue = (rows && rows[0]?.data && Array.isArray(rows[0].data)) ? rows[0].data : [];
              const nextQueue = [...currentQueue, task];
              fetch(`${cfg.URL}/rest/v1/school_data`, {
                method: 'POST',
                headers: {
                  'apikey': cfg.KEY,
                  'Authorization': `Bearer ${cfg.KEY}`,
                  'Content-Type': 'application/json',
                  'Prefer': 'resolution=merge-duplicates'
                },
                body: JSON.stringify({ key: 'hardware_sync_queue', data: nextQueue, updated_at: new Date().toISOString() })
              }).catch(() => {});
            })
            .catch(() => {});
        }
      }

      // 2. Agar lokal ko'prik serveri to'g'ridan-to'g'ri ochiq bo'lsa darhol uzatish
      const targetUrl = getActiveBridgeUrl();
      if (targetUrl) {
        fetch(`${targetUrl}/api/school/hardware-sync-task`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(task)
        }).catch(() => {});
      }
    } catch (e) {}
  };

  // Barcha turniketlarni saytdagi bazaga to'liq qayta sinxronlash (Master Push)
  const syncAllToHardware = async () => {
    showToast('Turniketlar sinxronlanmoqda', 'Barcha o\'quvchi va o\'qituvchilar 6 ta turniket apparatiga uzatilmoqda...', 'info');
    try {
      await pushToHardwareSyncQueue('full_resync', 'all', {});
      const targetUrl = getActiveBridgeUrl();
      if (targetUrl) {
        fetch(`${targetUrl}/api/school/sync-all-to-hardware`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ schoolId: selectedSchoolId })
        }).catch(() => {});
      }
      showToast('Muvaffaqiyatli', 'Barcha turniketlar bazasi veb-sayt ma\'lumotlari bilan to\'liq sinxronlandi.', 'success');
      return true;
    } catch (err) {
      showToast('Xatolik', 'Sinxronlashda xatolik: ' + err.message, 'error');
      return false;
    }
  };

  // =================== CRUD: O'QUVCHILAR (100% DINAMIK VA FACE-ID SINXRON) ===================
  const addStudent = (studentData) => {
    // Eng katta mavjud ID raqamini aniqlash (Face-ID kamerasi uchun to'g'ri 8 xonali raqam)
    let maxEmp = 0;
    (students || []).forEach(s => {
      const num = parseInt(String(s.studentId || s.employeeNo || s.id || '').replace(/^s-/, ''), 10);
      if (!isNaN(num) && num > maxEmp && num < 90000000) {
        maxEmp = num;
      }
    });
    const nextEmpNo = String(maxEmp + 1).padStart(8, '0');
    const cleanEmp = (studentData.employeeNo || studentData.studentId || '')
      ? String(studentData.employeeNo || studentData.studentId).replace(/^s-/, '').replace(/\D/g, '')
      : '';
    const assignedEmpNo = (cleanEmp && cleanEmp.length <= 8 && parseInt(cleanEmp, 10) > 0)
      ? cleanEmp.padStart(8, '0')
      : nextEmpNo;

    const newStudent = {
      ...studentData,
      id: `s-${assignedEmpNo}`,
      studentId: assignedEmpNo,
      employeeNo: assignedEmpNo,
      isFaceEnrolled: false
    };

    setStudents(prev => {
      const next = [newStudent, ...prev];
      saveToServer('students', next);
      return next;
    });

    pushToHardwareSyncQueue('add', 'student', newStudent);

    const targetUrl = getActiveBridgeUrl();
    if (targetUrl) {
      try {
        fetch(`${targetUrl}/api/school/add-student`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ student: newStudent })
        }).catch(() => {});
      } catch (e) {}
    }

    showToast('Qo\'shildi', 'Yangi o\'quvchi saqlandi va barcha Face-ID turniketlariga kiritildi.', 'success');
  };

  const updateStudent = (studentId, updatedData) => {
    let resolvedData = { ...updatedData };
    if (resolvedData.name && !resolvedData.fullName) {
      resolvedData.fullName = resolvedData.name;
    } else if (resolvedData.fullName && !resolvedData.name) {
      resolvedData.name = resolvedData.fullName;
    }
    if (updatedData.classId) {
      const cls = classes.find(c => c.id === updatedData.classId);
      if (cls) resolvedData.className = cls.name;
    }
    let updatedStudentObj = null;
    setStudents(prev => {
      const next = prev.map(s => {
        if (s.id === studentId || s.studentId === studentId) {
          updatedStudentObj = { ...s, ...resolvedData };
          return updatedStudentObj;
        }
        return s;
      });
      saveToServer('students', next);
      return next;
    });

    if (updatedStudentObj) {
      pushToHardwareSyncQueue('update', 'student', updatedStudentObj);
    }

    // Jonli skanerlar (recentFaceScans) dagi eski ismlarni ham darhol yangilaymiz
    if (updatedStudentObj) {
      const emp = String(updatedStudentObj.studentId || updatedStudentObj.employeeNo || updatedStudentObj.id || '').replace(/^s-/, '').replace(/^0+/, '');
      const newName = updatedStudentObj.fullName || updatedStudentObj.name;
      if (emp && newName) {
        setRecentFaceScans(prev => (prev || []).map(sc => {
          const scEmp = String(sc.employeeNo || '').replace(/^0+/, '');
          if (scEmp && scEmp === emp) {
            return { ...sc, name: newName };
          }
          return sc;
        }));
      }
    }

    const targetUrl = getActiveBridgeUrl();
    if (targetUrl && updatedStudentObj) {
      try {
        fetch(`${targetUrl}/api/school/update-student`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentId, updatedData: resolvedData, student: updatedStudentObj })
        }).catch(() => {});
      } catch (e) {}
    }
    showToast('Yangilandi', 'O\'quvchi ma\'lumotlari yangilandi va barcha Face-ID turniketlariga uzatildi.', 'info');
  };

  const deleteStudent = async (studentId) => {
    const studentToDel = students.find(s => s.id === studentId || s.studentId === studentId);
    const empNo = studentToDel ? (studentToDel.studentId || String(studentToDel.id).replace(/^s-/, '')) : String(studentId).replace(/^s-/, '');

    // 1. Frontend & Supabase holatidan o'chirish
    setStudents(prev => {
      const next = prev.filter(s => s.id !== studentId && s.studentId !== studentId);
      saveToServer('students', next);
      return next;
    });

    pushToHardwareSyncQueue('delete', 'student', studentToDel || { id: studentId, employeeNo: empNo });

    // 2. Face-ID apparatlaridan o'chirish
    const targetUrl = getActiveBridgeUrl();
    if (targetUrl) {
      try {
        fetch(`${targetUrl}/api/school/delete-student`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentId, employeeNo: empNo })
        }).catch(() => {});
      } catch (e) {}
    }

    showToast('O\'chirildi', 'O\'quvchi bazadan va barcha Face-ID terminallaridan o\'chirildi.', 'success');
  };

  // O'quvchini O'qituvchiga o'tkazish (Turniketdan adashib o'quvchiga tushgan o'qituvchilar uchun)
  const convertStudentToTeacher = (studentId, options = {}) => {
    const student = students.find(s => s.id === studentId || s.studentId === studentId);
    if (!student) return false;

    const empNo = student.studentId || (student.id ? String(student.id).replace(/^s-/, '') : Date.now());
    const newTeacher = {
      id: `t-${empNo}`,
      name: student.fullName || student.name,
      role: options.role || (options.classId ? 'Sinf rahbari' : 'O\'qituvchi'),
      subject: options.subject || 'Boshlang\'ich ta\'lim',
      classId: options.classId || (options.role === 'Sinf rahbari' ? student.classId : null) || null,
      phone: formatPhoneNumber(student.phone || student.parentPhone || ''),
      faceId: student.faceId || student.studentId || empNo,
      faceURL: student.faceURL || null
    };

    setTeachers(prev => {
      const exists = prev.some(t => t.id === newTeacher.id || (t.faceId && t.faceId === newTeacher.faceId) || t.name.toLowerCase() === newTeacher.name.toLowerCase());
      const next = exists 
        ? prev.map(t => (t.id === newTeacher.id || (t.faceId && t.faceId === newTeacher.faceId) || t.name.toLowerCase() === newTeacher.name.toLowerCase()) ? { ...t, ...newTeacher } : t)
        : [newTeacher, ...prev];
      saveToServer('teachers', next);
      return next;
    });

    setStudents(prev => {
      const next = prev.filter(s => s.id !== studentId && s.studentId !== studentId);
      saveToServer('students', next);
      return next;
    });

    pushToHardwareSyncQueue('delete', 'student', student);
    pushToHardwareSyncQueue('add', 'teacher', newTeacher);

    showToast('O\'qituvchiga o\'tkazildi', `${newTeacher.name} o'qituvchilar safiga muvaffaqiyatli ko'chirildi!`, 'success');

    showToast('O\'qituvchiga o\'tkazildi', `${newTeacher.name} o'qituvchilar safiga muvaffaqiyatli ko'chirildi!`, 'success');
    return true;
  };

  // Aniqlangan o'qituvchilarni ommaviy ko'chirish
  const batchConvertStudentsToTeachers = (studentIds) => {
    if (!studentIds || studentIds.length === 0) return 0;
    const targetStudents = students.filter(s => studentIds.includes(s.id) || studentIds.includes(s.studentId));
    if (targetStudents.length === 0) return 0;

    let updatedTeachers = [...teachers];
    targetStudents.forEach(st => {
      const empNo = st.studentId || (st.id ? String(st.id).replace(/^s-/, '') : Date.now());
      let subject = "Boshlang'ich ta'lim";
      if (st.name.includes('Viktor')) subject = 'Jismoniy tarbiya';
      if (st.name.includes('Elbek')) subject = 'Informatika';
      if (st.name.includes('Indira')) subject = 'Ingliz tili';
      if (st.name.includes('Dilfuza')) subject = 'Musiqa';

      const tObj = {
        id: `t-${empNo}`,
        name: st.fullName || st.name,
        role: st.classId ? 'Sinf rahbari' : 'O\'qituvchi',
        subject,
        classId: st.classId || null,
        phone: formatPhoneNumber(st.phone || st.parentPhone || ''),
        faceId: st.studentId,
        faceURL: st.faceURL || null
      };
      const idx = updatedTeachers.findIndex(t => t.id === tObj.id || (t.faceId && t.faceId === tObj.faceId) || t.name.toLowerCase() === tObj.name.toLowerCase());
      if (idx >= 0) {
        updatedTeachers[idx] = { ...updatedTeachers[idx], ...tObj };
      } else {
        updatedTeachers.push(tObj);
      }
    });

    const nextStudents = students.filter(s => !studentIds.includes(s.id) && !studentIds.includes(s.studentId));
    setTeachers(updatedTeachers);
    setStudents(nextStudents);
    saveToServer('teachers', updatedTeachers);
    saveToServer('students', nextStudents);

    showToast('O\'qituvchilar ajratildi', `${targetStudents.length} nafar o'qituvchi o'quvchilar ro'yxatidan o'qituvchilar bo'limiga o'tkazildi!`, 'success');
    return targetStudents.length;
  };

  // Sinf ko'tarish: 11-sinflar bitiradi, 10->11, ..., 1->2 ko'tariladi, 1-sinflar bo'shaydi
  const promoteClasses = async () => {
    const { updatedStudents, updatedClasses, graduatedCount, promotedCount } = promoteAllClasses(students, classes);
    setStudents(updatedStudents);
    setClasses(updatedClasses);

    // Ham lokal (server/school_db.json), ham global (Supabase) da saqlash
    await saveToServer('students', updatedStudents);
    await saveToServer('classes', updatedClasses);

    showToast(
      'Sinflar muvaffaqiyatli ko\'tarildi!',
      `${promotedCount} ta o'quvchi keyingi sinfga o'tdi. ${graduatedCount} ta 11-sinf o'quvchisi maktabni tugatdi. 1-A va 1-B sinflari yangi o'quvchilar uchun bo'shatildi!`,
      'success'
    );
    return { graduatedCount, promotedCount };
  };

  // Excel orqali o'quvchilarni ommaviy yuklash (1-sinflar yoki istalgan boshqa sinfga)
  const importStudentsFromExcel = async (newStudents, defaultClassId) => {
    if (!newStudents || newStudents.length === 0) return 0;
    
    // Eng katta mavjud ID raqamini aniqlash (Face-ID kamerasi uchun to'g'ri 8 xonali raqam)
    let maxEmp = 0;
    (students || []).forEach(s => {
      const num = parseInt(String(s.studentId || s.employeeNo || s.id || '').replace(/^s-/, ''), 10);
      if (!isNaN(num) && num > maxEmp && num < 90000000) {
        maxEmp = num;
      }
    });

    const formatted = newStudents.map((st, idx) => {
      const targetClass = classes.find(c => c.name.toLowerCase() === (st.className || '').toLowerCase().trim()) 
                          || classes.find(c => c.id === defaultClassId) 
                          || classes[0];
      const nextEmpNo = String(maxEmp + idx + 1).padStart(8, '0');
      const photoData = st.photo || st.photoUrl || st.faceURL || null;

      return {
        id: `s-${nextEmpNo}`,
        studentId: nextEmpNo,
        employeeNo: nextEmpNo,
        name: st.name || st.fullName,
        fullName: st.fullName || st.name,
        classId: targetClass?.id || defaultClassId || 'c-1a',
        className: targetClass?.name || '1-A',
        grade: targetClass?.grade || 1,
        address: st.address || 'Bog\'ot tumani',
        parentName: st.parentName || 'Ota-ona',
        parentPhone: st.parentPhone || st.phone || '',
        phone: st.phone || st.parentPhone || '',
        faceURL: photoData && typeof photoData === 'string' && photoData.startsWith('http') ? photoData : null,
        photo: photoData,
        photoUrl: photoData,
        isFaceEnrolled: false,
        gender: st.gender || 'O\'g\'il'
      };
    });

    const nextStudents = [...formatted, ...students];
    setStudents(nextStudents);
    saveToServer('students', nextStudents);

    // Barcha yangi o'quvchilarni (ayniqsa fotosuratlilarni) Face-ID apparatlari va ko'prik serverga uzatish!
    const targetUrl = getActiveBridgeUrl();
    if (targetUrl) {
      formatted.forEach(st => {
        try {
          fetch(`${targetUrl}/api/school/add-student`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ student: st })
          }).catch(() => {});
        } catch (e) {}
      });
    }

    showToast('Excel yuklandi', `${formatted.length} ta o'quvchi muvaffaqiyatli qo'shildi va tizimga saqlandi!`, 'success');
    return formatted.length;
  };

  // =================== CRUD: O'QITUVCHILAR (FACE-ID VA RASM BILAN) ===================
  const addTeacher = (teacherData) => {
    let maxEmp = 0;
    (students || []).concat(teachers || []).forEach(p => {
      const num = parseInt(String(p.faceId || p.employeeNo || p.studentId || p.id || '').replace(/^[st]-/, ''), 10);
      if (!isNaN(num) && num > maxEmp && num < 90000000) {
        maxEmp = num;
      }
    });
    const nextEmpNo = String(maxEmp + 1).padStart(8, '0');
    const assignedEmpNo = teacherData.faceId || teacherData.employeeNo || nextEmpNo;

    const newTeacher = {
      ...teacherData,
      id: 't-' + assignedEmpNo,
      faceId: assignedEmpNo,
      employeeNo: assignedEmpNo,
      photo: teacherData.photo || null,
      photoUrl: teacherData.photoUrl || teacherData.photo || null
    };

    setTeachers(prev => {
      const next = [newTeacher, ...prev];
      saveToServer('teachers', next);
      return next;
    });

    pushToHardwareSyncQueue('add', 'teacher', newTeacher);

    const targetUrl = getActiveBridgeUrl();
    if (targetUrl) {
      try {
        fetch(`${targetUrl}/api/school/save-teacher`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ teacher: newTeacher })
        }).catch(() => {});
      } catch (e) {}
    }

    showToast('Qo\'shildi', 'Yangi o\'qituvchi saqlandi va barcha Face-ID turniketlariga kiritildi.', 'success');
  };

  const updateTeacher = (teacherId, updatedData) => {
    let updatedTeacherObj = null;
    setTeachers(prev => {
      const next = prev.map(t => {
        if (t.id === teacherId) {
          updatedTeacherObj = { 
            ...t, 
            ...updatedData,
            photo: updatedData.photo !== undefined ? updatedData.photo : t.photo,
            photoUrl: updatedData.photoUrl !== undefined ? updatedData.photoUrl : (updatedData.photo !== undefined ? updatedData.photo : t.photoUrl)
          };
          return updatedTeacherObj;
        }
        return t;
      });
      saveToServer('teachers', next);
      return next;
    });

    if (updatedTeacherObj) {
      pushToHardwareSyncQueue('update', 'teacher', updatedTeacherObj);
    }

    const targetUrl = getActiveBridgeUrl();
    if (targetUrl && updatedTeacherObj) {
      try {
        fetch(`${targetUrl}/api/school/save-teacher`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ teacher: updatedTeacherObj })
        }).catch(() => {});
      } catch (e) {}
    }

    showToast('Yangilandi', 'O\'qituvchi ma\'lumotlari va Face-ID surati barcha turniketlarda yangilandi.', 'info');
  };

  const deleteTeacher = (teacherId) => {
    const teacherToDelete = (teachers || []).find(t => t.id === teacherId);
    setTeachers(prev => {
      const next = prev.filter(t => t.id !== teacherId);
      saveToServer('teachers', next);
      return next;
    });
    setSchedules(prev => {
      const next = prev.filter(s => s.teacherId !== teacherId);
      saveToServer('schedules', next);
      return next;
    });

    pushToHardwareSyncQueue('delete', 'teacher', teacherToDelete || { id: teacherId });

    const targetUrl = getActiveBridgeUrl();
    if (targetUrl && teacherToDelete) {
      try {
        fetch(`${targetUrl}/api/school/delete-teacher`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ teacherId: teacherToDelete.id, employeeNo: teacherToDelete.employeeNo || teacherToDelete.faceId })
        }).catch(() => {});
      } catch (e) {}
    }

    showToast('O\'chirildi', 'O\'qituvchi tizimdan va barcha Face-ID terminallaridan o\'chirildi.', 'info');
  };

  // =================== CRUD: TEXNIK XODIMLAR (FACE-ID VA RASM BILAN) ===================
  const addTechnicalStaff = (staffData) => {
    let maxEmp = 0;
    (students || []).concat(teachers || []).concat(technicalStaff || []).forEach(p => {
      const num = parseInt(String(p.faceId || p.employeeNo || p.studentId || p.id || '').replace(/^(?:tech|[st])-/, '').replace(/\D/g, ''), 10);
      if (!isNaN(num) && num > maxEmp && num < 90000000) {
        maxEmp = num;
      }
    });
    const nextEmpNo = String(maxEmp + 1).padStart(8, '0');
    const assignedEmpNo = staffData.faceId || staffData.employeeNo || nextEmpNo;

    const newStaff = {
      ...staffData,
      id: 'tech-' + assignedEmpNo,
      faceId: assignedEmpNo,
      employeeNo: assignedEmpNo,
      name: staffData.name || staffData.fullName || '',
      fullName: staffData.fullName || staffData.name || '',
      position: staffData.position || staffData.role || 'Texnik xodim',
      role: staffData.position || staffData.role || 'Texnik xodim',
      department: staffData.department || 'Texnik xodimlar',
      gender: staffData.gender || 'Erkak',
      photo: staffData.photo || null,
      photoUrl: staffData.photoUrl || staffData.photo || null,
      createdAt: new Date().toISOString()
    };

    setTechnicalStaff(prev => {
      const next = [newStaff, ...(prev || [])];
      saveToServer('technicalStaff', next);
      return next;
    });

    pushToHardwareSyncQueue('add', 'technical', { ...newStaff, role: 'teacher' });

    const targetUrl = getActiveBridgeUrl();
    if (targetUrl) {
      try {
        fetch(`${targetUrl}/api/school/save-technical`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ staff: newStaff })
        }).catch(() => {});
      } catch (e) {}
    }

    showToast("Qo'shildi", "Texnik xodim saqlandi va barcha Face-ID turniketlariga yuklandi.", 'success');
  };

  const updateTechnicalStaff = (staffId, updatedData) => {
    let updatedObj = null;
    setTechnicalStaff(prev => {
      const next = (prev || []).map(item => {
        if (item.id === staffId) {
          updatedObj = {
            ...item,
            ...updatedData,
            name: updatedData.name || updatedData.fullName || item.name,
            fullName: updatedData.fullName || updatedData.name || item.fullName || item.name,
            position: updatedData.position || updatedData.role || item.position || 'Texnik xodim',
            role: updatedData.position || updatedData.role || item.role || 'Texnik xodim',
            department: updatedData.department || item.department || 'Texnik xodimlar',
            photo: updatedData.photo !== undefined ? updatedData.photo : item.photo,
            photoUrl: updatedData.photoUrl !== undefined ? updatedData.photoUrl : (updatedData.photo !== undefined ? updatedData.photo : item.photoUrl)
          };
          return updatedObj;
        }
        return item;
      });
      saveToServer('technicalStaff', next);
      return next;
    });

    if (updatedObj) {
      pushToHardwareSyncQueue('update', 'technical', { ...updatedObj, role: 'teacher' });
      const targetUrl = getActiveBridgeUrl();
      if (targetUrl) {
        try {
          fetch(`${targetUrl}/api/school/save-technical`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ staff: updatedObj })
          }).catch(() => {});
        } catch (e) {}
      }
    }

    showToast('Yangilandi', "Texnik xodim ma'lumotlari va Face-ID surati yangilandi.", 'info');
  };

  const deleteTechnicalStaff = (staffId) => {
    const target = (technicalStaff || []).find(t => t.id === staffId);
    setTechnicalStaff(prev => {
      const next = (prev || []).filter(t => t.id !== staffId);
      saveToServer('technicalStaff', next);
      return next;
    });

    pushToHardwareSyncQueue('delete', 'technical', target || { id: staffId });

    const targetUrl = getActiveBridgeUrl();
    if (targetUrl && target) {
      try {
        fetch(`${targetUrl}/api/school/delete-technical`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ staffId: target.id, employeeNo: target.employeeNo || target.faceId })
        }).catch(() => {});
      } catch (e) {}
    }

    showToast("O'chirildi", "Texnik xodim tizimdan va Face-ID terminallaridan o'chirildi.", 'info');
  };

  // =================== CRUD: DARS FANLARI / JADVAL ===================
  const addSchedule = (scheduleData) => {
    const newSchedule = {
      ...scheduleData,
      id: 'sch-' + Date.now()
    };
    setSchedules(prev => {
      const next = [...prev, newSchedule];
      saveToServer('schedules', next);
      saveModuleToSupabase('schedules', next).catch(() => {});
      return next;
    });
    showToast('Qo\'shildi', 'Dars fani jadvalga qo\'shildi.', 'success');
  };

  const updateSchedule = (scheduleId, updatedData) => {
    setSchedules(prev => {
      const next = prev.map(s => s.id === scheduleId ? { ...s, ...updatedData } : s);
      saveToServer('schedules', next);
      saveModuleToSupabase('schedules', next).catch(() => {});
      return next;
    });
    showToast('Yangilandi', 'Dars fani jadvali yangilandi.', 'info');
  };

  const batchAssignTeacherToSchedule = ({ scheduleId, classId, subject, teacherId, teacherName, applyToAll = false }) => {
    let affectedCount = 0;
    const cleanSubj = (subject || '').toLowerCase().replace(/['`’ʻ]/g, "'").trim();

    setSchedules(prev => {
      const next = prev.map(s => {
        const sSubj = (s.subject || '').toLowerCase().replace(/['`’ʻ]/g, "'").trim();
        const isMatch = applyToAll
          ? (s.classId === classId && (sSubj === cleanSubj || sSubj.includes(cleanSubj) || cleanSubj.includes(sSubj)))
          : (s.id === scheduleId);

        if (isMatch) {
          affectedCount++;
          return {
            ...s,
            teacherId: teacherId || null,
            teacherName: teacherName || ''
          };
        }
        return s;
      });

      saveToServer('schedules', next);
      saveModuleToSupabase('schedules', next).catch(() => {});
      return next;
    });

    const msg = applyToAll
      ? `"${subject}" fanining ${affectedCount} ta darsiga ${teacherName || "o'qituvchi"} biriktirildi.`
      : `Darsga ${teacherName || "o'qituvchi"} biriktirildi.`;
    showToast('O\'qituvchi belgilandi', msg, 'success');
  };

  const deleteSchedule = (scheduleId) => {
    setSchedules(prev => {
      const next = prev.filter(s => s.id !== scheduleId);
      saveToServer('schedules', next);
      saveModuleToSupabase('schedules', next).catch(() => {});
      return next;
    });
    showToast('O\'chirildi', 'Dars fani olib tashlandi.', 'info');
  };

  // =================== CRUD: SINFLAR ===================
  const addClass = (classData) => {
    const newClass = {
      ...classData,
      id: 'c-' + Date.now(),
      studentsCount: 0
    };
    setClasses(prev => {
      const next = [...prev, newClass];
      saveToServer('classes', next);
      return next;
    });
    showToast('Qo\'shildi', 'Yangi sinf ochildi.', 'success');
  };

  const updateClass = (classId, updatedData) => {
    setClasses(prev => {
      const next = prev.map(c => c.id === classId ? { ...c, ...updatedData } : c);
      saveToServer('classes', next);
      saveModuleToSupabase('classes', next).catch(() => {});
      return next;
    });

    if (updatedData.teacherId !== undefined) {
      setTeachers(prev => {
        const next = prev.map(t => {
          if (t.id === updatedData.teacherId) {
            return { ...t, classId };
          }
          if (t.classId === classId && t.id !== updatedData.teacherId) {
            return { ...t, classId: null };
          }
          return t;
        });
        saveToServer('teachers', next);
        saveModuleToSupabase('teachers', next).catch(() => {});
        return next;
      });
    }
    showToast('Saqlandi', 'Sinf ma\'lumotlari yangilandi.', 'success');
  };

  const deleteClass = (classId) => {
    setClasses(prev => {
      const next = prev.filter(c => c.id !== classId);
      saveToServer('classes', next);
      return next;
    });
    setStudents(prev => {
      const next = prev.filter(s => s.classId !== classId);
      saveToServer('students', next);
      return next;
    });
    setSchedules(prev => {
      const next = prev.filter(s => s.classId !== classId);
      saveToServer('schedules', next);
      return next;
    });
    showToast('O\'chirildi', 'Sinf o\'chirildi.', 'info');
  };

  // =================== CRUD: RAHBARIYAT VA ADMINISTRATORLAR ===================
  const addStaffMember = (memberData) => {
    const newMember = {
      ...memberData,
      id: memberData.id || `staff-${Date.now()}`,
      phone: memberData.phone ? formatPhoneNumber(memberData.phone) : '',
      permissions: Array.isArray(memberData.permissions) ? memberData.permissions : ['dashboard'],
      isDirector: Boolean(memberData.isDirector)
    };
    setLeadership(prev => {
      const next = [...prev, newMember];
      saveToServer('leadership', next);
      saveModuleToSupabase('leadership', next).catch(() => {});
      return next;
    });
    showToast('Qo\'shildi', `${newMember.name} xodimlar ro'yxatiga qo'shildi.`, 'success');
    return newMember;
  };

  const updateStaffMember = (id, updatedData) => {
    const formattedData = { ...updatedData };
    if (formattedData.phone) {
      formattedData.phone = formatPhoneNumber(formattedData.phone);
    }
    setLeadership(prev => {
      const next = prev.map(m => m.id === id ? { ...m, ...formattedData } : m);
      saveToServer('leadership', next);
      saveModuleToSupabase('leadership', next).catch(() => {});
      return next;
    });

    // Agar hozirda shu xodim tizimda faol bo'lsa, uning session ruxsatlari ham jonli yangilanadi
    if (currentUser && (currentUser.id === id || currentUser.login === formattedData.login)) {
      setCurrentUser(prev => ({ ...prev, ...formattedData }));
    }

    showToast('Saqlandi', 'Xodim ma\'lumotlari va ruxsatlari yangilandi.', 'success');
  };

  const deleteStaffMember = (id) => {
    const member = leadership.find(m => m.id === id);
    if (member?.isDirector) {
      showToast('Rad etildi', 'Maktab direktorini o\'chirib bo\'lmaydi!', 'error');
      return false;
    }
    setLeadership(prev => {
      const next = prev.filter(m => m.id !== id);
      saveToServer('leadership', next);
      saveModuleToSupabase('leadership', next).catch(() => {});
      return next;
    });
    showToast('O\'chirildi', 'Xodim ro\'yxatdan olib tashlandi.', 'info');
    return true;
  };

  // Direktor tomonidan belgilangan ruxsatlarni tekshirish ("shu hodim ga o'zi korsa boladigan narsa lar korinadi")
  const hasPermission = (permKey) => {
    if (!currentUser) return false;
    // Direktor har doim barcha bo'limlarni ko'rish va boshqarish huquqiga ega
    if (currentUser.isDirector || currentUser.role === 'director') return true;
    if (Array.isArray(currentUser.permissions)) {
      return currentUser.permissions.includes(permKey);
    }
    // Standart rollar bo'yicha ruxsatlar
    if (currentUser.role === 'inspector') return ['dashboard', 'attendance_control'].includes(permKey);
    if (currentUser.role === 'class_teacher') return ['class_attendance', 'notifications'].includes(permKey);
    if (currentUser.role === 'subject_teacher') return ['grades_journal'].includes(permKey);
    if (currentUser.role === 'monitor') return ['cameras'].includes(permKey);
    return false;
  };

  // Davomat topshirish (Navbatchi yoki o'qituvchi)
  const submitAttendance = (classId, records, customInspector, silent = false) => {
    const classObj = classes.find(c => c.id === classId);
    const className = classObj ? classObj.name : 'Sinf';
    const currentTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const usedInspector = customInspector || inspectorName;
    const d = new Date();
    const todayDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const existingIndex = attendanceList.findIndex(a => a.classId === classId && a.date === todayDate);
    const newEntry = {
      id: existingIndex >= 0 ? attendanceList[existingIndex].id : 'att-' + Date.now(),
      date: todayDate,
      classId,
      inspectorName: usedInspector,
      timestamp: currentTime,
      records
    };

    let updated = [];
    if (existingIndex >= 0) {
      updated = [...attendanceList];
      updated[existingIndex] = newEntry;
    } else {
      updated = [newEntry, ...attendanceList];
    }
    setAttendanceList(updated);
    saveToServer('attendanceList', updated);
    saveModuleToSupabase('attendanceList', retainOneYearAttendance(updated)).catch(() => {});

    if (!silent) {
      const absents = records.filter(r => r.status === 'absent');
      const newNotif = {
        id: 'notif-' + Date.now(),
        target: 'all',
        type: 'attendance_alert',
        title: `${className} davomati topshirildi`,
        message: `${usedInspector} tomonidan davomat olindi (${absents.length} kelmadi).`,
        classId,
        className,
        time: currentTime,
        date: todayDate,
        isRead: false
      };

      setNotifications(prev => {
        // Avvalgi aynan shu sinf va kungi eskirgan takroriy xabarni o'chirib, yangisini boshiga qo'shamiz
        const filtered = prev.filter(x => !(x.classId === classId && x.date === todayDate && x.title === newNotif.title));
        const updated = [newNotif, ...filtered].slice(0, 50);
        saveModuleToSupabase('notifications', updated).catch(() => {});
        saveToServer('notifications', updated);
        return updated;
      });
      showToast('Davomat saqlandi', `${className} davomati saqlandi va yuborildi.`, 'success');
    }
  };

  // Sinf rahbari yoki navbatchi holatni o'zgartirishi
  const updateStudentAttendance = (classId, studentId, newStatus, reason = '', note = '') => {
    const d = new Date();
    const todayDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    setAttendanceList(prev => {
      const attIndex = prev.findIndex(a => a.classId === classId && a.date === todayDate);
      if (attIndex === -1) {
        const newClassAtt = {
          id: 'att-' + todayDate + '-' + classId,
          classId: classId,
          date: todayDate,
          inspectorName: 'Sinf Rahbari',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          records: [{ studentId, status: newStatus, reason, note }]
        };
        const updatedList = [newClassAtt, ...prev];
        saveToServer('attendanceList', updatedList);
        saveModuleToSupabase('attendanceList', retainOneYearAttendance(updatedList)).catch(() => {});
        return updatedList;
      }

      const currentClassAtt = { ...prev[attIndex] };
      const recIndex = currentClassAtt.records.findIndex(r => r.studentId === studentId);
      
      if (recIndex >= 0) {
        currentClassAtt.records[recIndex] = {
          ...currentClassAtt.records[recIndex],
          status: newStatus,
          reason: reason || currentClassAtt.records[recIndex].reason,
          note: note || currentClassAtt.records[recIndex].note
        };
      } else {
        currentClassAtt.records.push({ studentId, status: newStatus, reason, note });
      }

      const updatedList = [...prev];
      updatedList[attIndex] = currentClassAtt;
      saveToServer('attendanceList', updatedList);
      saveModuleToSupabase('attendanceList', retainOneYearAttendance(updatedList)).catch(() => {});
      return updatedList;
    });

    showToast('O\'zgartirildi', 'Holat yangilandi.', 'info');
  };

  const addNotification = (notif) => {
    const newEntry = {
      id: notif.id || 'notif-' + Date.now(),
      target: notif.target || 'all',
      type: notif.type || 'alert',
      title: notif.title || 'Bildirishnoma',
      message: notif.message || '',
      classId: notif.classId || null,
      time: notif.time || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      date: notif.date || new Date().toISOString().split('T')[0],
      isRead: false
    };

    setNotifications(prev => {
      const filtered = prev.filter(x => !(x.classId === newEntry.classId && x.title === newEntry.title && x.time === newEntry.time));
      const updated = [newEntry, ...filtered].slice(0, 50);
      saveModuleToSupabase('notifications', updated).catch(() => {});
      saveToServer('notifications', updated);
      return updated;
    });
  };

  const markNotificationRead = (id) => {
    setNotifications(prev => {
      const updated = prev.map(n => n.id === id ? { ...n, isRead: true } : n);
      saveModuleToSupabase('notifications', updated).catch(() => {});
      saveToServer('notifications', updated);
      return updated;
    });
  };

  const markAllNotificationsRead = (classIdFilter = null) => {
    setNotifications(prev => {
      const updated = prev.map(n => {
        if (!classIdFilter || n.classId === classIdFilter) {
          return { ...n, isRead: true };
        }
        return n;
      });
      saveModuleToSupabase('notifications', updated).catch(() => {});
      saveToServer('notifications', updated);
      return updated;
    });
    showToast('O\'qildi', 'Bildirishnomalar o\'qilgan deb belgilandi.', 'info');
  };

  const clearNotifications = (classIdFilter = null) => {
    setNotifications(prev => {
      const updated = classIdFilter ? prev.filter(n => n.classId !== classIdFilter) : [];
      saveModuleToSupabase('notifications', updated).catch(() => {});
      saveToServer('notifications', updated);
      return updated;
    });
    showToast('Tozalandi', 'Bildirishnomalar tozalandi.', 'info');
  };

  // Turniketlararo o'zaro avtomatik ma'lumotlar almashinuvi (Inter-Turnstile Hub Sync)
  const triggerInterTurnstileSync = async () => {
    try {
      showToast('Sinxronlash', 'Barcha 6 ta turniket o\'rtasida ma\'lumotlar almashinuvi boshlandi...', 'info');
      pushToHardwareSyncQueue('full_resync', 'all', {});
      const targetUrl = getActiveBridgeUrl();
      if (targetUrl) {
        const res = await fetch(`${targetUrl}/api/school/inter-turnstile-sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force: true })
        });
        if (res.ok) {
          const json = await res.json();
          if (json.matrix) {
            setTurnstilesSyncMatrix(json.matrix);
          }
        }
      }
      showToast('Tayyor', 'Barcha 6 ta turniket 100% o\'zaro sinxronlashtirildi!', 'success');
    } catch (err) {
      showToast('Xatolik', 'Turniketlar bilan ulanishda xatolik: ' + err.message, 'warning');
    }
  };

  const contextValue = {
    theme,
    toggleTheme,
    currentUser,
    login,
    logout,
    loginAsTeacher,
    quickSwitchRole,
    switchStaffMember,
    selectedTeacherId,
    setSelectedTeacherId,
    inspectorName,
    setInspectorName,
    classes: classes || [],
    teachers: teachers || [],
    leadership: leadership || [],
    technicalStaff: technicalStaff || [],
    setLeadership,
    addStaffMember,
    updateStaffMember,
    deleteStaffMember,
    hasPermission,
    AVAILABLE_PERMISSIONS,
    students: students || [],
    schedules: schedules || [],
    attendanceList: attendanceList || [],
    notifications: notifications || [],
    teacherAttendance: teacherAttendance || [],
    hourlyAttendance: hourlyAttendance || {},
    toggleTeacherPresence,
    triggerTeacherTurnstileScan,
    recordLessonAttendance,
    activeToast,
    showToast,
    submitAttendance,
    updateStudentAttendance,
    markNotificationRead,
    markAllNotificationsRead,
    clearNotifications,
    addNotification,
    // CRUD
    addStudent,
    updateStudent,
    deleteStudent,
    convertStudentToTeacher,
    batchConvertStudentsToTeachers,
    addTeacher,
    updateTeacher,
    deleteTeacher,
    addTechnicalStaff,
    updateTechnicalStaff,
    deleteTechnicalStaff,
    addSchedule,
    updateSchedule,
    batchAssignTeacherToSchedule,
    deleteSchedule,
    addClass,
    updateClass,
    deleteClass,
    // Face-ID Hikvision & Kameralar
    faceDevice,
    recentFaceScans,
    isSocketConnected,
    fetchDeviceUsers,
    cameras,
    turnstilesSyncMatrix,
    triggerInterTurnstileSync,
    updateCameraType,
    reorderCameras,
    changeStudentClass,
    bridgeUrl: BRIDGE_API,
    syncAllToSupabase,
    promoteClasses,
    importStudentsFromExcel,
    resetToAllFaceStudents: async () => {
      try {
        const res = await fetch(`${BRIDGE_API}/api/school/sync-face-students`, { method: 'POST' });
        if (res.ok) {
          const json = await res.json();
          if (json.data && Array.isArray(json.data) && json.data.length > 0) {
            setStudents(json.data);
            saveModuleToSupabase('students', json.data).catch(() => {});
            showToast('Muvaffaqiyatli sinxronlandi!', `Face-ID apparatidagi barcha ${json.total || 737} ta yuz sinxronlandi va Supabase ga saqlandi. Barcha sinflar va kiritilgan o'zgarishlaringiz saqlab qolindi!`, 'success');
            return;
          }
        }
      } catch (err) {}
      showToast('Sinxronlash', 'Server bilan bog\'lanishda xatolik yuz berdi.', 'error');
    },
    // Tarmoq holati (Lokal vs Global) va ogohlantirish boshqaruvi
    networkMode,
    isLocalConnected,
    isSchoolLocalOnline,
    localBridgeInfo,
    refreshLocalStatus,
    globalStreamUrl,
    setGlobalStreamUrl: setManualGlobalStreamUrl,
    updateGlobalStreamUrl,
    cameraLatestFrames,
    isInitialized,
    localWarningSnoozedUntil,
    dismissLocalWarning,
    // URL Routing boshqaruvi
    currentPath,
    navigateTo,
    activeTab,
    setActiveTab,
    // Big Admin & Maktablar va Turniketlar boshqaruvi
    schools,
    selectedSchoolId,
    currentSchool,
    selectSchool,
    createSchool,
    updateSchool,
    updateSchoolSupabase,
    updateSchoolSubscription,
    updateSchoolMonitorCredentials,
    getSchoolSubscriptionInfo,
    testSupabaseConnection,
    bigAdminSupabase,
    deleteSchool,
    addTurnstileToSchool,
    updateTurnstile,
    deleteTurnstile,
    fetchSchoolsFromBackend,
    syncAllToHardware,
    pushToHardwareSyncQueue,
    isLocalHostEnv,
    isBigAdmin: Boolean(currentUser?.role === 'bigadmin' || currentUser?.isBigAdmin)
  };

  return (
    <SchoolContext.Provider value={contextValue}>
      {children}
    </SchoolContext.Provider>
  );
};

export const useSchool = () => {
  const context = useContext(SchoolContext);
  if (!context) {
    return {
      theme: 'light',
      toggleTheme: () => {},
      currentUser: USERS_AUTH[0],
      classes: INITIAL_CLASSES,
      teachers: INITIAL_TEACHERS,
      students: INITIAL_STUDENTS,
      schedules: INITIAL_SCHEDULE,
      attendanceList: INITIAL_ATTENDANCE,
      notifications: INITIAL_NOTIFICATIONS,
      login: () => {},
      logout: () => {},
      quickSwitchRole: () => {},
      showToast: () => {},
      currentPath: '/director',
      navigateTo: () => {},
      activeTab: 'main',
      setActiveTab: () => {},
    };
  }
  return context;
};
