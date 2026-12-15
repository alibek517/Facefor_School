import React, { useState, useMemo, useEffect } from 'react';
import { useSchool } from '../context/SchoolContext';
import { getStudentPhotoUrls } from '../utils/photoHelper';
import { exportStudentsToExcel } from '../utils/excelAndPromotion';
import {
  Wrench,
  Search,
  Calendar,
  Clock,
  LogIn,
  LogOut,
  CheckCircle2,
  XCircle,
  Users,
  Building2,
  Download,
  LayoutGrid,
  List,
  Phone,
  PlusCircle
} from 'lucide-react';

export const TechnicalStaffAttendanceView = () => {
  const {
    technicalStaff = [],
    recentFaceScans = [],
    isLocalConnected,
    bridgeUrl,
    globalStreamUrl,
    navigateTo
  } = useSchool();

  const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const effectiveBaseUrl = (!isHttpsPage && isLocalConnected)
    ? (bridgeUrl || 'http://localhost:5001')
    : ([globalStreamUrl, bridgeUrl].find(u => u && u.startsWith(isHttpsPage ? 'https://' : 'http')) || (isHttpsPage ? '' : 'http://localhost:5001'));

  const getTodayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const [selectedDate, setSelectedDate] = useState(getTodayStr);
  const [currentTime, setCurrentTime] = useState(() =>
    new Date().toLocaleTimeString('uz-UZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRole, setSelectedRole] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'inside' | 'entered' | 'exited' | 'absent'
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'table'

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date().toLocaleTimeString('uz-UZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const selectedDateScans = useMemo(() => {
    return (recentFaceScans || []).filter(s => {
      if (!s.timestamp) return false;
      return String(s.timestamp).startsWith(selectedDate);
    });
  }, [recentFaceScans, selectedDate]);

  const formatScanTime = (scan) => {
    if (!scan) return '--:--';
    const t = scan.timeFormatted;
    if (t) {
      const m = String(t).match(/^(\d{1,2}):(\d{2})/);
      if (m) return `${m[1].padStart(2, '0')}:${m[2]}`;
      return t;
    }
    if (scan.timestamp) {
      const d = new Date(scan.timestamp);
      if (!isNaN(d.getTime())) {
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      }
    }
    return '--:--';
  };

  const getGateLabel = (scan) => {
    const ip = scan?.cameraIp || scan?.ip;
    const map = {
      '192.168.1.35': 'Turniket 1 • Bosh kirish (1)',
      '192.168.1.36': 'Turniket 2 • Bosh kirish (2)',
      '192.168.1.33': 'Turniket 3 • Bosh kirish (3)',
      '192.168.1.86': "Turniket 4 • Chiqish yo'lagi (1)",
      '192.168.1.32': "Turniket 5 • Chiqish yo'lagi (2)",
      '192.168.1.13': "Turniket 6 • Chiqish yo'lagi (3)",
    };
    if (ip && map[ip]) return map[ip];
    return scan?.cameraName || (scan?.direction === 'out' ? 'Chiqish turniketi' : 'Kirish turniketi');
  };

  const enrichedStaff = useMemo(() => {
    const normName = (v) => String(v || '').toLowerCase().replace(/[‘’`´ʻʼ']/g, "'").replace(/\s+/g, ' ').trim();
    const normCode = (v) => String(v || '').replace(/^[stx]-/i, '').replace(/^0+/, '').trim();

    return (technicalStaff || []).map((staff) => {
      const idCandidates = new Set(
        [staff.faceId, staff.employeeNo, staff.id].map(normCode).filter(Boolean)
      );
      const staffName = normName(staff.fullName || staff.name);

      const scans = selectedDateScans.filter(s => {
        const sEmp = normCode(s.employeeNo || s.employee_no);
        const sName = normName(s.name);
        return (sEmp && idCandidates.has(sEmp)) || (sName && staffName && sName === staffName);
      });

      const sortedScans = [...scans].sort((a, b) =>
        String(a.timestamp || a.timeFormatted || '').localeCompare(String(b.timestamp || b.timeFormatted || ''))
      );
      const inScans = sortedScans.filter(s => s.direction === 'in');
      const outScans = sortedScans.filter(s => s.direction === 'out');
      const firstInScan = inScans[0] || sortedScans[0] || null;
      const latestScan = sortedScans.length > 0 ? sortedScans[sortedScans.length - 1] : null;
      const latestOutScan = outScans.length > 0 ? outScans[outScans.length - 1] : null;

      const hasEntered = sortedScans.length > 0;
      const hasExited = hasEntered && latestScan?.direction === 'out';
      const isInside = hasEntered && !hasExited;
      const entryTime = firstInScan ? formatScanTime(firstInScan) : null;
      const exitTime = hasExited ? formatScanTime(latestScan) : (latestOutScan ? formatScanTime(latestOutScan) : null);
      const activeScan = hasExited ? (latestOutScan || latestScan) : (firstInScan || latestScan);
      const gateName = hasEntered ? getGateLabel(activeScan) : 'Turniket qayd etilmadi';
      const statusType = hasEntered ? (hasExited ? 'exited' : 'inside') : 'absent';

      return {
        ...staff,
        displayName: staff.fullName || staff.name || 'Texnik xodim',
        displayRole: staff.role || staff.position || staff.detail || 'Texnik xodim',
        hasEntered,
        hasExited,
        isInside,
        entryTime,
        exitTime,
        gateName,
        scans: sortedScans,
        statusType
      };
    });
  }, [technicalStaff, selectedDateScans]);

  const totalCount = enrichedStaff.length;
  const insideList = useMemo(() => enrichedStaff.filter(x => x.isInside), [enrichedStaff]);
  const enteredList = useMemo(() => enrichedStaff.filter(x => x.hasEntered), [enrichedStaff]);
  const exitedList = useMemo(() => enrichedStaff.filter(x => x.hasExited), [enrichedStaff]);
  const absentList = useMemo(() => enrichedStaff.filter(x => !x.hasEntered), [enrichedStaff]);

  const insidePercent = totalCount > 0 ? Math.round((insideList.length / totalCount) * 100) : 0;
  const enteredPercent = totalCount > 0 ? Math.round((enteredList.length / totalCount) * 100) : 0;
  const absentPercent = totalCount > 0 ? Math.round((absentList.length / totalCount) * 100) : 0;

  const roleOptions = useMemo(() => {
    const set = new Set();
    enrichedStaff.forEach(s => {
      if (s.displayRole) set.add(s.displayRole);
    });
    return Array.from(set).sort();
  }, [enrichedStaff]);

  const filteredStaff = useMemo(() => {
    let list = enrichedStaff;
    if (statusFilter === 'inside') list = insideList;
    else if (statusFilter === 'entered') list = enteredList;
    else if (statusFilter === 'exited') list = exitedList;
    else if (statusFilter === 'absent') list = absentList;

    if (selectedRole !== 'all') {
      list = list.filter(s => s.displayRole === selectedRole);
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(s =>
        s.displayName.toLowerCase().includes(q) ||
        s.displayRole.toLowerCase().includes(q) ||
        String(s.phone || '').toLowerCase().includes(q)
      );
    }
    return list;
  }, [enrichedStaff, insideList, enteredList, exitedList, absentList, statusFilter, selectedRole, searchQuery]);

  const handleExport = () => {
    const rows = filteredStaff.map((s, idx) => ({
      'T/r': idx + 1,
      'F.I.Sh': s.displayName,
      'Lavozimi': s.displayRole,
      'Telefon': s.phone || '-',
      'Holati': s.isInside ? 'Bino ichida' : (s.hasExited ? 'Chiqib ketgan' : 'Kelmagan'),
      'Kirgan vaqti': s.entryTime || '-',
      'Chiqgan vaqti': s.exitTime || '-',
      'Turniket': s.gateName,
      'Sana': selectedDate
    }));
    exportStudentsToExcel(rows, `Texnik_Xodimlar_Davomati_${selectedDate}.xlsx`);
  };

  return (
    <div className="space-y-4 animate-fade-in">
      {/* 1. Sarlavha */}
      <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 text-white flex items-center justify-center shadow-md shrink-0">
            <Wrench className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
              <span>Texnik Xodimlar Davomati</span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                Real-Time Turniket
              </span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Barcha texnik xodimlarning real Face-ID turniket kirish-chiqish monitoringi
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold text-slate-700 dark:text-slate-200">
            <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>{currentTime}</span>
          </div>

          <div className="relative flex items-center">
            <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
            <input
              type="date"
              max={getTodayStr()}
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="pl-8 pr-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <button
            onClick={handleExport}
            disabled={filteredStaff.length === 0}
            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Eksport</span>
          </button>
        </div>
      </div>

      {/* 2. KPI Statistik Kartochkalar */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div
          onClick={() => setStatusFilter('all')}
          className={`p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border transition-all cursor-pointer ${
            statusFilter === 'all' ? 'ring-2 ring-blue-500 border-blue-500 shadow-sm' : 'border-slate-200 dark:border-slate-800 hover:border-blue-300'
          }`}
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1">
            <span className="text-xs font-bold">Jami Xodimlar</span>
            <Users className="w-4 h-4 text-blue-600" />
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
            {totalCount} <span className="text-xs font-medium text-slate-400">nafar</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Ro'yxatdagi texnik xodimlar</div>
        </div>

        <div
          onClick={() => setStatusFilter('inside')}
          className={`p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border transition-all cursor-pointer ${
            statusFilter === 'inside' ? 'ring-2 ring-emerald-500 border-emerald-500 shadow-sm' : 'border-slate-200 dark:border-slate-800 hover:border-emerald-300'
          }`}
        >
          <div className="flex items-center justify-between text-emerald-600 dark:text-emerald-400 mb-1">
            <span className="text-xs font-bold">Bino Ichida</span>
            <Building2 className="w-4 h-4" />
          </div>
          <div className="text-xl sm:text-2xl font-black text-emerald-600 dark:text-emerald-400">
            {insideList.length} <span className="text-xs font-semibold">({insidePercent}%)</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Hozir maktabda mavjud</div>
        </div>

        <div
          onClick={() => setStatusFilter('entered')}
          className={`p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border transition-all cursor-pointer ${
            statusFilter === 'entered' ? 'ring-2 ring-indigo-500 border-indigo-500 shadow-sm' : 'border-slate-200 dark:border-slate-800 hover:border-indigo-300'
          }`}
        >
          <div className="flex items-center justify-between text-indigo-600 dark:text-indigo-400 mb-1">
            <span className="text-xs font-bold">Bugun Kelganlar</span>
            <LogIn className="w-4 h-4" />
          </div>
          <div className="text-xl sm:text-2xl font-black text-indigo-600 dark:text-indigo-400">
            {enteredList.length} <span className="text-xs font-semibold">({enteredPercent}%)</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Turniketdan o'tganlar</div>
        </div>

        <div
          onClick={() => setStatusFilter('exited')}
          className={`p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border transition-all cursor-pointer ${
            statusFilter === 'exited' ? 'ring-2 ring-amber-500 border-amber-500 shadow-sm' : 'border-slate-200 dark:border-slate-800 hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between text-amber-600 dark:text-amber-400 mb-1">
            <span className="text-xs font-bold">Chiqib Ketgan</span>
            <LogOut className="w-4 h-4" />
          </div>
          <div className="text-xl sm:text-2xl font-black text-amber-600 dark:text-amber-400">
            {exitedList.length} <span className="text-xs font-medium text-slate-400">nafar</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Ishini tugatib ketgan</div>
        </div>

        <div
          onClick={() => setStatusFilter('absent')}
          className={`p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border transition-all cursor-pointer ${
            statusFilter === 'absent' ? 'ring-2 ring-rose-500 border-rose-500 shadow-sm' : 'border-slate-200 dark:border-slate-800 hover:border-rose-300'
          }`}
        >
          <div className="flex items-center justify-between text-rose-600 dark:text-rose-400 mb-1">
            <span className="text-xs font-bold">Kelmaganlar</span>
            <XCircle className="w-4 h-4" />
          </div>
          <div className="text-xl sm:text-2xl font-black text-rose-600 dark:text-rose-400">
            {absentList.length} <span className="text-xs font-semibold">({absentPercent}%)</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1">O'tish qayd etilmagan</div>
        </div>
      </div>

      {/* 3. Filtr va Qidiruv */}
      <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {[
              { id: 'all', label: `Barchasi (${totalCount})` },
              { id: 'inside', label: `Bino Ichida (${insideList.length})` },
              { id: 'entered', label: `Kelganlar (${enteredList.length})` },
              { id: 'exited', label: `Chiqib ketganlar (${exitedList.length})` },
              { id: 'absent', label: `Kelmaganlar (${absentList.length})` }
            ].map(tab => (
              <button
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  statusFilter === tab.id
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
            <button
              onClick={() => setViewMode('grid')}
              className={`p-1.5 rounded-lg cursor-pointer ${viewMode === 'grid' ? 'bg-white dark:bg-slate-700 text-blue-600 shadow-xs' : 'text-slate-500'}`}
              title="Kartochka ko'rinishi"
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`p-1.5 rounded-lg cursor-pointer ${viewMode === 'table' ? 'bg-white dark:bg-slate-700 text-blue-600 shadow-xs' : 'text-slate-500'}`}
              title="Jadval ko'rinishi"
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Texnik xodim ismi, lavozimi yoki telefoni bo'yicha qidirish..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {roleOptions.length > 0 && (
            <select
              value={selectedRole}
              onChange={(e) => setSelectedRole(e.target.value)}
              className="px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
            >
              <option value="all">Barcha lavozimlar ({roleOptions.length})</option>
              {roleOptions.map(r => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* 4. Ro'yxat yoki Bo'sh holat */}
      {totalCount === 0 ? (
        <div className="p-10 rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
            <Wrench className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-extrabold text-slate-800 dark:text-white">
            Hozircha texnik xodimlar ro'yxati bo'sh
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Texnik xodimlarni (qorovul, farrosh, xo'jalik mudiri va boshqalar) «O'qituvchilar & Darslar» → «Texnik xodimlar» bo'limidan qo'shing — ularning Face-ID davomati shu yerda avtomatik ko'rinadi.
          </p>
          <button
            onClick={() => navigateTo('/teachers')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer"
          >
            <PlusCircle className="w-4 h-4" />
            <span>Texnik xodim qo'shish</span>
          </button>
        </div>
      ) : filteredStaff.length === 0 ? (
        <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
          Tanlangan filtr bo'yicha texnik xodim topilmadi.
        </div>
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredStaff.map((staff) => {
            const { primaryUrl, fallbackUrl } = getStudentPhotoUrls(staff, effectiveBaseUrl);
            const photoUrl = staff.faceURL || staff.photo || staff.photoUrl || primaryUrl || fallbackUrl;
            return (
              <div
                key={staff.id}
                className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs hover:border-blue-400 transition-all space-y-3"
              >
                <div className="flex items-start gap-3">
                  <div className="relative shrink-0">
                    {photoUrl ? (
                      <img
                        src={photoUrl}
                        alt={staff.displayName}
                        className="w-12 h-12 rounded-xl object-cover border border-slate-200 dark:border-slate-700"
                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center font-black text-base">
                        {staff.displayName.charAt(0).toUpperCase()}
                      </div>
                    )}
                    <span
                      className={`absolute -bottom-1 -right-1 w-4 h-4 rounded-full border-2 border-white dark:border-slate-900 flex items-center justify-center ${
                        staff.isInside ? 'bg-emerald-500' : staff.hasExited ? 'bg-amber-500' : 'bg-rose-500'
                      }`}
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                      {staff.displayName}
                    </div>
                    <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">
                        {staff.displayRole}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                          staff.isInside
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                            : staff.hasExited
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                            : 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                        }`}
                      >
                        {staff.isInside ? 'Bino ichida' : staff.hasExited ? 'Chiqib ketgan' : 'Kelmagan'}
                      </span>
                    </div>
                    {staff.phone && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1">
                        <Phone className="w-3 h-3" />
                        <span>{staff.phone}</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/70 text-xs">
                  <div>
                    <div className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold">Kirgan vaqti:</div>
                    <div className={`font-black mt-0.5 ${staff.entryTime ? 'text-slate-900 dark:text-white' : 'text-rose-500'}`}>
                      {staff.entryTime || 'Kelmadi'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-amber-600 dark:text-amber-400 font-bold">Chiqgan vaqti:</div>
                    <div className="font-black text-slate-900 dark:text-white mt-0.5">
                      {staff.exitTime || '---'}
                    </div>
                  </div>
                </div>

                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {staff.gateName}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto shadow-xs">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 uppercase text-[10px]">
              <tr>
                <th className="px-4 py-3">#</th>
                <th className="px-4 py-3">F.I.Sh</th>
                <th className="px-4 py-3">Lavozimi</th>
                <th className="px-4 py-3">Holati</th>
                <th className="px-4 py-3">Kirgan</th>
                <th className="px-4 py-3">Chiqgan</th>
                <th className="px-4 py-3">Turniket</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredStaff.map((staff, idx) => (
                <tr key={staff.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-2.5 text-slate-400 font-mono">{idx + 1}</td>
                  <td className="px-4 py-2.5 font-bold text-slate-900 dark:text-white">{staff.displayName}</td>
                  <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{staff.displayRole}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold text-[10px] ${
                        staff.isInside
                          ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                          : staff.hasExited
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                          : 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {staff.isInside ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                      {staff.isInside ? 'Bino ichida' : staff.hasExited ? 'Chiqib ketgan' : 'Kelmagan'}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 font-mono font-bold text-emerald-600 dark:text-emerald-400">{staff.entryTime || '-'}</td>
                  <td className="px-4 py-2.5 font-mono font-bold text-amber-600 dark:text-amber-400">{staff.exitTime || '-'}</td>
                  <td className="px-4 py-2.5 text-slate-500">{staff.gateName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
