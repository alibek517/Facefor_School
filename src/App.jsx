import React, { useState } from 'react';
import { SchoolProvider, useSchool } from './context/SchoolContext';
import { Navbar } from './components/Navbar';
import { Sidebar } from './components/Sidebar';
import { LoginModal } from './components/LoginModal';
import { DirectorDashboard } from './components/DirectorDashboard';
import { InspectorAttendance } from './components/InspectorAttendance';
import { ClassTeacherView } from './components/ClassTeacherView';
import { TeacherJournal } from './components/TeacherJournal';
import { StudentDirectory } from './components/StudentDirectory';
import { SchoolSettings } from './components/SchoolSettings';
import { SchoolMonitor } from './components/SchoolMonitor';
import { TeacherAttendanceView } from './components/TeacherAttendanceView';
import { TechnicalStaffAttendanceView } from './components/TechnicalStaffAttendanceView';
import { StudentAttendanceHistoryView } from './components/StudentAttendanceHistoryView';
import { AttendanceReportView } from './components/AttendanceReportView';
import { BigAdminDashboard } from './components/BigAdminDashboard';
import { Toast } from './components/Toast';
import { LocalNetworkModal } from './components/LocalNetworkModal';
import { Users, Home, Settings, Tv, ShieldCheck, Building } from 'lucide-react';

const MainLayout = () => {
  const { currentUser, hasPermission, activeTab, navigateTo, currentPath, isBigAdmin, currentSchool } = useSchool();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const isDirectorUser = Boolean(
    currentUser && !isBigAdmin && (
      currentUser?.isDirector || 
      currentUser?.role === 'director' || 
      (currentUser?.category === 'leadership' && (hasPermission('teachers') || hasPermission('leadership'))) ||
      (currentUser?.category === 'administrator' && (hasPermission('teachers') || hasPermission('leadership')))
    )
  );

  const canSeeStudents = Boolean(currentUser && !isBigAdmin && isDirectorUser && hasPermission('students'));
  const canSeeSettings = Boolean(currentUser && !isBigAdmin && isDirectorUser && (hasPermission('teachers') || hasPermission('schedules') || hasPermission('classes') || hasPermission('leadership')));
  const canSeeTeacherAttendance = Boolean(currentUser && !isBigAdmin && (isDirectorUser || currentUser?.role === 'inspector'));
  const canSeeReports = Boolean(currentUser && !isBigAdmin && (isDirectorUser || currentUser?.role === 'inspector'));

  // Tizimga kirilganda /login yoki / dan mos sahifaga yo'naltirish
  React.useEffect(() => {
    if (!currentUser) {
      if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
        window.history.replaceState({ path: '/login' }, '', '/login');
      }
      return;
    }
    if (currentPath === '/login' || (typeof window !== 'undefined' && window.location.pathname === '/login')) {
      let p = '/director';
      if (currentUser.role === 'bigadmin' || isBigAdmin) p = '/bigadmin';
      else if (currentUser.role === 'inspector') p = '/duty';
      else if (currentUser.role === 'class_teacher') p = '/class-teacher';
      else if (currentUser.role === 'subject_teacher') p = '/subject-teacher';
      else if (currentUser.role === 'monitor') p = '/monitor';
      navigateTo(p);
    }
  }, [currentUser, currentPath, isBigAdmin]);

  // BigAdmin faqat /bigadmin sahifasida bo'ladi, boshqa ichki maktab sahifalariga o'ta olmaydi
  React.useEffect(() => {
    if (!currentUser) return;
    if (isBigAdmin && (activeTab !== 'bigadmin' || currentPath !== '/bigadmin')) {
      navigateTo('/bigadmin');
    }
  }, [currentUser, isBigAdmin, activeTab, currentPath, navigateTo]);

  // Direktor bo'lmagan foydalanuvchilar (masalan, sinf rahbari) uchun faqat o'z kabinetini ochish
  React.useEffect(() => {
    if (!currentUser) return;
    const allowedForInspector = currentUser?.role === 'inspector' && (activeTab === 'reports' || activeTab === 'teacher_attendance' || activeTab === 'technical_attendance');
    if (!isBigAdmin && !isDirectorUser && !allowedForInspector && activeTab !== 'main') {
      navigateTo(currentPath || '/director');
    }
  }, [currentUser?.id, currentUser?.role, isDirectorUser, isBigAdmin, activeTab]);

  if (!currentUser) {
    return <LoginModal />;
  }

  return (
    <div className="min-h-screen min-w-[250px] flex bg-slate-100 dark:bg-slate-950 text-slate-800 dark:text-slate-100 antialiased overflow-x-hidden transition-colors">
      {/* Chap Sidebar */}
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(v => !v)}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />

      {/* O'ng asosiy ustun: Navbar + Kontent + Footer */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Yuqori panel */}
        <Navbar onOpenMobileSidebar={() => setMobileSidebarOpen(true)} />

        {/* Asosiy qism */}
        <main className={`flex-1 w-full mx-auto ${currentUser?.role === 'monitor' ? 'max-w-none px-2 sm:px-6 py-2 sm:py-3' : 'max-w-7xl px-2 sm:px-4 py-3 sm:py-4'}`}>
          {isBigAdmin ? (
            <BigAdminDashboard />
          ) : (
            <>
              {activeTab === 'directory' && canSeeStudents && <StudentDirectory />}
              {activeTab === 'student_attendance' && canSeeStudents && <StudentAttendanceHistoryView />}
              {activeTab === 'settings' && canSeeSettings && <SchoolSettings />}
              {activeTab === 'teacher_attendance' && canSeeTeacherAttendance && <TeacherAttendanceView />}
              {activeTab === 'technical_attendance' && canSeeTeacherAttendance && <TechnicalStaffAttendanceView />}
              {activeTab === 'reports' && canSeeReports && <AttendanceReportView />}
              {(activeTab === 'main' || 
                (!canSeeStudents && activeTab === 'directory') || 
                (!canSeeStudents && activeTab === 'student_attendance') || 
                (!canSeeSettings && activeTab === 'settings') || 
                (!canSeeTeacherAttendance && activeTab === 'teacher_attendance') ||
                (!canSeeTeacherAttendance && activeTab === 'technical_attendance') ||
                (!canSeeReports && activeTab === 'reports')) && (
                <>
                  {(currentUser?.role === 'director' || currentUser?.isDirector || currentUser?.category === 'leadership' || currentUser?.category === 'administrator') && <DirectorDashboard />}
                  {currentUser?.role === 'inspector' && <InspectorAttendance />}
                  {currentUser?.role === 'class_teacher' && <ClassTeacherView />}
                  {currentUser?.role === 'subject_teacher' && <TeacherJournal />}
                  {currentUser?.role === 'monitor' && <SchoolMonitor />}
                </>
              )}
            </>
          )}
        </main>

        {/* Footer */}
        <footer className="bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 py-3 text-center text-[11px] text-slate-400 dark:text-slate-500 transition-colors">
          SmartMaktab CRM • Maktab Davomat va Boshqaruv Tizimi
        </footer>
      </div>

      {/* Jonli bildirishnoma toast */}
      <Toast />

      {/* Maktab lokal Wi-Fi ogohlantirish modali (Direktor va Navbatchi uchun) */}
      <LocalNetworkModal />
    </div>
  );
};

export default function App() {
  return (
    <SchoolProvider>
      <MainLayout />
    </SchoolProvider>
  );
}
