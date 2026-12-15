import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useSchool } from '../context/SchoolContext';
import { 
  Building, 
  Users, 
  UserCheck, 
  UserX, 
  AlertCircle, 
  Printer, 
  MapPin, 
  Phone, 
  Search,
  Check,
  Video,
  VideoOff,
  Play,
  Pause,
  Maximize2,
  X,
  ArrowDownRight,
  ArrowUpRight,
  RefreshCw,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Clock,
  LogIn,
  LogOut,
  PhoneCall,
  MessageSquare,
  Filter,
  Cloud,
  Calendar,
  History,
  Globe,
  Wifi,
  ExternalLink,
  Film,
  Rewind,
  FastForward,
  Camera,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Tv,
  Lock,
  Key,
  Save,
  ZoomIn,
  GraduationCap,
  Briefcase,
  BookOpen
} from 'lucide-react';
import CameraPlaybackView from './CameraPlaybackView';
import { StudentAvatar } from './StudentAvatar';
import { getStudentPhotoUrls } from '../utils/photoHelper';
import { formatPhoneNumber } from '../utils/phoneFormatter';

// Vaqtni kameraning o'zidagi asl soat bo'yicha to'g'ri ko'rsatish (O'zbekiston mahalliy vaqti)
const formatScanTime = (scan) => {
  if (!scan) return '--:--:--';
  if (scan.timeFormatted) {
    const m = String(scan.timeFormatted).match(/(\d{2}:\d{2}:\d{2})/);
    if (m && m[1]) return m[1];
    return scan.timeFormatted;
  }
  if (scan.timestamp) {
    // Agar faqat UTC timestamp bo'lsa, uni Toshkent (GMT+5) vaqtiga o'giramiz
    try {
      const d = new Date(scan.timestamp);
      if (!isNaN(d.getTime())) {
        return d.toLocaleTimeString('uz-UZ', { hour12: false, timeZone: 'Asia/Tashkent' });
      }
    } catch (e) {}
    const m = String(scan.timestamp).match(/T(\d{2}:\d{2}:\d{2})/);
    if (m && m[1]) return m[1];
  }
  return '--:--:--';
};

// Ishlamay qolgan (o'chgan) tunnellar keshi - brauzerda takroriy xatolar va so'rovlarni oldini olish uchun
const deadTunnelsSet = new Set();
const isDeadTunnel = (url) => {
  if (!url || typeof url !== 'string') return true;
  for (const dead of deadTunnelsSet) {
    if (url.includes(dead)) return true;
  }
  return false;
};

// Alohida, har bir kamerani silliq va navbat bilan (staggered) yangilovchi komponent
const CameraCard = ({ cam, bridgeUrl, livePlaying, onEnlarge, onPlayback, updateCameraType, recentFaceScans, index, onMoveLeft, onMoveRight, effectiveBaseUrl: passedEffectiveBaseUrl }) => {
  const isEntry = cam.type === 'in';
  const { isLocalConnected, isSchoolLocalOnline, cameraLatestFrames, students, teachers } = useSchool();
  const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const isLocalHostPage = typeof window !== 'undefined' && !isHttpsPage && (
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname.startsWith('192.168.') ||
    window.location.hostname.startsWith('10.')
  );
  const isDirectLocal = Boolean(!isHttpsPage && (isLocalConnected || isLocalHostPage));

  // Kadr formati tekshiruvi (xom IP yoki noto'g'ri string brauzerda ERR_NAME_NOT_RESOLVED chaqirmasligi uchun)
  const isValidFrameSrc = (src) => {
    if (!src || typeof src !== 'string') return false;
    return src.startsWith('data:image/') || src.startsWith('http://') || src.startsWith('https://') || src.startsWith('/');
  };

  // Bulutdagi oxirgi kadr (faqat Supabase da haqiqiy mavjud bo'lsa, hech qanday eski soxta rasmlarsiz)
  const rawCloudFrame = cameraLatestFrames?.[cam.ip];
  const hasRealCloudFrame = Boolean(rawCloudFrame && isValidFrameSrc(rawCloudFrame));
  const cloudFrame = hasRealCloudFrame ? rawCloudFrame : null;

  // HTTPS sahifada Mixed Content (http://) so'rovlarini qat'iy bloklash
  const getSafeRemoteBase = (url) => {
    if (!url || typeof url !== 'string') return null;
    const clean = url.trim().replace(/\/+$/, '');
    if (!clean.startsWith(isHttpsPage ? 'https://' : 'http')) return null;
    if (isDeadTunnel(clean)) return null;
    return clean;
  };

  // Tarmoq ulanish turiga qarab rasm manzilini aniqlash:
  // 1. Lokal maktab tarmog'ida (HTTP) bo'lsa: bridgeUrl (http://localhost:5001 yoki lokal IP)
  // 2. Global / HTTPS (Vercel) tarmog'ida bo'lsa: faqat HTTPS Cloudflare tunnel
  const streamBaseUrl = isDirectLocal
    ? (bridgeUrl && bridgeUrl.startsWith('http') && !bridgeUrl.includes('trycloudflare.com') ? bridgeUrl : 'http://localhost:5001')
    : (getSafeRemoteBase(passedEffectiveBaseUrl) || getSafeRemoteBase(bridgeUrl));
  const effectiveBaseUrl = isDirectLocal
    ? (passedEffectiveBaseUrl && passedEffectiveBaseUrl.startsWith('http') && !passedEffectiveBaseUrl.includes('trycloudflare.com') ? passedEffectiveBaseUrl : 'http://localhost:5001')
    : (getSafeRemoteBase(passedEffectiveBaseUrl) || getSafeRemoteBase(bridgeUrl) || '');

  const [frameSrc, setFrameSrc] = useState(cloudFrame);
  const [isStreamingLive, setIsStreamingLive] = useState(false);
  const [hasError, setHasError] = useState(false);
  const failCountRef = useRef(0);
  const lastScan = cam.lastEvent || (recentFaceScans || []).find(s => s.cameraIp === cam.ip || s.cameraId === cam.id);

  // Oxirgi skanerlangan shaxsning rasmiy to'liq ismini bazadan aniqlash
  const matchedPerson = useMemo(() => {
    if (!lastScan) return null;
    const emp = String(lastScan.employeeNo || '').replace(/^s-/, '').replace(/^0+/, '');
    const scanName = (lastScan.name || '').toLowerCase().trim();
    if (emp) {
      const st = (students || []).find(s => {
        const sEmp = String(s.studentId || s.employeeNo || s.id || '').replace(/^s-/, '').replace(/^0+/, '');
        return sEmp && sEmp === emp;
      });
      if (st) return st;
      const tc = (teachers || []).find(t => {
        const tEmp = String(t.faceId || t.id || '').replace(/^t-/, '').replace(/^0+/, '');
        return tEmp && tEmp === emp;
      });
      if (tc) return tc;
    }
    if (scanName) {
      const st = (students || []).find(s => (s.fullName || s.name || '').toLowerCase().trim() === scanName);
      if (st) return st;
      const tc = (teachers || []).find(t => (t.name || '').toLowerCase().trim() === scanName);
      if (tc) return tc;
    }
    return null;
  }, [lastScan, students, teachers]);

  const displayName = matchedPerson ? (matchedPerson.fullName || matchedPerson.name) : (lastScan?.name || '');

  // Bulutdagi oxirgi kadr kelganda yangilab turish (oflayn yoki zaxira rejimida)
  useEffect(() => {
    if (cloudFrame && !isStreamingLive) {
      setFrameSrc(cloudFrame);
      setHasError(false);
    }
  }, [cloudFrame, isStreamingLive]);

  useEffect(() => {
    // Agar jonli efir pauza qilingan bo'lsa
    if (!livePlaying) {
      setIsStreamingLive(false);
      return;
    }

    // Jonli oqim olish (Lokal tarmoq yoki Global Cloudflare Tunnel orqali)
    if (streamBaseUrl && (isDirectLocal || isSchoolLocalOnline)) {
      let isMounted = true;
      let timer = null;
      let hadValidFrame = Boolean(cloudFrame);

      const loadNext = () => {
        if (!isMounted || !streamBaseUrl) return;
        const cleanBase = streamBaseUrl.replace(/\/+$/, '');
        const nextUrl = `${cleanBase}/api/camera/snapshot/${cam.ip}?t=${Date.now()}`;
        const img = new Image();
        let settled = false;
        // Past internetda rasm yuklanishi cho'zilsa 15 soniyada yumshoq qayta urinish (ekranni o'chirmasdan!)
        const loadTimeout = setTimeout(() => {
          if (settled || !isMounted) return;
          settled = true;
          img.onload = null;
          img.onerror = null;
          failCountRef.current += 1;
          const retryDelay = Math.min(8000, 2500 + failCountRef.current * 1000);
          timer = setTimeout(loadNext, retryDelay);
        }, 15000);

        img.onload = () => {
          if (settled) return;
          settled = true;
          clearTimeout(loadTimeout);
          img.onload = null;
          img.onerror = null;
          if (!isMounted) return;
          // Dummy 1x1 qora piksel tekshiruvi: faol kameradan kelgan haqiqiy rasm eni > 20px bo'ladi
          if (img.naturalWidth > 20) {
            failCountRef.current = 0;
            hadValidFrame = true;
            setFrameSrc(nextUrl);
            setIsStreamingLive(true);
            setHasError(false);
            // Lokal rejimda har 1.5s, past/global internetda har 3.5s yangilanadi (tarmoqni bo'g'masdan uzluksiz ishlaydi)
            timer = setTimeout(loadNext, isDirectLocal ? 1500 : 3500);
          } else {
            // Kamera vaqtincha yangilanmoqda (1x1 dummy) — avvalgi kadrni saqlab turamiz, darhol ULANMAGAN qilmaymiz!
            failCountRef.current += 1;
            if (failCountRef.current >= 8 && !hadValidFrame) {
              setIsStreamingLive(false);
              setHasError(true);
            }
            timer = setTimeout(loadNext, 3500);
          }
        };
        img.onerror = () => {
          if (settled) return;
          settled = true;
          clearTimeout(loadTimeout);
          img.onload = null;
          img.onerror = null;
          if (!isMounted) return;
          failCountRef.current += 1;
          // Past internet / qisqa Wi-Fi uzilishida hech qachon butunlay to'xtab qolmaymiz — oxirgi kadrni ushlab turib qayta ulanaveramiz!
          if (failCountRef.current >= 8 && !hadValidFrame) {
            setIsStreamingLive(false);
            setHasError(true);
          }
          const retryDelay = Math.min(8000, 2500 + failCountRef.current * 1000);
          timer = setTimeout(loadNext, retryDelay);
        };
        img.src = nextUrl;
      };

      const initTimer = setTimeout(loadNext, (index % 6) * 150);
      return () => {
        isMounted = false;
        clearTimeout(initTimer);
        if (timer) clearTimeout(timer);
      };
    } else {
      setIsStreamingLive(false);
      if (cloudFrame) {
        setFrameSrc(cloudFrame);
        setHasError(false);
      }
    }
  }, [cam.ip, livePlaying, index, isDirectLocal, streamBaseUrl, cloudFrame, isSchoolLocalOnline]);

  return (
    <div className="bg-slate-50 dark:bg-slate-800/70 rounded-xl border border-slate-200 dark:border-slate-700/80 overflow-hidden flex flex-col transition-all hover:border-blue-400 hover:shadow-md">
      {/* Kamera Sarlavhasi va Sozlamasi */}
      <div className="p-2.5 bg-white dark:bg-slate-800/90 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-1.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${cam.online ? 'bg-emerald-500 animate-ping' : 'bg-slate-400'}`}></span>
            <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
              {cam.name}
            </span>
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
            IP: {cam.ip} • 8000/80
          </div>
        </div>

        {/* Yo'nalishni tanlash (Kirish <-> Chiqish) */}
        <div className="flex items-center gap-1 shrink-0">
          <select
            value={cam.type}
            onChange={(e) => updateCameraType(cam.id, e.target.value)}
            title="Turniket yo'nalishini belgilash"
            className={`text-[10px] font-bold px-1.5 py-0.5 rounded cursor-pointer border transition-colors outline-none ${
              isEntry
                ? 'bg-emerald-50 dark:bg-emerald-950/80 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-400'
                : 'bg-rose-50 dark:bg-rose-950/80 border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-400'
            }`}
          >
            <option value="in">🟢 KIRISH</option>
            <option value="out">🔴 CHIQISH</option>
          </select>

          {onMoveLeft && (
            <button
              onClick={(e) => { e.stopPropagation(); onMoveLeft(); }}
              className="px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-700 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 text-[11px] font-black transition-colors"
              title="Kamerani chapga siljitish"
            >
              ◀
            </button>
          )}
          {onMoveRight && (
            <button
              onClick={(e) => { e.stopPropagation(); onMoveRight(); }}
              className="px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-700 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 text-[11px] font-black transition-colors"
              title="Kamerani o'ngga siljitish"
            >
              ▶
            </button>
          )}

          {onPlayback && (
            <button
              onClick={(e) => { e.stopPropagation(); onPlayback(cam); }}
              className="p-1 hover:bg-purple-100 dark:hover:bg-purple-900/60 rounded text-purple-600 dark:text-purple-400 transition-colors"
              title="Kamerani ortga qaytarish (Playback)"
            >
              <Film className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            onClick={() => onEnlarge(cam)}
            className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
            title="Katta ekranda ko'rish"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Jonli Video Oyna */}
      <div 
        className="relative aspect-video bg-slate-900 flex items-center justify-center overflow-hidden cursor-pointer group"
        onClick={() => onEnlarge(cam)}
      >
        {!hasError && (frameSrc || cloudFrame) ? (
          <img
            src={frameSrc || cloudFrame}
            alt={cam.name}
            className="w-full h-full object-cover transition-transform group-hover:scale-105 duration-300"
            onError={() => {
              setHasError(true);
              setFrameSrc(null);
            }}
          />
        ) : (
          <div className="flex flex-col items-center justify-center p-3 text-center select-none space-y-2">
            <div className="w-11 h-11 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center text-slate-500 shadow-inner">
              <VideoOff className="w-5 h-5 text-rose-500" />
            </div>
            <div>
              <span className="text-xs font-bold text-slate-200 block">{cam.name}</span>
              <span className="text-[10px] text-rose-400 font-mono mt-0.5 block">
                IP: {cam.ip} • Aloqa yo'q (Ulanmagan)
              </span>
            </div>
          </div>
        )}

        {/* Jonli Efir Belgisi (Live Badge) */}
        <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-black/80 backdrop-blur-md text-[10px] font-bold text-white border border-white/10 shadow-sm">
          <span className={`w-1.5 h-1.5 rounded-full ${
            isStreamingLive 
              ? 'bg-emerald-400 animate-pulse' 
              : 'bg-rose-500'
          }`}></span>
          <span>
            {isStreamingLive 
              ? (isDirectLocal ? 'LIVE (LOKAL)' : 'JONLI (TUNNEL)') 
              : 'ULANMAGAN'}
          </span>
        </div>

        {/* Yo'nalish overlay */}
        <div className={`absolute top-2 right-2 px-1.5 py-0.5 rounded text-[10px] font-black text-white ${
          isEntry ? 'bg-emerald-600/90' : 'bg-rose-600/90'
        }`}>
          {isEntry ? 'KIRISH' : 'CHIQISH'}
        </div>

        {/* Hoverda kattalashtirish belgisi */}
        <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white gap-1.5 text-xs font-bold">
          <Maximize2 className="w-4 h-4" />
          Kattalashtirish
        </div>
      </div>

      {/* Oxirgi o'tgan shaxs (Real-Time Face Scan) */}
      <div className="p-2 bg-white dark:bg-slate-800/90 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
        {lastScan ? (
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-700 shrink-0 border border-slate-200 dark:border-slate-600 relative">
              <CameraLastScanThumb lastScan={lastScan} effectiveBaseUrl={effectiveBaseUrl} />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-slate-900 dark:text-white truncate">
                {displayName}
              </div>
              <div className="text-[9px] text-slate-500 dark:text-slate-400 flex items-center gap-1 font-mono">
                <span className={isEntry ? 'text-emerald-600 font-bold' : 'text-rose-600 font-bold'}>
                  {formatScanTime(lastScan)}
                </span>
                <span>• #{lastScan.employeeNo}</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-[10px] text-slate-400 dark:text-slate-500 italic py-1 flex items-center gap-1">
            <ShieldCheck className="w-3 h-3 text-slate-400" />
            Yangi o'tishlar kutilmoqda...
          </div>
        )}

        <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
          isEntry ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400' : 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400'
        }`}>
          {isEntry ? '↓ Kirish' : '↑ Chiqish'}
        </span>
      </div>


    </div>
  );
};

// Kamera ostidagi oxirgi o'tgan shaxs surati
const CameraLastScanThumb = ({ lastScan, effectiveBaseUrl }) => {
  const { students, teachers } = useSchool();
  const [hasError, setHasError] = useState(false);
  const [useFallback, setUseFallback] = useState(false);
  const { primaryUrl, fallbackUrl } = getStudentPhotoUrls(lastScan, effectiveBaseUrl, students, teachers);

  useEffect(() => {
    setHasError(false);
    setUseFallback(false);
  }, [lastScan?.employeeNo, lastScan?.serialNo, primaryUrl, fallbackUrl]);

  const currentSrc = useFallback ? fallbackUrl : primaryUrl;

  const handleError = () => {
    if (!useFallback && fallbackUrl && fallbackUrl !== primaryUrl) {
      setUseFallback(true);
    } else {
      setHasError(true);
    }
  };

  if (hasError || !currentSrc) {
    return (
      <div className="w-full h-full bg-gradient-to-br from-purple-500 to-indigo-600 text-white font-bold text-[10px] flex items-center justify-center">
        {(lastScan?.name || 'O').charAt(0).toUpperCase()}
      </div>
    );
  }

  return (
    <img
      src={currentSrc}
      alt={lastScan?.name || ''}
      className="w-full h-full object-cover"
      onError={handleError}
    />
  );
};

// Turniket kamerasi nomini aniqlash (Turniket 1, Turniket 2, Turniket 6, ...)
const getCameraLabel = (scan, cameras) => {
  if (!scan) return 'Turniket';
  if (scan.cameraName) return scan.cameraName;
  const found = (cameras || []).find(c => c.ip === scan.cameraIp || c.id === scan.cameraId);
  if (found?.name) return found.name;
  if (scan.cameraIp) {
    const lastOctet = scan.cameraIp.split('.').pop();
    return `Turniket .${lastOctet}`;
  }
  return scan.direction === 'in' ? 'Kirish Turniketi' : 'Chiqish Turniketi';
};

// O'quvchining sinfini aniqlash
const getStudentClass = (scan, students, classes) => {
  if (!scan) return '';
  const sEmp = String(scan.employeeNo || '').replace(/^0+/, '');
  const sName = (scan.name || '').toLowerCase().trim();
  const st = (students || []).find(s => {
    const emp = String(s.employeeNo || s.id || '').replace(/^0+/, '');
    if (sEmp && emp && sEmp === emp) return true;
    const name = (s.fullName || s.name || '').toLowerCase().trim();
    return sName && name && (sName === name || sName.includes(name) || name.includes(sName));
  });
  if (st?.className) return st.className;
  if (st?.classId) {
    const cl = (classes || []).find(c => c.id === st.classId);
    if (cl?.name) return cl.name;
  }
  return '';
};

// Katta modal uchun yuqori sifatli rasm
const ArchiveDetailPhoto = ({ scan, effectiveBaseUrl }) => {
  const { students, teachers } = useSchool();
  const [hasError, setHasError] = useState(false);
  const [useFallback, setUseFallback] = useState(false);
  const { primaryUrl, fallbackUrl } = getStudentPhotoUrls(scan, effectiveBaseUrl, students, teachers);

  useEffect(() => {
    setHasError(false);
    setUseFallback(false);
  }, [scan?.id, scan?.employeeNo, primaryUrl, fallbackUrl]);

  const currentSrc = useFallback ? fallbackUrl : primaryUrl;

  const handleError = () => {
    if (!useFallback && fallbackUrl && fallbackUrl !== primaryUrl) {
      setUseFallback(true);
    } else {
      setHasError(true);
    }
  };

  if (hasError || !currentSrc) {
    return (
      <div className="w-full h-full bg-gradient-to-br from-purple-600 via-indigo-600 to-purple-800 text-white font-black text-4xl flex items-center justify-center">
        {(scan?.name || 'O').charAt(0).toUpperCase()}
      </div>
    );
  }

  return (
    <img
      src={currentSrc}
      alt={scan?.name || ''}
      className="w-full h-full object-cover"
      onError={handleError}
    />
  );
};

// Arxivdagi kadr va o'tish kartasi (Barcha kameralar ko'rsatiladi va bosganda kattalashadi)
const ArchiveCard = ({ scan, effectiveBaseUrl, cameras, onSelect }) => {
  const { students, teachers } = useSchool();
  const [hasError, setHasError] = useState(false);
  const [useFallback, setUseFallback] = useState(false);
  const { primaryUrl, fallbackUrl } = getStudentPhotoUrls(scan, effectiveBaseUrl, students, teachers);

  useEffect(() => {
    setHasError(false);
    setUseFallback(false);
  }, [scan?.id, scan?.employeeNo, primaryUrl, fallbackUrl]);

  const currentSrc = useFallback ? fallbackUrl : primaryUrl;

  const handleError = () => {
    if (!useFallback && fallbackUrl && fallbackUrl !== primaryUrl) {
      setUseFallback(true);
    } else {
      setHasError(true);
    }
  };

  const cameraName = getCameraLabel(scan, cameras);
  const isEntry = scan.direction === 'in';

  return (
    <div 
      onClick={() => onSelect && onSelect(scan)}
      className="group relative bg-slate-50 dark:bg-slate-800/70 p-2 rounded-2xl border border-slate-200 dark:border-slate-700/80 text-center space-y-1.5 hover:border-purple-500 hover:shadow-lg dark:hover:border-purple-400 cursor-pointer transition-all duration-200 hover:-translate-y-1 select-none flex flex-col justify-between"
      title={`${scan.name} • ${cameraName} • ${formatScanTime(scan)} (Batafsil ko'rish uchun bosing)`}
    >
      <div>
        {/* Rasm va hoverda kattalashtirish belgisi */}
        <div className="w-14 h-14 sm:w-16 sm:h-16 mx-auto rounded-xl overflow-hidden bg-slate-200 dark:bg-slate-700 relative shadow-xs group-hover:ring-2 ring-purple-500/60 transition-all">
          {currentSrc && !hasError ? (
            <img
              src={currentSrc}
              alt={scan.name}
              className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-300"
              loading="lazy"
              onError={handleError}
            />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-purple-500 to-indigo-600 text-white font-black text-sm flex items-center justify-center">
              {(scan.name || 'O').charAt(0).toUpperCase()}
            </div>
          )}
          {/* Hover overlay: Kattalashtirish ko'zi */}
          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity text-white backdrop-blur-[1px]">
            <Eye className="w-4 h-4 drop-shadow" />
          </div>
        </div>

        {/* O'quvchi ismi */}
        <div className="text-[10.5px] font-bold text-slate-800 dark:text-slate-100 truncate mt-1 leading-tight" title={scan.name}>
          {scan.name}
        </div>

        {/* 📷 Qaysi kameradan o'tgani (Turniket 1, Turniket 2...) */}
        <div className="mt-1 flex items-center justify-center gap-1 text-[9px] font-bold text-purple-700 dark:text-purple-300 bg-purple-100/70 dark:bg-purple-950/70 border border-purple-200 dark:border-purple-800/70 rounded-md px-1.5 py-0.5 truncate">
          <Camera className="w-2.5 h-2.5 text-purple-600 dark:text-purple-400 shrink-0" />
          <span className="truncate">{cameraName}</span>
        </div>
      </div>

      {/* Vaqt va Kirish/Chiqish belgisi */}
      <div className="pt-1 border-t border-slate-100 dark:border-slate-700/50 flex items-center justify-between gap-1 text-[9px]">
        <span className="font-mono font-bold text-slate-500 dark:text-slate-400">
          {formatScanTime(scan)}
        </span>
        <span className={`font-black px-1.5 py-0.2 rounded text-[8.5px] ${
          isEntry 
            ? 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border border-emerald-300/40' 
            : 'bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300 border border-rose-300/40'
        }`}>
          {isEntry ? '↓ Kirish' : '↑ Chiqish'}
        </span>
      </div>
    </div>
  );
};

export const DirectorDashboard = () => {
  const {
    classes,
    students,
    teachers,
    teacherAttendance,
    toggleTeacherPresence,
    attendanceList, 
    cameras, 
    updateCameraType, 
    reorderCameras, 
    bridgeUrl, 
    recentFaceScans, 
    faceDevice, 
    isLocalConnected, 
    isSchoolLocalOnline, 
    cameraLatestFrames, 
    globalStreamUrl, 
    setGlobalStreamUrl,
    currentSchool,
    schools,
    selectedSchoolId,
    updateSchoolMonitorCredentials
  } = useSchool();
  const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const isLocalHost = typeof window !== 'undefined' && !isHttpsPage && (
    window.location.hostname === 'localhost' || 
    window.location.hostname === '127.0.0.1' || 
    window.location.hostname.startsWith('192.168.') || 
    window.location.hostname.startsWith('10.')
  );
  const effectiveBaseUrl = (!isHttpsPage && isLocalConnected)
    ? (bridgeUrl && bridgeUrl.startsWith('http') ? bridgeUrl : 'http://localhost:5001')
    : (globalStreamUrl && globalStreamUrl.startsWith(isHttpsPage ? 'https://' : 'http') && !isDeadTunnel(globalStreamUrl)
        ? globalStreamUrl
        : (bridgeUrl && bridgeUrl.startsWith(isHttpsPage ? 'https://' : 'http') && !isDeadTunnel(bridgeUrl) ? bridgeUrl : ''));
  const [selectedClass, setSelectedClass] = useState('all');
  const [cameraFilter, setCameraFilter] = useState('all'); // 'all', 'in', 'out'
  const [cameraMode, setCameraMode] = useState('live'); // 'live' yoki 'playback'
  const [playbackCamIp, setPlaybackCamIp] = useState(null);
  const [livePlaying, setLivePlaying] = useState(true);
  const [activeModalCam, setActiveModalCam] = useState(null);
  const [selectedScanDetail, setSelectedScanDetail] = useState(null);
  const [isAllArchiveModalOpen, setIsAllArchiveModalOpen] = useState(false);

  // Foye monitori (Katta Tablo) login va parolini almashtirish holati
  const [showMonitorModal, setShowMonitorModal] = useState(false);
  const [monitorLoginForm, setMonitorLoginForm] = useState('');
  const [monitorPasswordForm, setMonitorPasswordForm] = useState('');
  const [showMonitorPassword, setShowMonitorPassword] = useState(false);
  const [isSavingMonitor, setIsSavingMonitor] = useState(false);

  const activeSchool = currentSchool || (schools || []).find(s => s.id === selectedSchoolId) || (schools || [])[0];

  const handleOpenMonitorModal = () => {
    const s = activeSchool;
    const currentLogin = s?.monitorLogin || (s?.id === 'sch-1' ? 'monitor' : `monitor_${s?.id || '1'}`);
    const currentPass = s?.monitorPassword || '123';
    setMonitorLoginForm(currentLogin);
    setMonitorPasswordForm(currentPass);
    setShowMonitorPassword(false);
    setShowMonitorModal(true);
  };

  const handleSaveMonitor = async (e) => {
    if (e) e.preventDefault();
    if (!monitorLoginForm.trim() || !monitorPasswordForm.trim()) return;
    setIsSavingMonitor(true);
    const targetId = activeSchool?.id || selectedSchoolId || 'sch-1';
    await updateSchoolMonitorCredentials(targetId, {
      monitorLogin: monitorLoginForm.trim(),
      monitorPassword: monitorPasswordForm.trim()
    });
    setIsSavingMonitor(false);
    setShowMonitorModal(false);
  };
  const [archiveSearch, setArchiveSearch] = useState('');
  const [archiveCameraFilter, setArchiveCameraFilter] = useState('all');
  const [archiveDirectionFilter, setArchiveDirectionFilter] = useState('all');
  const [archivePage, setArchivePage] = useState(1);
  const ARCHIVE_PER_PAGE = 36;

  const handleMoveCamera = (cameraId, direction) => {
    const list = [...(cameras || [])];
    const currentIndex = list.findIndex(c => c.id === cameraId);
    if (currentIndex < 0) return;
    const targetIndex = currentIndex + direction;
    if (targetIndex < 0 || targetIndex >= list.length) return;
    const temp = list[currentIndex];
    list[currentIndex] = list[targetIndex];
    list[targetIndex] = temp;
    if (reorderCameras) reorderCameras(list);
  };

  // 📅 Tanlangan sana (Dastlab bugungi kun - O'zbekiston mahalliy vaqti bilan)
  const getTodayDateStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const todayStr = useMemo(() => getTodayDateStr(), []);
  const [selectedDate, setSelectedDate] = useState(() => getTodayDateStr());
  const [showGlobalSettings, setShowGlobalSettings] = useState(false);
  const [tempGlobalUrl, setTempGlobalUrl] = useState(() => globalStreamUrl || '');

  useEffect(() => {
    if (globalStreamUrl) setTempGlobalUrl(globalStreamUrl);
  }, [globalStreamUrl]);

  // Bugungi davomatni saralash: 'entered' (kirganlar) | 'absent' (kirmaganlar) | 'exited' (chiqqanlar) | 'all' (barchasi)
  // Asosiy davomat ko'rinishi: 'students' (o'quvchilar) | 'teachers' (o'qituvchilar)
  const [mainAttendanceType, setMainAttendanceType] = useState('students');

  // O'qituvchilar davomati bo'limi filtrlari
  const [teacherAttendanceTab, setTeacherAttendanceTab] = useState('entered');
  const [teacherSearch, setTeacherSearch] = useState('');
  const [selectedTeacherSubject, setSelectedTeacherSubject] = useState('all');
  const [teacherVisibleCount, setTeacherVisibleCount] = useState(50);

  const [attendanceTab, setAttendanceTab] = useState('entered');
  const [studentSearch, setStudentSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(50);

  // Tanlangan sana (selectedDate) bo'yicha davomat yozuvlari
  const selectedDateRecords = useMemo(() => {
    return (attendanceList || [])
      .filter(att => att.date === selectedDate)
      .flatMap(att => 
        (att.records || []).map(r => ({ ...r, classId: att.classId, inspector: att.inspectorName, date: att.date }))
      );
  }, [attendanceList, selectedDate]);

  // Tanlangan sana (selectedDate) bo'yicha Face-ID o'tishlari
  const selectedDateScans = useMemo(() => {
    return (recentFaceScans || []).filter(s => {
      if (!s.timestamp) return true;
      return String(s.timestamp).startsWith(selectedDate);
    });
  }, [recentFaceScans, selectedDate]);

  // Barcha arxiv modali uchun filtrlangan ro'yxat
  const filteredArchiveScans = useMemo(() => {
    let list = [...selectedDateScans];
    if (archiveSearch.trim()) {
      const q = archiveSearch.toLowerCase().trim();
      list = list.filter(s => 
        (s.name && s.name.toLowerCase().includes(q)) ||
        (s.employeeNo && String(s.employeeNo).includes(q))
      );
    }
    if (archiveCameraFilter !== 'all') {
      list = list.filter(s => s.cameraIp === archiveCameraFilter || s.cameraId === archiveCameraFilter);
    }
    if (archiveDirectionFilter !== 'all') {
      list = list.filter(s => s.direction === archiveDirectionFilter);
    }
    return list;
  }, [selectedDateScans, archiveSearch, archiveCameraFilter, archiveDirectionFilter]);

  const totalArchivePages = Math.max(1, Math.ceil(filteredArchiveScans.length / ARCHIVE_PER_PAGE));
  const paginatedArchiveScans = useMemo(() => {
    const start = (archivePage - 1) * ARCHIVE_PER_PAGE;
    return filteredArchiveScans.slice(start, start + ARCHIVE_PER_PAGE);
  }, [filteredArchiveScans, archivePage]);

  // Modal ichida o'tishlarni oldinga/orqaga almashtirish
  const selectedScanIndex = useMemo(() => {
    if (!selectedScanDetail) return -1;
    return selectedDateScans.findIndex(s => s.id === selectedScanDetail.id || (s.employeeNo === selectedScanDetail.employeeNo && s.timeFormatted === selectedScanDetail.timeFormatted));
  }, [selectedScanDetail, selectedDateScans]);

  const handleNavigateScan = (delta) => {
    if (selectedScanIndex < 0) return;
    const nextIdx = selectedScanIndex + delta;
    if (nextIdx >= 0 && nextIdx < selectedDateScans.length) {
      setSelectedScanDetail(selectedDateScans[nextIdx]);
    }
  };

  // Barcha faol (1-11 sinf) o'quvchilarining tanlangan sana bo'yicha aniq holati (Bitiruvchilarsiz)
  const enrichedStudents = useMemo(() => {
    return (students || [])
      .filter(s => s.status !== 'graduated' && s.classId !== 'graduated')
      .map(student => {
        const normId = String(student.studentId || student.faceId || student.id || '').replace(/^s-/, '').replace(/^0+/, '');
        
        // Face-ID o'tishlaridan qidirish (shu sanadagi)
        const scans = selectedDateScans.filter(s => {
          const sEmp = String(s.employeeNo || '').replace(/^0+/, '');
          const sName = (s.name || '').toLowerCase().trim();
          const stName = (student.fullName || student.name || '').toLowerCase().trim();
          return (sEmp && sEmp === normId) || (sName && stName && (sName === stName || sName.includes(stName) || stName.includes(sName)));
        });

        const sortedScans = [...scans].sort((a, b) => String(a.timestamp || a.timeFormatted || '').localeCompare(String(b.timestamp || b.timeFormatted || '')));
        const inScans = sortedScans.filter(s => s.direction === 'in');
        const outScans = sortedScans.filter(s => s.direction === 'out');
        const firstInScan = inScans[0] || sortedScans[0];
        const lastScan = sortedScans[sortedScans.length - 1];

        // O'qituvchi / navbatchi kiritgan davomat yozuvi (shu sanadagi)
        const attRecord = selectedDateRecords.find(r => r.studentId === student.id || r.studentId === student.studentId);

        // Turniketdan o'tgan bo'lsa (har qanday kamera) YOKI davomatda bor deb belgilangan bo'lsa:
        const hasAnyScan = scans.length > 0;
        let hasEntered = hasAnyScan || !!firstInScan || (attRecord && (attRecord.status === 'present' || attRecord.status === 'exited' || attRecord.inTime));
        
        // Chiqib ketgan holati:
        let hasExited = hasEntered && (
          (lastScan && lastScan.direction === 'out') ||
          (attRecord && attRecord.status === 'exited' && !inScans.some(s => s.timestamp > (outScans[0]?.timestamp || 0)))
        );
        let isInside = hasEntered && !hasExited;

        let entryTime = (firstInScan ? formatScanTime(firstInScan) : null) || 
                          (scans[scans.length - 1] ? formatScanTime(scans[scans.length - 1]) : null) || 
                          attRecord?.inTime || null;
        let exitTime = hasExited ? (formatScanTime(lastScan) || attRecord?.outTime) : null;
        let gateName = firstInScan?.cameraName || lastScan?.cameraName || (attRecord?.inspector ? `Qayd: ${attRecord.inspector}` : 'Turniket');

        const cl = (classes || []).find(c => c.id === student.classId);

        return {
          ...student,
          className: cl?.name || 'Sinf biriktirilmagan',
          grade: cl?.grade || 1,
          hasEntered,
          isInside,
          hasExited,
          entryTime: entryTime || (hasEntered ? '08:00' : null),
          exitTime,
          gateName,
          lastScan,
          attRecord,
          statusType: hasEntered ? (hasExited ? 'exited' : 'inside') : 'absent'
        };
      })
      .sort((a, b) => {
        const getWeight = (st) => {
          const cId = String(st.classId || '').trim();
          const cName = String(st.className || '').trim();
          let m = cId.match(/^c-(\d+)([a-zа-я])?/i) || cName.match(/^(\d+)\s*[-_ ]?\s*([a-zа-я])?/i);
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
  }, [students, selectedDateScans, selectedDateRecords, classes, selectedDate, todayStr]);

  // Sinf filtri bo'yicha KPI hisoblash
  const scopedStudents = useMemo(() => {
    return (!selectedClass || selectedClass === 'all') 
      ? enrichedStudents 
      : enrichedStudents.filter(s => s.classId === selectedClass);
  }, [enrichedStudents, selectedClass]);

  const enteredStudents = useMemo(() => scopedStudents.filter(s => s.hasEntered), [scopedStudents]);
  const insideStudents = useMemo(() => scopedStudents.filter(s => s.isInside), [scopedStudents]);
  const exitedStudents = useMemo(() => scopedStudents.filter(s => s.hasExited), [scopedStudents]);
  const absentStudents = useMemo(() => scopedStudents.filter(s => !s.hasEntered), [scopedStudents]);

  const totalCount = scopedStudents.length || 1;
  const enteredPercent = Math.round((enteredStudents.length / totalCount) * 100);
  const absentPercent = Math.round((absentStudents.length / totalCount) * 100);

  // Tanlangan tab va filtrlar bo'yicha ko'rsatiladigan o'quvchilar
  const displayedStudents = useMemo(() => {
    let list = enrichedStudents;
    if (attendanceTab === 'entered') list = enteredStudents;
    else if (attendanceTab === 'absent') list = absentStudents;
    else if (attendanceTab === 'exited') list = exitedStudents;

    if ((selectedClass && selectedClass !== 'all')) {
      list = list.filter(s => s.classId === selectedClass);
    }

    if (studentSearch.trim()) {
      const q = studentSearch.toLowerCase().trim();
      list = list.filter(s => 
        (s.fullName || s.name || '').toLowerCase().includes(q) ||
        String(s.studentId || '').includes(q) ||
        (s.parentName || '').toLowerCase().includes(q) ||
        (s.parentPhone || '').includes(q)
      );
    }

    return list;
  }, [enrichedStudents, enteredStudents, absentStudents, exitedStudents, attendanceTab, selectedClass, studentSearch]);


  // Tanlangan sana bo'yicha barcha o'qituvchilarning aniq holati
  const enrichedTeachers = useMemo(() => {
    return (teachers || []).map(teacher => {
      const normId = String(teacher.faceId || teacher.employeeNo || teacher.id || '')
        .replace(/^[st]-/, '')
        .replace(/^0+/, '');

      // Face-ID o'tishlaridan qidirish (shu sanadagi)
      const scans = (selectedDateScans || []).filter(s => {
        const sEmp = String(s.employeeNo || s.employee_no || '').replace(/^[st]-/, '').replace(/^0+/, '');
        const sName = (s.name || '').toLowerCase().trim();
        const tName = (teacher.fullName || teacher.name || '').toLowerCase().trim();
        return (sEmp && normId && (sEmp === normId || sEmp.endsWith(normId) || normId.endsWith(sEmp))) || 
               (sName && tName && (sName === tName || sName.includes(tName) || tName.includes(sName)));
      });

      const inScans = scans.filter(s => s.direction === 'in');
      const outScans = scans.filter(s => s.direction === 'out');
      const firstInScan = inScans[inScans.length - 1] || inScans[0];
      const lastScan = scans[0];

      // teacherAttendance dan yozuvni topish
      const tRecord = (teacherAttendance || []).find(t => 
        t.teacherId === teacher.id && (t.date === selectedDate || !t.date)
      );

      const hasAnyScan = scans.length > 0;
      const hasEntered = hasAnyScan || !!firstInScan || (tRecord && (tRecord.status === 'present' || tRecord.inTime));
      
      const hasExited = hasEntered && (
        (lastScan && lastScan.direction === 'out') ||
        (tRecord && (tRecord.lastDirection === 'out' || (tRecord.status === 'absent' && tRecord.inTime)))
      );
      const isInside = hasEntered && !hasExited;

      const entryTime = (firstInScan ? formatScanTime(firstInScan) : null) || 
                        (scans[scans.length - 1] ? formatScanTime(scans[scans.length - 1]) : null) || 
                        tRecord?.inTime || 
                        (hasEntered ? '08:00' : null);
      const exitTime = hasExited ? (formatScanTime(lastScan) || tRecord?.outTime) : null;
      const gateName = firstInScan?.cameraName || lastScan?.cameraName || (tRecord?.inTime ? 'Qayd etilgan' : 'Turniket');

      const cl = (classes || []).find(c => c.id === teacher.classId);

      return {
        ...teacher,
        className: cl?.name || null,
        hasEntered,
        isInside,
        hasExited,
        entryTime,
        exitTime,
        gateName,
        lastScan,
        tRecord,
        statusType: hasEntered ? (hasExited ? 'exited' : 'inside') : 'absent'
      };
    });
  }, [teachers, selectedDateScans, teacherAttendance, selectedDate, classes]);

  const enteredTeachers = useMemo(() => enrichedTeachers.filter(t => t.hasEntered), [enrichedTeachers]);
  const insideTeachers = useMemo(() => enrichedTeachers.filter(t => t.isInside), [enrichedTeachers]);
  const exitedTeachers = useMemo(() => enrichedTeachers.filter(t => t.hasExited), [enrichedTeachers]);
  const absentTeachers = useMemo(() => enrichedTeachers.filter(t => !t.hasEntered), [enrichedTeachers]);

  const totalTeachersCount = enrichedTeachers.length || 1;
  const enteredTeachersPercent = Math.round((enteredTeachers.length / totalTeachersCount) * 100);
  const absentTeachersPercent = Math.round((absentTeachers.length / totalTeachersCount) * 100);

  const teacherSubjects = useMemo(() => {
    const set = new Set();
    (teachers || []).forEach(t => {
      if (t.subject) set.add(t.subject.trim());
    });
    return Array.from(set);
  }, [teachers]);

  const displayedTeachers = useMemo(() => {
    let list = enrichedTeachers;
    if (teacherAttendanceTab === 'entered') list = enteredTeachers;
    else if (teacherAttendanceTab === 'absent') list = absentTeachers;
    else if (teacherAttendanceTab === 'exited') list = exitedTeachers;

    if (selectedTeacherSubject !== 'all') {
      list = list.filter(t => t.subject === selectedTeacherSubject);
    }

    if (teacherSearch.trim()) {
      const q = teacherSearch.toLowerCase().trim();
      list = list.filter(t => 
        (t.fullName || t.name || '').toLowerCase().includes(q) ||
        (t.subject || '').toLowerCase().includes(q) ||
        (t.phone || '').includes(q) ||
        String(t.employeeNo || t.faceId || t.id || '').includes(q)
      );
    }

    return list;
  }, [enrichedTeachers, enteredTeachers, absentTeachers, exitedTeachers, teacherAttendanceTab, selectedTeacherSubject, teacherSearch]);

  const gradesList = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

  return (
    <div className="w-full space-y-3">
      
      {/* Sarlavha, Avto-sinxronizatsiya va Chop etish */}
      <div className="bg-white dark:bg-slate-900 rounded-xl p-3 sm:p-4 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 transition-colors">
        <div>
          <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <span>Direktor Monitoring Markazi</span>
            <span className="text-xs px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-950/80 text-blue-700 dark:text-blue-300 font-normal">
              737 ta o'quvchi
            </span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Bugungi jonli Face-ID va sinflar kesimidagi umumiy davomat nazorati
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* Avtomatik bulutga saqlash holati */}
          <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-400 text-xs font-medium" title="Barcha o'zgarishlar va davomat avtomatik Supabase bulut bazasida saqlanadi">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
            <span>Bulutda avto-saqlanmoqda</span>
          </div>

          <button
            onClick={handleOpenMonitorModal}
            className="px-3 py-1.5 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-xs font-bold rounded-lg flex items-center gap-1.5 transition-all shadow-xs"
            title="Foye monitori (Katta tablo) login va parolini o'zgartirish"
          >
            <Tv className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>Foye Monitori Kirish</span>
          </button>

          <button
            onClick={() => window.print()}
            className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-all shadow-xs"
          >
            <Printer className="w-3.5 h-3.5" />
            Chop etish
          </button>
        </div>
      </div>

      {/* 📅 KUN BO'YICHA DAVOMAT TANLASH VA FILTRLASH PANELI */}
      <div className="bg-white dark:bg-slate-900 rounded-xl p-3 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5 transition-colors shadow-xs">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-blue-50 dark:bg-blue-950/60 rounded-lg text-blue-600 dark:text-blue-400">
            <Calendar className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span>Davomat Sanasi:</span>
              <span className="text-xs px-2 py-0.5 rounded-md bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 font-extrabold">
                {selectedDate}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Qaysi kunda nechta va aynan kimlar maktabga kelganini to'liq ko'rish
            </p>
          </div>
        </div>

        {/* Faqat 2 ta element: Bugungi kunga qaytish va Boshqa sana kalendari */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setSelectedDate(todayStr)}
            className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 shadow-xs ${
              selectedDate === todayStr
                ? 'bg-blue-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
            title="Bugungi jonli kun davomatiga qaytish"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Bugungi kunga qaytish</span>
          </button>

          {/* Kalendar orqali istalgan sanani tanlash */}
          <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 shadow-xs">
            <Calendar className="w-3.5 h-3.5 text-blue-500" />
            <span className="text-xs text-slate-600 dark:text-slate-300 font-bold">Boshqa sana:</span>
            <input
              type="date"
              value={selectedDate}
              max={todayStr}
              onChange={(e) => {
                const v = e.target.value;
                if (v) setSelectedDate(v > todayStr ? todayStr : v);
              }}
              className="text-xs bg-transparent text-slate-900 dark:text-slate-100 outline-none font-bold cursor-pointer"
            />
          </div>
        </div>
      </div>

      {/* 4 ta Interaktiv Jonli KPI Blok (Ustiga bosib to'g'ridan-to'g'ri ro'yxatni ko'rish mumkin) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
        
        {/* 1. Maktabga kirganlar */}
        <div 
          onClick={() => setAttendanceTab('entered')}
          className={`p-3 rounded-xl border cursor-pointer transition-all ${
            attendanceTab === 'entered'
              ? 'bg-emerald-50/80 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-700 shadow-sm ring-2 ring-emerald-500/20'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-emerald-300'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs text-slate-600 dark:text-slate-400 font-semibold flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
              Maktabga Kirgan
            </span>
            <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="mt-2 text-xl sm:text-2xl font-black text-emerald-600 dark:text-emerald-400">
            {enteredStudents.length} <span className="text-xs font-medium text-slate-400">({enteredPercent}%)</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
            {insideStudents.length} ichkarida • {exitedStudents.length} chiqdi
          </div>
        </div>

        {/* 2. Umuman kirmaganlar */}
        <div 
          onClick={() => setAttendanceTab('absent')}
          className={`p-3 rounded-xl border cursor-pointer transition-all ${
            attendanceTab === 'absent'
              ? 'bg-rose-50/80 dark:bg-rose-950/40 border-rose-400 dark:border-rose-700 shadow-sm ring-2 ring-rose-500/20'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-rose-300'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs text-rose-700 dark:text-rose-400 font-bold flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-rose-500"></span>
              Umuman Kirmagan
            </span>
            <UserX className="w-4 h-4 text-rose-600 dark:text-rose-400" />
          </div>
          <div className="mt-2 text-xl sm:text-2xl font-black text-rose-600 dark:text-rose-400">
            {absentStudents.length} <span className="text-xs font-medium text-slate-400">({absentPercent}%)</span>
          </div>
          <div className="text-[11px] text-rose-600/80 dark:text-rose-400/80 mt-0.5 truncate">
            O'tish qayd etilmadi
          </div>
        </div>

        {/* 3. Chiqib ketganlar */}
        <div 
          onClick={() => setAttendanceTab('exited')}
          className={`p-3 rounded-xl border cursor-pointer transition-all ${
            attendanceTab === 'exited'
              ? 'bg-amber-50/80 dark:bg-amber-950/40 border-amber-400 dark:border-amber-700 shadow-sm ring-2 ring-amber-500/20'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs text-amber-700 dark:text-amber-400 font-semibold flex items-center gap-1">
              <LogOut className="w-3.5 h-3.5 text-amber-500" />
              Chiqib Ketgan
            </span>
            <span className="text-[10px] font-bold px-1.5 py-0.2 bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 rounded">
              Turniket
            </span>
          </div>
          <div className="mt-2 text-xl sm:text-2xl font-black text-amber-600 dark:text-amber-400">
            {exitedStudents.length} <span className="text-xs font-medium text-slate-400">nafar</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
            Chiqish turniketidan o'tgan
          </div>
        </div>

        {/* 4. Jami o'quvchilar */}
        <div 
          onClick={() => setAttendanceTab('all')}
          className={`p-3 rounded-xl border cursor-pointer transition-all ${
            attendanceTab === 'all'
              ? 'bg-blue-50/80 dark:bg-blue-950/40 border-blue-400 dark:border-blue-700 shadow-sm ring-2 ring-blue-500/20'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-blue-300'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs text-slate-600 dark:text-slate-400 font-semibold flex items-center gap-1">
              <Users className="w-3.5 h-3.5 text-blue-500" />
              Jami O'quvchilar
            </span>
            <Building className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          </div>
          <div className="mt-2 text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
            {scopedStudents.length} <span className="text-xs font-medium text-slate-400">nafar</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
            {(!selectedClass || selectedClass === 'all') ? '1 - 11 sinflar bo\'yicha' : `${(classes.find(c => c.id === selectedClass)?.name || '')} sinfi bo'yicha`}
          </div>
        </div>

      </div>

      {/* 📹 6 TA JONLI TURNIKET KAMERALARI (3 KIRISH / 3 CHIQISH) */}
      <div className="bg-white dark:bg-slate-900 rounded-xl p-3 sm:p-4 border border-slate-200 dark:border-slate-800 space-y-3 transition-colors shadow-xs">
        
        {/* Sarlavha, Filtrlar va Jonli boshqaruv */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <div className="p-1.5 bg-blue-50 dark:bg-blue-950/60 rounded-lg text-blue-600 dark:text-blue-400">
              <Video className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                  Turniket Kameralari (6 ta Jonli Efir)
                </h2>
                <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-800/60">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                  LIVE ONLAYN
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                3 ta Kirish va 3 ta Chiqish turniketlarining to'g'ridan-to'g'ri jonli video tasviri
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Rejim tanlash: Jonli Efir vs Arxiv & Qaytarish (Playback) */}
            <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700 shadow-xs">
              <button
                onClick={() => setCameraMode('live')}
                className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all flex items-center gap-1.5 ${
                  cameraMode === 'live'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-emerald-300 animate-pulse"></span>
                <span>Jonli Efir</span>
              </button>
              <button
                onClick={() => setCameraMode('playback')}
                className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all flex items-center gap-1.5 ${
                  cameraMode === 'playback'
                    ? 'bg-purple-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-purple-600'
                }`}
              >
                <Film className="w-3.5 h-3.5" />
                <span>Arxiv & Qaytarish (Playback)</span>
              </button>
            </div>

            {cameraMode === 'live' && (
              <>
                {/* Filtrlar: Barchasi, Kirish, Chiqish */}
                <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                  <button
                    onClick={() => setCameraFilter('all')}
                    className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all ${
                      cameraFilter === 'all'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                    }`}
                  >
                    Barchasi (6)
                  </button>
                  <button
                    onClick={() => setCameraFilter('in')}
                    className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all flex items-center gap-1 ${
                      cameraFilter === 'in'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-emerald-600'
                    }`}
                  >
                    <ArrowDownRight className="w-3 h-3" />
                    Kirish (3)
                  </button>
                  <button
                    onClick={() => setCameraFilter('out')}
                    className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all flex items-center gap-1 ${
                      cameraFilter === 'out'
                        ? 'bg-rose-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-rose-600'
                    }`}
                  >
                    <ArrowUpRight className="w-3 h-3" />
                    Chiqish (3)
                  </button>
                </div>

                {/* Play / Pause & Refresh */}
                <button
                  onClick={() => setLivePlaying(!livePlaying)}
                  className={`p-1.5 rounded-lg text-xs font-bold border flex items-center gap-1 transition-all ${
                    livePlaying
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400'
                      : 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-400'
                  }`}
                  title={livePlaying ? 'Jonli efirni to\'xtatib turish' : 'Efirni davom ettirish'}
                >
                  {livePlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span className="hidden sm:inline text-[11px]">{livePlaying ? 'Jonli' : 'To\'xtatilgan'}</span>
                </button>
              </>
            )}

            {/* Global Stream Sozlash Tugmasi */}
            <button
              onClick={() => setShowGlobalSettings(!showGlobalSettings)}
              className={`p-1.5 rounded-lg text-xs font-bold border flex items-center gap-1 transition-all ${
                globalStreamUrl 
                  ? 'bg-purple-50 dark:bg-purple-950/50 border-purple-300 text-purple-700 dark:text-purple-300' 
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
              }`}
              title="Vercel va tashqi Wi-Fi uchun global video serverini sozlash"
            >
              <Globe className="w-3.5 h-3.5 text-blue-500" />
              <span className="text-[11px] hidden sm:inline">Global Stream</span>
            </button>
          </div>
        </div>

        {/* Global Video Stream sozlama qutisi (Vercel va boshqa Wi-Fi tarmoqlari uchun) */}
        {showGlobalSettings && (
          <div className="p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/50 space-y-2 text-xs">
            <div className="flex items-center justify-between font-bold text-blue-900 dark:text-blue-300">
              <span className="flex items-center gap-1.5">
                <Globe className="w-4 h-4 text-blue-600" />
                Global Video Efir Sozlamasi (Vercel & Tashqi Wi-Fi uchun)
              </span>
              <button onClick={() => setShowGlobalSettings(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Siz maktab Wi-Fi tarmog'idan tashqarida bo'lganingizda (masalan, Vercel yoki mobil internetda) 6 ta kamerani to'liq video ko'rish uchun maktab kompyuteridagi bepul <b>Cloudflare Tunnel</b> havolasini kiritishingiz mumkin. Agar tunnel o'chsa yoki kiritilmasa, tizim avtomatik <b>Supabase Jonli Ko'prigi (Cloud Relay)</b> orqali kameralarni jonli yangilab ko'rsatadi.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={tempGlobalUrl}
                onChange={(e) => setTempGlobalUrl(e.target.value)}
                placeholder="Masalan: https://maktab-cams.trycloudflare.com yoki http://IP:5001"
                className="flex-1 text-xs px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none font-mono"
              />
              <button
                onClick={() => {
                  setGlobalStreamUrl(tempGlobalUrl);
                  setShowGlobalSettings(false);
                }}
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg text-xs shrink-0"
              >
                Saqlash
              </button>
              {globalStreamUrl && (
                <button
                  onClick={() => {
                    setGlobalStreamUrl('');
                    setTempGlobalUrl('');
                    setShowGlobalSettings(false);
                  }}
                  className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg text-xs shrink-0"
                  title="Tunnelni o'chirish va to'g'ridan-to'g'ri Supabase jonli ko'prigidan foydalanish"
                >
                  O'chirish (Bulut Ko'prigi)
                </button>
              )}
            </div>
          </div>
        )}

        {/* REJIMGA MOS KO'RINISHLAR: PLAYBACK YOKI JONLI EFIR */}
        {cameraMode === 'playback' ? (
          <CameraPlaybackView
            cameras={cameras}
            effectiveBaseUrl={effectiveBaseUrl}
            initialDate={selectedDate}
            initialCameraIp={playbackCamIp}
            allScans={selectedDateScans}
            onSwitchToLive={() => setCameraMode('live')}
          />
        ) : (
          <>
            {/* Kameralar paneli (Grid) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {(cameras || []).filter(c => cameraFilter === 'all' || c.type === cameraFilter).map((cam, idx) => (
                <CameraCard
                  key={cam.id}
                  cam={cam}
                  index={idx}
                  bridgeUrl={effectiveBaseUrl}
                  effectiveBaseUrl={effectiveBaseUrl}
                  livePlaying={livePlaying}
                  onEnlarge={(c) => setActiveModalCam(c)}
                  onPlayback={(c) => {
                    setPlaybackCamIp(c.ip);
                    setCameraMode('playback');
                  }}
                  updateCameraType={updateCameraType}
                  recentFaceScans={selectedDateScans}
                  onMoveLeft={(() => {
                    const cIdx = (cameras || []).findIndex(x => x.id === cam.id);
                    return cIdx > 0 ? () => handleMoveCamera(cam.id, -1) : null;
                  })()}
                  onMoveRight={(() => {
                    const cIdx = (cameras || []).findIndex(x => x.id === cam.id);
                    return cIdx >= 0 && cIdx < (cameras || []).length - 1 ? () => handleMoveCamera(cam.id, 1) : null;
                  })()}
                />
              ))}
            </div>

            {/* 🎞️ OXIRGI 7 KUNLIK KADRLAR VA O'TISHLAR ARXIVI */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                  <History className="w-4 h-4 text-purple-600" />
                  <span>{selectedDate} Sanasidagi Kadrlar va O'tishlar Arxivi ({selectedDateScans.length} ta qayd)</span>
                </div>
                
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setArchiveSearch('');
                      setArchiveCameraFilter('all');
                      setArchiveDirectionFilter('all');
                      setArchivePage(1);
                      setIsAllArchiveModalOpen(true);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer hover:shadow-md"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Barchasini ko'rish ({selectedDateScans.length} ta qayd)</span>
                    <ExternalLink className="w-3 h-3 opacity-80" />
                  </button>
                </div>
              </div>

              {selectedDateScans.length === 0 ? (
                <div className="py-4 text-center rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/60 text-xs text-slate-400">
                  Bu sanada saqlangan kadrlar yoki turniket o'tishlari mavjud emas. Yuqoridagi sanalardan birini tanlab ko'ring.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
                    {selectedDateScans.slice(0, 18).map((scan, sIdx) => (
                      <ArchiveCard
                        key={scan.id || `${scan.serialNo || ''}-${scan.employeeNo || ''}-${scan.timeFormatted || sIdx}`}
                        scan={scan}
                        effectiveBaseUrl={effectiveBaseUrl}
                        cameras={cameras}
                        onSelect={(s) => setSelectedScanDetail(s)}
                      />
                    ))}
                  </div>

                  {selectedDateScans.length > 18 && (
                    <div className="pt-1 text-center">
                      <button
                        onClick={() => {
                          setArchiveSearch('');
                          setArchiveCameraFilter('all');
                          setArchiveDirectionFilter('all');
                          setArchivePage(1);
                          setIsAllArchiveModalOpen(true);
                        }}
                        className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-purple-50 hover:bg-purple-100 dark:bg-purple-950/40 dark:hover:bg-purple-900/50 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 text-xs font-bold transition-all flex items-center justify-center gap-2 mx-auto shadow-2xs cursor-pointer"
                      >
                        <History className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                        <span>Qolgan barcha {selectedDateScans.length - 18} ta o'tish kadrlari ro'yxatini ochish ({selectedDateScans.length} ta qayd)</span>
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* Kamera Katta Ekranda Modali */}
      {activeModalCam && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6">
          <div className="bg-slate-900 rounded-2xl border border-slate-700 max-w-4xl w-full overflow-hidden shadow-2xl space-y-0">
            <div className="p-3 bg-slate-800 flex items-center justify-between border-b border-slate-700">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span>
                <span className="text-sm font-bold text-white">{activeModalCam.name}</span>
                <span className="text-xs text-slate-400 font-mono">({activeModalCam.ip})</span>
                <span className={`text-[10px] font-black px-2 py-0.5 rounded ${
                  activeModalCam.type === 'in' ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'
                }`}>
                  {activeModalCam.type === 'in' ? 'KIRISH TURNIKETI' : 'CHIQISH TURNIKETI'}
                </span>
              </div>
              <button
                onClick={() => setActiveModalCam(null)}
                className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-700 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="relative aspect-video bg-black flex items-center justify-center">
              {(() => {
                const rawModalFrame = cameraLatestFrames?.[activeModalCam.ip];
                const isValidSrc = (s) => typeof s === 'string' && (s.startsWith('data:image/') || s.startsWith('http://') || s.startsWith('https://') || s.startsWith('/'));
                const modalCloudFrame = (rawModalFrame && isValidSrc(rawModalFrame)) ? rawModalFrame : null;
                const cleanStreamBase = (!isHttpsPage && isLocalConnected)
                  ? (bridgeUrl && bridgeUrl.startsWith('http') ? bridgeUrl : 'http://localhost:5001')
                  : (globalStreamUrl && globalStreamUrl.startsWith(isHttpsPage ? 'https://' : 'http') && !isDeadTunnel(globalStreamUrl)
                      ? globalStreamUrl
                      : (bridgeUrl && bridgeUrl.startsWith(isHttpsPage ? 'https://' : 'http') && !isDeadTunnel(bridgeUrl) ? bridgeUrl : null));
                const modalLiveUrl = cleanStreamBase && (isLocalConnected || isSchoolLocalOnline) 
                  ? `${cleanStreamBase.replace(/\/+$/, '')}/api/camera/stream/${activeModalCam.ip}` 
                  : null;
                const isModalLive = Boolean(modalLiveUrl && (isLocalConnected || isSchoolLocalOnline));
                const activeSrc = modalLiveUrl || modalCloudFrame;

                return (
                  <>
                    {activeSrc ? (
                      <img
                        src={activeSrc}
                        alt={activeModalCam.name}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center p-6 text-center select-none space-y-3">
                        <div className="w-16 h-16 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center text-slate-500 shadow-inner">
                          <VideoOff className="w-8 h-8 text-rose-500" />
                        </div>
                        <div>
                          <span className="text-base font-bold text-slate-200 block">{activeModalCam.name}</span>
                          <span className="text-xs text-rose-400 font-mono mt-1 block">
                            IP: {activeModalCam.ip} • Kamera ulanmagan (Oflayn)
                          </span>
                        </div>
                      </div>
                    )}
                    <div className="absolute top-3 left-3 flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-black/80 backdrop-blur-md text-xs font-bold text-white border border-white/20 shadow-md">
                      <span className={`w-2 h-2 rounded-full ${isModalLive ? 'bg-emerald-400 animate-pulse' : 'bg-rose-500'}`}></span>
                      {isModalLive
                        ? (isLocalConnected ? 'LIVE VIDEO OQIMI (LOKAL)' : 'JONLI EFIR (TUNNEL)')
                        : 'KAMERA ULANMAGAN'}
                    </div>
                  </>
                );
              })()}
            </div>

            <div className="p-3 bg-slate-800/80 flex items-center justify-between text-xs text-slate-300">
              <span>Model: DS-K1T343MFWX (Hikvision Access Control Terminal)</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setPlaybackCamIp(activeModalCam.ip);
                    setActiveModalCam(null);
                    setCameraMode('playback');
                  }}
                  className="px-3 py-1 bg-purple-600 hover:bg-purple-700 text-white font-bold rounded-lg text-xs transition-colors flex items-center gap-1.5 shadow-sm"
                >
                  <Film className="w-3.5 h-3.5" />
                  Ortga qaytarib ko'rish (Playback)
                </button>
                <button
                  onClick={() => updateCameraType(activeModalCam.id, activeModalCam.type === 'in' ? 'out' : 'in')}
                  className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg text-xs transition-colors"
                >
                  Yo'nalishni almashtirish ({activeModalCam.type === 'in' ? 'Chiqishga o\'tkazish' : 'Kirishga o\'tkazish'})
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 🔍 TANLANGAN O'TISHNING KATTA TAFSILOTLARI MODALI */}
      {selectedScanDetail && (
        <div 
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
          onClick={() => setSelectedScanDetail(null)}
        >
          <div 
            className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 max-w-lg w-full overflow-hidden shadow-2xl space-y-0"
            onClick={e => e.stopPropagation()}
          >
            {/* Modal sarlavhasi */}
            <div className="p-4 bg-gradient-to-r from-purple-900 via-indigo-900 to-slate-900 text-white flex items-center justify-between border-b border-purple-800/40">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-white/10 backdrop-blur-md">
                  <Camera className="w-4 h-4 text-purple-200" />
                </div>
                <div>
                  <h3 className="text-sm font-black">Turniket O'tish Kadrining To'liq Ma'lumoti</h3>
                  <p className="text-[10px] text-purple-200/80 font-mono">
                    ID: #{selectedScanDetail.employeeNo || '---'} • {selectedDate}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedScanDetail(null)}
                className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal tanasi */}
            <div className="p-5 space-y-4">
              {/* Katta rasm va o'quvchi ma'lumotlari */}
              <div className="flex flex-col sm:flex-row items-center gap-4">
                <div className="w-36 h-36 sm:w-40 sm:h-40 rounded-2xl overflow-hidden bg-slate-100 dark:bg-slate-800 border-2 border-purple-500/40 shadow-lg shrink-0 relative group">
                  <ArchiveDetailPhoto scan={selectedScanDetail} effectiveBaseUrl={effectiveBaseUrl} />
                  <span className={`absolute bottom-2 right-2 text-[10px] font-black px-2 py-0.5 rounded-full shadow-md ${
                    selectedScanDetail.direction === 'in'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-rose-600 text-white'
                  }`}>
                    {selectedScanDetail.direction === 'in' ? '🟢 KIRISH' : '🔴 CHIQISH'}
                  </span>
                </div>

                <div className="space-y-2 flex-1 text-center sm:text-left min-w-0">
                  <div>
                    <div className="text-base sm:text-lg font-black text-slate-900 dark:text-white leading-tight">
                      {selectedScanDetail.name}
                    </div>
                    <div className="text-xs text-purple-600 dark:text-purple-400 font-mono font-bold mt-0.5">
                      Tab raqami: #{selectedScanDetail.employeeNo || '---'}
                    </div>
                  </div>

                  {/* Sinf ma'lumoti */}
                  {(() => {
                    const cName = getStudentClass(selectedScanDetail, students, classes);
                    return cName ? (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-xs font-bold border border-indigo-200 dark:border-indigo-800">
                        <Users className="w-3.5 h-3.5" />
                        <span>Sinfi: {cName}</span>
                      </div>
                    ) : null;
                  })()}

                  {/* 📷 O'tgan kamerasi */}
                  <div className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-1">
                    <div className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
                      O'tgan Turniket & Kamerasi
                    </div>
                    <div className="flex items-center justify-center sm:justify-start gap-1.5 text-xs font-black text-slate-800 dark:text-slate-100">
                      <Camera className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                      <span>{getCameraLabel(selectedScanDetail, cameras)}</span>
                    </div>
                    {selectedScanDetail.cameraIp && (
                      <div className="text-[10px] text-slate-400 font-mono">
                        IP: {selectedScanDetail.cameraIp}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Vaqt va holat kartasi */}
              <div className="grid grid-cols-2 gap-2 text-center">
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-slate-400 font-bold">O'tgan Aniq Vaqti</div>
                  <div className="text-sm font-mono font-black text-emerald-600 dark:text-emerald-400 mt-0.5">
                    {formatScanTime(selectedScanDetail)}
                  </div>
                  <div className="text-[10px] text-slate-400 font-mono">{selectedDate}</div>
                </div>

                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-slate-400 font-bold">Autentifikatsiya</div>
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1 mt-0.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                    <span>Face-ID Terminal</span>
                  </div>
                  <div className="text-[10px] text-slate-400">Tasdiqlangan</div>
                </div>
              </div>

              {/* Tugmalar: Playback da ko'rish va oldingi/keyingi navigatsiya */}
              <div className="pt-2 flex flex-col sm:flex-row items-center gap-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  onClick={() => {
                    setPlaybackCamIp(selectedScanDetail.cameraIp);
                    setCameraMode('playback');
                    setSelectedScanDetail(null);
                    setIsAllArchiveModalOpen(false);
                  }}
                  className="w-full sm:flex-1 py-2.5 px-4 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white font-bold rounded-xl text-xs flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer"
                >
                  <Film className="w-4 h-4" />
                  <span>Videoni Shu Vaqtdan Ko'rish (Playback)</span>
                </button>

                {/* Oldingi va Keyingi */}
                <div className="flex items-center gap-1.5 w-full sm:w-auto">
                  <button
                    onClick={() => handleNavigateScan(-1)}
                    disabled={selectedScanIndex <= 0}
                    className="flex-1 sm:flex-initial p-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition-colors text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                    title="Oldingi o'tish"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Oldingi</span>
                  </button>
                  <button
                    onClick={() => handleNavigateScan(1)}
                    disabled={selectedScanIndex >= selectedDateScans.length - 1}
                    className="flex-1 sm:flex-initial p-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition-colors text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                    title="Keyingi o'tish"
                  >
                    <span>Keyingi</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 🌐 BARCHA O'TISHLARNI TO'LIQ KO'RISH MODALI (950+ TA QAYD) */}
      {isAllArchiveModalOpen && (
        <div 
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-2 sm:p-4"
          onClick={() => setIsAllArchiveModalOpen(false)}
        >
          <div 
            className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-700 w-full max-w-6xl h-[92vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-4 bg-gradient-to-r from-purple-900 via-indigo-900 to-slate-900 text-white flex items-center justify-between border-b border-purple-800/40 shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-2xl bg-white/10 backdrop-blur-md">
                  <History className="w-5 h-5 text-purple-300" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base sm:text-lg font-black text-white">
                      {selectedDate} Sanasidagi Barcha Kadrlar va O'tishlar Arxivi
                    </h2>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-purple-500/30 text-purple-200 border border-purple-400/30">
                      {selectedDateScans.length} ta qayd
                    </span>
                  </div>
                  <p className="text-xs text-purple-200/80">
                    Turniket kameralaridan o'tgan barcha o'quvchilar, vaqti va qaysi kameradan o'tganligi
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsAllArchiveModalOpen(false)}
                className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Filterlar paneli */}
            <div className="p-3 sm:p-4 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
              {/* Qidiruv */}
              <div className="relative flex-1 min-w-[200px] max-w-md">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  placeholder="O'quvchi ismi yoki #ID bo'yicha qidirish..."
                  value={archiveSearch}
                  onChange={e => {
                    setArchiveSearch(e.target.value);
                    setArchivePage(1);
                  }}
                  className="w-full pl-9 pr-8 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none focus:border-purple-500 shadow-2xs"
                />
                {archiveSearch && (
                  <button 
                    onClick={() => { setArchiveSearch(''); setArchivePage(1); }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Kamera va Yo'nalish filterlari */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {/* Kamera filteri */}
                <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700">
                  <Camera className="w-3.5 h-3.5 text-purple-600" />
                  <select
                    value={archiveCameraFilter}
                    onChange={e => {
                      setArchiveCameraFilter(e.target.value);
                      setArchivePage(1);
                    }}
                    className="bg-transparent text-slate-800 dark:text-slate-200 outline-none text-xs font-bold cursor-pointer"
                  >
                    <option value="all">Barcha Kameralar ({cameras?.length || 6} ta)</option>
                    {(cameras || []).map(c => (
                      <option key={c.id || c.ip} value={c.ip}>
                        {c.name} ({c.type === 'in' ? 'Kirish' : 'Chiqish'})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Yo'nalish filteri */}
                <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-0.5 rounded-xl border border-slate-200 dark:border-slate-700">
                  {['all', 'in', 'out'].map(dir => (
                    <button
                      key={dir}
                      onClick={() => {
                        setArchiveDirectionFilter(dir);
                        setArchivePage(1);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        archiveDirectionFilter === dir
                          ? 'bg-purple-600 text-white shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {dir === 'all' ? 'Barchasi' : dir === 'in' ? '🟢 Kirish' : '🔴 Chiqish'}
                    </button>
                  ))}
                </div>

                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 px-2">
                  Topildi: <b className="text-purple-600 dark:text-purple-400">{filteredArchiveScans.length}</b> ta
                </span>
              </div>
            </div>

            {/* Grid Ro'yxat */}
            <div className="flex-1 overflow-y-auto p-3 sm:p-4">
              {filteredArchiveScans.length === 0 ? (
                <div className="py-16 text-center text-slate-400 space-y-2">
                  <Camera className="w-10 h-10 mx-auto opacity-40 text-purple-400" />
                  <div className="text-sm font-bold text-slate-600 dark:text-slate-300">
                    Mos keluvchi o'tishlar topilmadi
                  </div>
                  <p className="text-xs text-slate-400">
                    Qidiruv so'zini yoki tanlangan filterlarni o'zgartirib ko'ring
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5 sm:gap-3">
                  {paginatedArchiveScans.map((scan, sIdx) => (
                    <ArchiveCard
                      key={scan.id || `${scan.serialNo || ''}-${scan.employeeNo || ''}-${sIdx}`}
                      scan={scan}
                      effectiveBaseUrl={effectiveBaseUrl}
                      cameras={cameras}
                      onSelect={(s) => setSelectedScanDetail(s)}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Pagination Footer */}
            {totalArchivePages > 1 && (
              <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Sahifa {archivePage} / {totalArchivePages} (Jami {filteredArchiveScans.length} ta o'tish)
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setArchivePage(p => Math.max(1, p - 1))}
                    disabled={archivePage <= 1}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-all flex items-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Oldingi</span>
                  </button>
                  <button
                    onClick={() => setArchivePage(p => Math.min(totalArchivePages, p + 1))}
                    disabled={archivePage >= totalArchivePages}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition-all flex items-center gap-1 cursor-pointer"
                  >
                    <span>Keyingi</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Sinflar Matritsasi (Rasmga mos 1-11) */}
      <div className="bg-white dark:bg-slate-900 rounded-xl p-3 border border-slate-200 dark:border-slate-800 transition-colors">
        <div className="flex items-center justify-between mb-2">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
            Sinflar kesimida davomat (1 - 11 sinflar):
          </label>
          <span className="text-[11px] text-slate-400 dark:text-slate-500 font-bold">
            {classes.filter(c => {
              const att = attendanceList.find(a => a.classId === c.id && a.date === selectedDate);
              const cStudents = students.filter(s => s.classId === c.id);
              return att && att.records && att.records.length >= Math.max(1, cStudents.length * 0.8);
            }).length} / {classes.length} sinf topshirdi
          </span>
        </div>

        <div className="overflow-x-auto pb-1">
          <div className="flex gap-2 min-w-[650px] justify-between">
            {gradesList.map(gradeNum => {
              const gradeClasses = classes.filter(c => c.grade === gradeNum);

              return (
                <div key={gradeNum} className="flex-1 flex flex-col items-center">
                  <span className="text-sm font-black text-slate-400 dark:text-slate-500 mb-1">
                    {gradeNum}
                  </span>
                  <div className="flex flex-col gap-1 w-full">
                    {gradeClasses.map(c => {
                      const classAtt = attendanceList.find(a => a.classId === c.id && a.date === selectedDate);
                      const classStudents = students.filter(s => s.classId === c.id);
                      const totalInClass = classStudents.length;

                      let presentCount = 0;
                      let absentCount = 0;
                      let isOfficiallySubmitted = false;

                      if (classAtt && classAtt.records && classAtt.records.length > 0) {
                        presentCount = classAtt.records.filter(r => r.status === 'present').length;
                        absentCount = classAtt.records.filter(r => r.status === 'absent').length;
                        isOfficiallySubmitted = classAtt.records.length >= Math.max(1, totalInClass * 0.8);
                      } else {
                        // Agar rasmiy topshirilmagan bo'lsa, tanlangan sanadagi turniketdan kirganlar sonini olamiz
                        const classEnriched = (enrichedStudents || []).filter(s => s.classId === c.id);
                        presentCount = classEnriched.filter(s => s.hasEntered).length;
                        absentCount = Math.max(0, totalInClass - presentCount);
                      }

                      const effectiveAbsent = totalInClass > 0 ? Math.max(0, totalInClass - presentCount) : absentCount;
                      const is100PercentPresent = totalInClass > 0 && presentCount === totalInClass && absentCount === 0;

                      return (
                        <div
                          key={c.id}
                          className={`w-full py-1 px-1 text-center text-xs font-bold rounded-lg border truncate transition-colors ${
                            isOfficiallySubmitted
                              ? is100PercentPresent
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700/60'
                                : 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 border-amber-300 dark:border-amber-700/60'
                              : presentCount > 0
                              ? 'bg-blue-50/50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/50'
                              : 'bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                          }`}
                          title={`${c.name} (${isOfficiallySubmitted ? (is100PercentPresent ? 'To\'liq qatnashgan' : `Yo'q: ${absentCount || effectiveAbsent}`) : presentCount > 0 ? `${presentCount}/${totalInClass} kelgan (Davomat topshirilmagan)` : 'Hali topshirilmagan'})`}
                        >
                          <div>{c.name}</div>
                          <div className="text-[9px] font-normal">
                            {isOfficiallySubmitted ? (
                              is100PercentPresent ? (
                                <span className="text-emerald-600 dark:text-emerald-400 font-bold">✓ To'liq</span>
                              ) : (
                                <span className="text-amber-600 dark:text-amber-400 font-bold">{absentCount || effectiveAbsent} yo'q</span>
                              )
                            ) : presentCount > 0 ? (
                              <span className="text-blue-600 dark:text-blue-400">{presentCount}/{totalInClass}</span>
                            ) : (
                              <span className="text-slate-400 dark:text-slate-500">{totalInClass > 0 ? `${totalInClass} ta` : '-'}</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* 📋 KUN BO'YICHA O'QUVCHILAR DAVOMATI VA RO'YXATI (KIRGANLAR VA UMUMAN KIRMAGANLAR) */}
      <div id="attendance-section" className="bg-white dark:bg-slate-900 rounded-xl p-3 sm:p-4 border border-slate-200 dark:border-slate-800 transition-colors space-y-3">
        
        {/* Yuqori Panel: Sarlavha va Tablar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Users className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>{selectedDate} Sanasidagi O'quvchilar Davomati</span>
              </h2>
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                {displayedStudents.length} ta natija
              </span>
              <button
                onClick={() => navigateTo('/student-attendance')}
                className="px-2.5 py-1 text-[11px] font-bold rounded-lg bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/60 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 transition-colors flex items-center gap-1 cursor-pointer"
                title="Barcha o'quvchilarning sana bo'yicha to'liq davomat arxivini ochish"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>To'liq Tarix & Sanalar</span>
              </button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Turniket va Face-ID orqali shu sanada maktabga kelganlar hamda umuman kelmaganlar
            </p>
          </div>

          {/* Davomat Tablari */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
            <button
              onClick={() => { setAttendanceTab('entered'); setVisibleCount(50); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shrink-0 ${
                attendanceTab === 'entered'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Kirganlar</span>
              <span className={`px-1.5 py-0.2 rounded text-[10px] ${
                attendanceTab === 'entered' ? 'bg-emerald-700 text-white' : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
              }`}>
                {enteredStudents.length}
              </span>
            </button>

            <button
              onClick={() => { setAttendanceTab('absent'); setVisibleCount(50); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shrink-0 ${
                attendanceTab === 'absent'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
              }`}
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>Umuman Kirmagan</span>
              <span className={`px-1.5 py-0.2 rounded text-[10px] ${
                attendanceTab === 'absent' ? 'bg-rose-700 text-white' : 'bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300'
              }`}>
                {absentStudents.length}
              </span>
            </button>

            <button
              onClick={() => { setAttendanceTab('exited'); setVisibleCount(50); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shrink-0 ${
                attendanceTab === 'exited'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
              }`}
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Chiqib Ketgan</span>
              <span className={`px-1.5 py-0.2 rounded text-[10px] ${
                attendanceTab === 'exited' ? 'bg-amber-700 text-white' : 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300'
              }`}>
                {exitedStudents.length}
              </span>
            </button>

            <button
              onClick={() => { setAttendanceTab('all'); setVisibleCount(50); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shrink-0 ${
                attendanceTab === 'all'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Barchasi</span>
              <span className={`px-1.5 py-0.2 rounded text-[10px] ${
                attendanceTab === 'all' ? 'bg-blue-700 text-white' : 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300'
              }`}>
                {enrichedStudents.length}
              </span>
            </button>
          </div>
        </div>

        {/* Filtr va Qidiruv Qatori */}
        <div className="flex flex-col sm:flex-row items-center gap-2">
          {/* Qidiruv */}
          <div className="relative flex-1 w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={studentSearch}
              onChange={(e) => { setStudentSearch(e.target.value); setVisibleCount(50); }}
              placeholder="O'quvchi ismi, ID raqami yoki ota-onasi bo'yicha qidirish..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            />
            {studentSearch && (
              <button 
                onClick={() => setStudentSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Sinf Tanlash */}
          <div className="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
            <Filter className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
            <select
              value={selectedClass}
              onChange={(e) => { setSelectedClass(e.target.value); setVisibleCount(50); }}
              className="w-full sm:w-auto text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-200 outline-none font-medium focus:ring-2 focus:ring-blue-500/30"
            >
              <option value="all">Barcha sinflar ({classes.length} ta sinf)</option>
              {classes.map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>

            {((selectedClass && selectedClass !== 'all') || studentSearch) && (
              <button
                onClick={() => { setSelectedClass('all'); setStudentSearch(''); }}
                className="px-2.5 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition-colors shrink-0"
                title="Filtrlarni tozalash"
              >
                Tozalash
              </button>
            )}
          </div>
        </div>

        {/* O'quvchilar Ro'yxati */}
        {displayedStudents.length === 0 ? (
          <div className="py-12 text-center rounded-xl bg-slate-50/50 dark:bg-slate-800/20 border border-dashed border-slate-200 dark:border-slate-800">
            <UserX className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
              Bu bo'limda hech qanday o'quvchi topilmadi
            </p>
            <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
              Qidiruv so'zini yoki sinf filtrini o'zgartirib ko'ring
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {displayedStudents.slice(0, visibleCount).map((student) => {
                const normId = String(student.studentId || student.id || '').replace(/^0+/, '');
                const isEntered = student.hasEntered;
                const isAbsent = !student.hasEntered;
                const isExited = student.hasExited;

                return (
                  <div
                    key={student.id || student.studentId}
                    className={`p-3 rounded-xl border transition-all flex flex-col justify-between gap-2.5 ${
                      isAbsent
                        ? 'bg-rose-50/30 dark:bg-rose-950/20 border-rose-200/70 dark:border-rose-900/40 hover:border-rose-300'
                        : isExited
                        ? 'bg-amber-50/30 dark:bg-amber-950/20 border-amber-200/70 dark:border-amber-900/40 hover:border-amber-300'
                        : 'bg-emerald-50/20 dark:bg-emerald-950/20 border-emerald-200/70 dark:border-emerald-900/40 hover:border-emerald-300'
                    }`}
                  >
                    {/* Yuqori qism: O'quvchi ma'lumoti va holati */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {/* Avatar */}
                        <div className="relative shrink-0">
                          <StudentAvatar
                            student={student}
                            effectiveBaseUrl={effectiveBaseUrl}
                            size="w-9 h-9"
                            rounded="rounded-full"
                          />
                          <span className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900 ${
                            isAbsent ? 'bg-rose-500' : isExited ? 'bg-amber-500' : 'bg-emerald-500'
                          }`}></span>
                        </div>

                        {/* Ismi, ID va Sinflari */}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                              {student.fullName || student.name}
                            </span>
                            <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-blue-100 dark:bg-blue-950/80 text-blue-800 dark:text-blue-300 shrink-0">
                              {student.className}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                            ID: #{normId || student.studentId}
                          </div>
                        </div>
                      </div>

                      {/* Holat belgisi (Badge) */}
                      <div className="shrink-0 text-right">
                        {isAbsent ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                            <XCircle className="w-3 h-3 text-rose-500" />
                            Kirmagan
                          </span>
                        ) : isExited ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 dark:bg-amber-950/80 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                            <LogOut className="w-3 h-3 text-amber-500" />
                            Chiqib ketgan
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
                            <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                            Maktab ichida
                          </span>
                        )}
                      </div>
                    </div>

                    {/* O'rta qism: Vaqti va Turniket/Sabab tafsiloti */}
                    <div className="bg-white/60 dark:bg-slate-800/40 p-2 rounded-lg text-[11px] space-y-1">
                      {isEntered ? (
                        <div className="flex items-center justify-between text-slate-700 dark:text-slate-300">
                          <span className="flex items-center gap-1">
                            <LogIn className="w-3 h-3 text-emerald-600" />
                            Kirish vaqti: <b className="text-emerald-700 dark:text-emerald-400">{student.entryTime || '08:15'}</b>
                          </span>
                          <span className="text-[10px] text-slate-400 truncate max-w-[140px]">
                            {student.gateName}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between text-rose-700 dark:text-rose-300">
                          <span className="flex items-center gap-1 font-semibold">
                            <Clock className="w-3 h-3 text-rose-500" />
                            Bugun turniketdan o'tmagan
                          </span>
                          {student.attRecord?.reason && (
                            <span className="text-[10px] px-1.5 py-0.2 bg-rose-100 dark:bg-rose-950 rounded text-rose-800 dark:text-rose-300">
                              {student.attRecord.reason}
                            </span>
                          )}
                        </div>
                      )}

                      {isExited && (
                        <div className="flex items-center justify-between text-amber-700 dark:text-amber-400 pt-1 border-t border-slate-100 dark:border-slate-700/60">
                          <span className="flex items-center gap-1">
                            <LogOut className="w-3 h-3 text-amber-600" />
                            Chiqish vaqti: <b>{student.exitTime}</b>
                          </span>
                          <span className="text-[10px] text-slate-400 truncate max-w-[140px]">
                            {student.lastScan?.cameraName || 'Chiqish turniket'}
                          </span>
                        </div>
                      )}

                      {/* Manzili */}
                      <div className="flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400 truncate pt-0.5">
                        <MapPin className="w-3 h-3 text-rose-400 shrink-0" />
                        <span className="truncate">{student.address || student.attRecord?.customAddress || 'Manzil ko\'rsatilmagan'}</span>
                      </div>
                    </div>

                    {/* Pastki qism: Ota-onasi va Tezkor Bog'lanish Tugmasi */}
                    <div className="flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800/80">
                      <div className="text-[11px] min-w-0">
                        <span className="text-slate-400 text-[10px]">Ota-onasi: </span>
                        <span className="font-semibold text-slate-700 dark:text-slate-300 truncate">
                          {student.parentName || 'Kiritilmagan'}
                        </span>
                      </div>

                      {student.parentPhone ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <a
                            href={`tel:${student.parentPhone}`}
                            className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all ${
                              isAbsent
                                ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-xs'
                                : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                            }`}
                            title="Ota-onasiga to'g'ridan-to'g'ri qo'ng'iroq qilish"
                          >
                            <PhoneCall className="w-3 h-3" />
                            <span>{formatPhoneNumber(student.parentPhone)}</span>
                          </a>

                          <a
                            href={`sms:${student.parentPhone}`}
                            className="p-1 rounded-md bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                            title="SMS xabar yozish"
                          >
                            <MessageSquare className="w-3 h-3" />
                          </a>
                        </div>
                      ) : (
                        <span className="text-[10px] text-slate-400 italic">Telefon yo'q</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Ko'proq ko'rsatish (Pagination / Load More) */}
            {displayedStudents.length > visibleCount && (
              <div className="pt-3 flex flex-col sm:flex-row items-center justify-center gap-2">
                <button
                  onClick={() => setVisibleCount(prev => prev + 50)}
                  className="w-full sm:w-auto px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg transition-colors shadow-xs flex items-center justify-center gap-1.5"
                >
                  <span>Yana 50 ta ko'rsatish</span>
                  <span className="text-[10px] bg-blue-700 px-1.5 py-0.2 rounded font-normal">
                    {visibleCount} / {displayedStudents.length}
                  </span>
                </button>

                <button
                  onClick={() => setVisibleCount(displayedStudents.length)}
                  className="w-full sm:w-auto px-3 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-medium text-xs rounded-lg transition-colors"
                >
                  Barcha {displayedStudents.length} tani ko'rsatish
                </button>
              </div>
            )}
          </div>
        )}

      </div>

      {/* Monitor Login/Parol o'zgartirish Modali */}
      {showMonitorModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 animate-fadeIn">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="p-4 sm:p-5 bg-gradient-to-r from-indigo-900 via-blue-900 to-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-white/10 rounded-xl backdrop-blur-xs">
                  <Tv className="w-5 h-5 text-indigo-300" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-black">Foye Monitori Kirish Sozlamasi</h3>
                  <p className="text-[11px] text-indigo-200 font-medium truncate max-w-[240px] sm:max-w-xs">
                    {activeSchool?.name || "Maktab Tablosi"}
                  </p>
                </div>
              </div>
              <button onClick={() => setShowMonitorModal(false)} className="p-1.5 text-white/70 hover:text-white hover:bg-white/10 rounded-xl transition-colors cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveMonitor} className="p-4 sm:p-5 space-y-4">
              <div className="p-3 bg-blue-50 dark:bg-blue-950/40 rounded-xl border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300 text-xs flex items-start gap-2.5">
                <Tv className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <span className="font-bold block">Foye tablosi uchun maxsus hisob</span>
                  <p className="text-[11px] text-blue-700/80 dark:text-blue-300/80 leading-relaxed">Ushbu login va parol maktab foyesidagi katta televizor yoki monitor brauzerida kiritiladi.</p>
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">Monitor Logini</label>
                <div className="relative">
                  <div className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"><LogIn className="w-4 h-4" /></div>
                  <input type="text" value={monitorLoginForm} onChange={(e) => setMonitorLoginForm(e.target.value)} placeholder="Masalan: monitor yoki monitor24" required className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-xl outline-none focus:ring-2 focus:ring-blue-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">Monitor Paroli</label>
                <div className="relative">
                  <div className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"><Lock className="w-4 h-4" /></div>
                  <input type={showMonitorPassword ? "text" : "password"} value={monitorPasswordForm} onChange={(e) => setMonitorPasswordForm(e.target.value)} placeholder="Yangi parol kiriting" required className="w-full pl-9 pr-10 py-2 text-xs border border-slate-300 dark:border-slate-700 rounded-xl outline-none focus:ring-2 focus:ring-blue-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-bold" />
                  <button type="button" onClick={() => setShowMonitorPassword(!showMonitorPassword)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer">
                    {showMonitorPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
                <button type="button" onClick={() => setShowMonitorModal(false)} className="px-3.5 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer">Bekor qilish</button>
                <button type="submit" disabled={isSavingMonitor || !monitorLoginForm.trim() || !monitorPasswordForm.trim()} className="px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-bold rounded-xl shadow-md transition-all flex items-center gap-1.5 cursor-pointer">
                  <Save className="w-4 h-4" />
                  <span>{isSavingMonitor ? 'Saqlanmoqda...' : 'Saqlash'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
};
