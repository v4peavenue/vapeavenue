import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { 
  Home as HomeIcon,
  LayoutDashboard, 
  Package, 
  ShoppingCart, 
  History, 
  Settings, 
  LogOut, 
  Menu,
  X,
  User as UserIcon,
  TrendingUp,
  Users,
  BookOpen,
  Waves,
  Wallet,
  Clock,
  Wifi,
  WifiOff,
  Database,
  CloudOff,
  RefreshCw
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useLocations } from '../contexts/LocationContext';
import { auth, db } from '../lib/firebase';
import { logAction } from '@/lib/audit';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MapPin } from 'lucide-react';
import { cn } from '@/lib/utils';
import { motion, AnimatePresence } from 'motion/react';
import { Badge } from '@/components/ui/badge';
import greenVaporWave from '@/assets/images/green_vapor_wave_1786985245951.jpg';
import { SyncQueueSheet } from './SyncQueueSheet';
import {
  DbUploadStatus,
  QueuedTransaction,
  getDbUploadStatus,
  publishPendingSyncBeacon,
  startSyncQueueMonitor,
  subscribeDbUploadStatus,
  subscribeSyncQueue,
} from '@/lib/syncQueue';
import { useRemotePendingSync } from '@/hooks/useRemotePendingSync';

const navItems = [
  { name: 'Home', path: '/home', icon: HomeIcon, roles: ['admin', 'manager', 'staff'] },
  { name: 'POS', path: '/pos', icon: ShoppingCart, roles: ['admin', 'manager', 'staff'] },
  { name: 'Dashboard', path: '/dashboard', icon: LayoutDashboard, roles: ['admin'] },
  { name: 'Inventory', path: '/inventory', icon: Package, roles: ['admin', 'manager', 'staff'] },
  { name: 'Purchasing', path: '/purchasing', icon: ShoppingCart, roles: ['admin', 'manager'] },
  { name: 'Directory', path: '/directory', icon: BookOpen, roles: ['admin', 'manager', 'staff'] },
  { name: 'Sales', path: '/sales', icon: History, roles: ['admin', 'manager', 'staff'] },
  { name: 'Reports', path: '/reports', icon: TrendingUp, roles: ['admin'] },
  { name: 'Finance', path: '/finance', icon: Wallet, roles: ['admin', 'manager', 'staff'] },
  { name: 'Attendance', path: '/attendance', icon: Clock, roles: ['admin', 'manager', 'staff'] },
  { name: 'System', path: '/settings', icon: Settings, roles: ['admin', 'manager', 'staff'] },
];

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { profile, user, isAdmin, isManager } = useAuth();
  const { locations, selectedLocationId, setSelectedLocationId } = useLocations();
  const location = useLocation();
  const navigate = useNavigate();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = React.useState(false);
  const [isOnline, setIsOnline] = React.useState(navigator.onLine);
  const [pendingCount, setPendingCount] = React.useState(0);
  const [pendingPromoCount, setPendingPromoCount] = React.useState(0);
  const [pendingRequestsCount, setPendingRequestsCount] = React.useState(0);
  const [queuedItems, setQueuedItems] = React.useState<QueuedTransaction[]>([]);
  const [isSyncingQueue, setIsSyncingQueue] = React.useState(false);
  const [isSyncSheetOpen, setIsSyncSheetOpen] = React.useState(false);
  const [dbStatus, setDbStatus] = React.useState<DbUploadStatus>(() => getDbUploadStatus());
  const { otherDevices, totalPendingItems: remotePendingCount } = useRemotePendingSync(Boolean(isAdmin && user?.uid));

  React.useEffect(() => {
    if (!profile) return;
    
    const roleLower = (profile.role || '').toLowerCase().trim();
    const canViewSales = isAdmin || isManager || ['admin', 'manager', 'staff'].includes(roleLower);
    if (!canViewSales) return;

    const q = query(collection(db, 'sales'), where('status', 'in', ['pending', 'pending_total_approval', 'pending_promo_approval']));
    const qPromo = query(collection(db, 'sales'), where('status', '==', 'pending_promo_approval'));
    
    const unsubscribe = onSnapshot(q, (snapshot) => {
      let count = snapshot.docs.length;
      if (selectedLocationId !== 'all') {
        count = snapshot.docs.filter(doc => doc.data().locationId === selectedLocationId).length;
      }
      setPendingCount(count);
    }, (err) => {
      console.warn("Failed to listen to pending sales for badge:", err);
    });

    const unsubscribePromo = onSnapshot(qPromo, (snapshot) => {
      let count = snapshot.docs.length;
      if (selectedLocationId !== 'all') {
        count = snapshot.docs.filter(doc => doc.data().locationId === selectedLocationId).length;
      }
      setPendingPromoCount(count);
    }, (err) => {
      console.warn("Failed to listen to pending promo approvals for badge:", err);
    });

    // Listen to pending attendance requests for admins/managers
    let unsubscribeRequests = () => {};
    if (isAdmin || isManager) {
      const qRequests = query(collection(db, 'attendanceRequests'), where('status', '==', 'pending'));
      unsubscribeRequests = onSnapshot(qRequests, (snapshot) => {
        setPendingRequestsCount(snapshot.docs.length);
      }, (err) => {
        console.warn("Failed to listen to pending attendance requests for badge:", err);
      });
    } else {
      setPendingRequestsCount(0);
    }

    return () => {
      unsubscribe();
      unsubscribePromo();
      unsubscribeRequests();
    };
  }, [profile, isAdmin, isManager, selectedLocationId]);

  React.useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  React.useEffect(() => {
    const unsubscribe = subscribeSyncQueue((items, syncing) => {
      setQueuedItems(items);
      setIsSyncingQueue(syncing);
    });
    const unsubStatus = subscribeDbUploadStatus((nextStatus) => {
      setDbStatus(nextStatus);
    });
    const stopMonitor = startSyncQueueMonitor();
    return () => {
      unsubscribe();
      unsubStatus();
      stopMonitor();
    };
  }, []);

  // Publish compact zero-read status beacon to users/{uid} when local queue changes
  React.useEffect(() => {
    const uid = user?.uid || profile?.id;
    if (!uid || !isOnline) return;
    const fallbackBranchName =
      locations.find((l) => l.id === profile?.locationId)?.name ||
      (selectedLocationId !== 'all' ? locations.find((l) => l.id === selectedLocationId)?.name : null) ||
      null;
    publishPendingSyncBeacon({
      uid,
      userName: profile?.name || user?.email?.split('@')[0] || 'Staff',
      fallbackBranchName,
      items: queuedItems,
    }).catch(() => {});
  }, [queuedItems, user?.uid, profile?.id, profile?.name, profile?.locationId, selectedLocationId, locations, isOnline]);

  const handleLogout = async () => {
    try {
      const actor = profile || (user ? {
        id: user.uid,
        email: user.email || '',
        name: user.displayName || user.email?.split('@')[0] || 'Staff',
        role: 'staff' as const,
      } : null);
      if (actor) {
        await Promise.race([
          logAction(actor, 'LOGOUT', 'User logged out').catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]);
      }
    } catch (e) {
      console.warn("Logout audit log error:", e);
    }
    try {
      await auth.signOut();
    } catch (e) {
      console.warn("Auth signout error:", e);
    }
    window.location.href = '/login';
  };

  const NavContent = () => (
    <div className="flex flex-col h-full bg-gradient-to-b from-[#1C2D4E] via-[#15233D] to-[#0A1221] text-[#FDFCF8] border-r border-white/5">
      <div className="p-5 flex items-center gap-2.5">
        <div className="w-9 h-9 bg-gradient-to-br from-[#e5c05c] to-[#D4AF37] rounded-xl flex items-center justify-center shadow-md shadow-amber-500/10">
          <Waves className="w-5 h-5 text-primary" />
        </div>
        <div className="flex flex-col">
          <span className="text-xl font-bold tracking-tight font-heading leading-none text-white">Agos</span>
          <span className="text-[9px] text-[#D4AF37] font-black tracking-widest uppercase mt-0.5 opacity-90">Local-First ERP</span>
        </div>
      </div>

      <div className="px-4 mb-3 space-y-2">
        <div className="bg-white/5 p-2.5 rounded-xl border border-white/10 backdrop-blur-sm">
          <div className="flex items-center gap-2 mb-1.5 px-0.5">
            <MapPin className="w-3 h-3 text-[#D4AF37]" />
            <span className="text-[9px] font-black text-white/50 uppercase tracking-wider">Active Location</span>
          </div>
          <Select 
            value={selectedLocationId} 
            onValueChange={setSelectedLocationId}
            disabled={!isAdmin && !isManager}
          >
            <SelectTrigger className="w-full bg-white/10 border-white/10 h-8 text-xs font-semibold text-white hover:bg-white/20 transition-colors">
              <SelectValue>
                {selectedLocationId === 'all' ? 'All Locations' : (locations.find(l => l.id === selectedLocationId)?.name || 'Select Location')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="bg-primary text-white border-white/10">
              {(isAdmin || isManager) && <SelectItem value="all">All Locations</SelectItem>}
              {locations.map(loc => (
                <SelectItem key={loc.id} value={loc.id}>{loc.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="bg-emerald-500/10 p-2.5 rounded-xl border border-emerald-500/20">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-1.5">
              <Database className="w-3 h-3 text-emerald-400" />
              <span className="text-[9px] font-bold text-white/70 uppercase tracking-wider">Local Repository</span>
            </div>
            {isOnline ? (
              <Badge variant="outline" className="h-4 bg-emerald-500/25 text-emerald-400 border-emerald-500/20 text-[8px] font-black px-1.5 rounded-sm flex items-center gap-1">
                <Wifi className="w-2 h-2" />
                SYNCED
              </Badge>
            ) : (
              <Badge variant="outline" className="h-4 bg-amber-500/25 text-amber-400 border-amber-500/20 text-[8px] font-black px-1.5 rounded-sm flex items-center gap-1">
                <WifiOff className="w-2 h-2" />
                OFFLINE
              </Badge>
            )}
          </div>
        </div>
      </div>
      
      <nav className="flex-1 px-3 space-y-0.5 mt-1 overflow-y-auto custom-scrollbar">
        {navItems
          .filter(item => {
            const currentRole = isAdmin ? 'admin' : ((profile?.role || 'staff').toLowerCase().trim());
            return item.roles.includes(currentRole as any) || 
                   (isManager && item.roles.includes('manager')) ||
                   (isAdmin && item.roles.includes('admin'));
          })
          .map((item) => {
            const isActive = location.pathname === item.path;
            const displayName = (item.path === '/settings' && !isAdmin) ? 'Profile' : item.name;
            const showPendingBadge = item.path === '/sales' && (isAdmin || isManager) && pendingCount > 0;
            const showPromoDot = isAdmin && item.path === '/sales' && pendingPromoCount > 0;
            const showPendingRequestBadge = item.path === '/attendance' && (isAdmin || isManager) && pendingRequestsCount > 0;
            return (
              <Link
                key={item.path}
                to={item.path}
                onClick={() => setIsMobileMenuOpen(false)}
                className={cn(
                  "flex items-center gap-2.5 px-3 py-2 rounded-lg transition-all duration-300 group relative overflow-hidden",
                  isActive 
                    ? "bg-gradient-to-r from-[#e5c05c] to-[#D4AF37] text-primary shadow-md shadow-amber-500/10 font-bold" 
                    : "text-white/60 hover:bg-white/5 hover:text-white"
                )}
              >
                <div className="relative">
                  <item.icon className={cn("w-4 h-4 transition-transform duration-300 group-hover:scale-110", isActive ? "text-primary stroke-[2.5px]" : "text-white/40 group-hover:text-white")} />
                  {showPromoDot && (
                    <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-rose-500 rounded-full ring-2 ring-[#1C2D4E] animate-pulse" />
                  )}
                </div>
                <span className="font-semibold text-xs">{displayName}</span>
                {showPendingBadge && (
                  <span className="ml-auto inline-flex items-center justify-center px-1.5 py-0.5 text-[9px] font-black leading-none text-white bg-rose-500 rounded-sm animate-pulse shadow-sm">
                    {pendingCount}
                  </span>
                )}
                {showPendingRequestBadge && (
                  <span className="ml-auto inline-flex items-center justify-center px-1.5 py-0.5 text-[9px] font-black leading-none text-white bg-rose-500 rounded-sm animate-pulse shadow-sm">
                    {pendingRequestsCount}
                  </span>
                )}
                {isActive && !showPendingBadge && !showPendingRequestBadge && (
                  <motion.div 
                    layoutId="activeNav"
                    className="ml-auto w-1 h-1 rounded-full bg-primary" 
                  />
                )}
              </Link>
            );
          })}
      </nav>

      <div className="p-4 mt-auto">
        <div className="bg-white/5 rounded-xl p-3 mb-2 border border-white/10">
          <div className="flex items-center gap-2.5 mb-2.5">
            <div className="w-8 h-8 bg-white/10 rounded-full flex items-center justify-center shadow-sm border border-white/10">
              <UserIcon className="w-4 h-4 text-white/70" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-bold text-white truncate leading-none mb-0.5">{profile?.name || user?.email?.split('@')[0]}</p>
              <p className="text-[9px] text-[#D4AF37] font-bold uppercase tracking-wider">{isAdmin ? 'Admin' : (profile?.role || 'Staff')}</p>
            </div>
          </div>
          <Button 
            variant="ghost" 
            className="w-full justify-start gap-2.5 text-white/55 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg h-8 transition-colors px-2 text-xs"
            onClick={handleLogout}
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="text-[11px] font-bold">Logout</span>
          </Button>
        </div>
      </div>
    </div>
  );

  const isHomePage = location.pathname === '/' || location.pathname === '/home';

  return (
    <div className={cn(
      "flex flex-col bg-[#E6ECF5] text-slate-800 font-sans relative",
      isHomePage ? "h-screen max-h-screen overflow-hidden" : "min-h-screen overflow-x-hidden"
    )}>

      {/* Ambient Green Smoke Atmospheric Background */}
      <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden select-none">
        <img 
          src={greenVaporWave} 
          alt="Vape Avenue Green Smoke Ambient" 
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover opacity-[0.16] mix-blend-multiply filter contrast-125 saturate-150 scale-105"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#E6ECF5]/60 via-[#E6ECF5]/40 to-[#E6ECF5]/80" />
      </div>

      {/* Top Header Navigation Bar (Hidden on Home page) */}
      {!isHomePage && (
        <header className="sticky top-0 z-40 w-full bg-[#E6ECF5]/90 backdrop-blur-md text-slate-800 border-b border-[#D1D9E6]/80 shadow-xs">
          <div className="w-full px-3 sm:px-4 lg:px-6 py-2.5">
            <div className="flex items-center justify-between gap-3">
              
              {/* Left: Brand Logo & Store Badge */}
              <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
                <Link to="/home" className="flex items-center gap-2.5 group">
                  <div className="w-9 h-9 neu-btn rounded-xl flex items-center justify-center text-emerald-600 group-hover:scale-105 transition-transform">
                    <Waves className="w-5 h-5" />
                  </div>
                  <div className="flex flex-col hidden sm:flex">
                    <span className="text-base sm:text-lg font-black tracking-tight font-heading leading-none text-slate-800">AGOS</span>
                    <span className="text-[8px] text-emerald-700 font-black tracking-wider uppercase mt-0.5 whitespace-nowrap">Store Portal</span>
                  </div>
                </Link>
              </div>

              {/* Center: Inset Navigation Tray on Tablet & Desktop */}
              <div className="hidden md:flex items-center gap-2 max-w-[60vw] lg:max-w-none">
                <div className="flex items-center neu-inset rounded-lg p-1 md:p-1.5 gap-0.5 md:gap-1 xl:gap-1.5 overflow-x-auto custom-scrollbar">
                {navItems
                  .filter(item => {
                    const currentRole = isAdmin ? 'admin' : (profile?.role || 'staff');
                    return item.roles.includes(currentRole as any) || 
                           (isManager && item.roles.includes('manager')) ||
                           (isAdmin && item.roles.includes('admin'));
                  })
                  .map((item) => {
                    const isActive = location.pathname === item.path;
                    const displayName = (item.path === '/settings' && !isAdmin) ? 'Profile' : item.name;

                    const showPendingBadge = item.path === '/sales' && (isAdmin || isManager) && pendingCount > 0;
                    const showPromoDot = isAdmin && item.path === '/sales' && pendingPromoCount > 0;
                    const showPendingRequestBadge = item.path === '/attendance' && (isAdmin || isManager) && pendingRequestsCount > 0;

                    return (
                      <Link
                        key={item.path}
                        to={item.path}
                        className={cn(
                          "flex items-center gap-1 md:gap-1.5 px-2.5 md:px-3 lg:px-3.5 py-1 md:py-1.5 rounded-md text-[11px] md:text-xs font-bold transition-all whitespace-nowrap relative shrink-0",
                          isActive 
                            ? "bg-white text-emerald-700 shadow-sm border border-emerald-300 font-black" 
                            : "text-slate-600 hover:text-slate-900 hover:bg-white/40"
                        )}
                      >
                        <item.icon className={cn("w-3.5 h-3.5", isActive ? "text-emerald-600" : "text-slate-500")} />
                        <span>{displayName}</span>

                        {showPromoDot && (
                          <span className="w-2 h-2 bg-rose-500 rounded-full animate-pulse ml-0.5" />
                        )}
                        {showPendingBadge && (
                          <span className="px-1.5 py-0.5 text-[9px] font-black bg-rose-500 text-white rounded-sm shadow-xs">
                            {pendingCount}
                          </span>
                        )}
                        {showPendingRequestBadge && (
                          <span className="px-1.5 py-0.5 text-[9px] font-black bg-rose-500 text-white rounded-sm shadow-xs">
                            {pendingRequestsCount}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>

                {/* Database Upload Status Light right beside the menu */}
                <button
                  type="button"
                  onClick={() => setIsSyncSheetOpen(true)}
                  title={
                    dbStatus.state === 'quota'
                      ? 'Red light: Database daily limit reached — cannot upload right now. New entries save locally.'
                      : !isOnline || dbStatus.state === 'offline'
                        ? 'Amber light: Offline — new entries save locally.'
                        : 'Green light: Database ready to accept uploads.'
                  }
                  className={cn(
                    "h-8 px-2.5 rounded-full flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider shrink-0 transition-all cursor-pointer border shadow-xs",
                    dbStatus.state === 'quota'
                      ? "bg-rose-50 border-rose-300 text-rose-700 hover:bg-rose-100"
                      : !isOnline || dbStatus.state === 'offline'
                        ? "bg-amber-50 border-amber-300 text-amber-700 hover:bg-amber-100"
                        : "bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100"
                  )}
                >
                  <span
                    className={cn(
                      "w-2.5 h-2.5 rounded-full shrink-0",
                      dbStatus.state === 'quota'
                        ? "bg-rose-600 ring-2 ring-rose-300 animate-pulse"
                        : !isOnline || dbStatus.state === 'offline'
                          ? "bg-amber-500 ring-2 ring-amber-200"
                          : "bg-emerald-500 ring-2 ring-emerald-200"
                    )}
                  />
                  <span className="hidden xl:inline whitespace-nowrap">
                    {dbStatus.state === 'quota'
                      ? 'Limit Hit'
                      : !isOnline || dbStatus.state === 'offline'
                        ? 'Offline'
                        : 'Upload OK'}
                  </span>
                </button>
              </div>

              {/* Right: Location Selector, Status & User Profile matching screenshot */}
              <div className="hidden sm:flex items-center gap-1.5 md:gap-2.5 shrink-0">
                {/* Location Select */}
                <div className="w-24 sm:w-28 md:w-32 lg:w-36">
                  <Select 
                    value={selectedLocationId} 
                    onValueChange={setSelectedLocationId}
                    disabled={!isAdmin && !isManager}
                  >
                    <SelectTrigger className="w-full neu-btn h-8 md:h-9 rounded-xl text-[11px] md:text-xs font-bold text-slate-700 hover:text-slate-900 px-2.5 md:px-3 border-0">
                      <SelectValue>
                        {selectedLocationId === 'all' ? 'All Stores' : (locations.find(l => l.id === selectedLocationId)?.name || 'Select Location')}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent className="bg-[#E6ECF5] text-slate-800 rounded-xl border-0 neu-flat-lg">
                      {(isAdmin || isManager) && <SelectItem value="all">All Stores</SelectItem>}
                      {locations.map(loc => (
                        <SelectItem key={loc.id} value={loc.id}>{loc.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Admin Cross-Device Pending Alert */}
                {isAdmin && otherDevices.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsSyncSheetOpen(true)}
                    className="h-8 md:h-9 px-2.5 md:px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-[10px] md:text-[11px] font-black flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                    title="Other users/branches have un-uploaded local data"
                  >
                    <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                    <span>{remotePendingCount} Remote</span>
                  </button>
                )}

                {/* Pending Sync Queue Trigger */}
                {queuedItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsSyncSheetOpen(true)}
                    className="h-8 md:h-9 px-2.5 md:px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[10px] md:text-[11px] font-black flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                    title="View and sync locally queued transactions"
                  >
                    {isSyncingQueue ? (
                      <RefreshCw className="w-3 h-3 animate-spin" />
                    ) : (
                      <CloudOff className="w-3.5 h-3.5" />
                    )}
                    <span>{queuedItems.length} Pending</span>
                  </button>
                )}

                {/* Offline / Synced Badge */}
                {isOnline ? (
                  <Badge
                    variant="outline"
                    onClick={() => setIsSyncSheetOpen(true)}
                    className="h-8 md:h-9 neu-btn text-emerald-600 text-[10px] md:text-[11px] font-black px-2 md:px-3 rounded-xl flex items-center gap-1 md:gap-1.5 border-0 shadow-xs cursor-pointer"
                    title="Open sync queue"
                  >
                    <Wifi className="w-3 md:w-3.5 h-3 md:h-3.5 text-emerald-600" />
                    <span>SYNCED</span>
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    onClick={() => setIsSyncSheetOpen(true)}
                    className="h-8 md:h-9 neu-btn text-amber-600 text-[10px] md:text-[11px] font-black px-2 md:px-3 rounded-xl flex items-center gap-1 md:gap-1.5 border-0 shadow-xs cursor-pointer"
                    title="Open sync queue"
                  >
                    <WifiOff className="w-3 md:w-3.5 h-3 md:h-3.5 text-amber-600" />
                    <span>OFFLINE</span>
                  </Badge>
                )}

                {/* User Dropdown / Logout */}
                <div className="flex items-center gap-2 md:gap-2.5 pl-2 md:pl-2.5 border-l border-[#D1D9E6]/70">
                  <div className="text-right hidden md:block">
                    <p className="text-xs font-black text-slate-900 truncate leading-tight max-w-[100px] lg:max-w-[120px]">{profile?.name || user?.email?.split('@')[0]}</p>
                    <p className="text-[9px] text-emerald-700 font-black uppercase tracking-wider">{isAdmin ? 'ADMIN' : (profile?.role || 'STAFF')}</p>
                  </div>
                  <Button 
                    variant="ghost" 
                    size="icon"
                    className="h-8 md:h-9 w-8 md:w-9 neu-btn text-slate-700 hover:text-rose-600 rounded-xl transition-colors cursor-pointer"
                    onClick={handleLogout}
                    title="Logout"
                  >
                    <LogOut className="w-3.5 md:w-4 h-3.5 md:h-4" />
                  </Button>
                </div>
              </div>

              {/* Mobile Menu Trigger + Status Light */}
              <div className="flex items-center gap-2 md:hidden">
                <button
                  type="button"
                  onClick={() => setIsSyncSheetOpen(true)}
                  title={
                    dbStatus.state === 'quota'
                      ? 'Database limit reached — cannot upload'
                      : !isOnline || dbStatus.state === 'offline'
                        ? 'Offline'
                        : 'Ready to upload'
                  }
                  className={cn(
                    "h-9 w-9 rounded-lg flex items-center justify-center border shadow-xs",
                    dbStatus.state === 'quota'
                      ? "bg-rose-50 border-rose-300"
                      : !isOnline || dbStatus.state === 'offline'
                        ? "bg-amber-50 border-amber-300"
                        : "bg-emerald-50 border-emerald-200"
                  )}
                >
                  <span
                    className={cn(
                      "w-3 h-3 rounded-full",
                      dbStatus.state === 'quota'
                        ? "bg-rose-600 ring-2 ring-rose-300 animate-pulse"
                        : !isOnline || dbStatus.state === 'offline'
                          ? "bg-amber-500 ring-2 ring-amber-200"
                          : "bg-emerald-500 ring-2 ring-emerald-200"
                    )}
                  />
                </button>
                {queuedItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsSyncSheetOpen(true)}
                    className="h-9 px-2.5 rounded-lg bg-amber-500 text-white text-[10px] font-black flex items-center gap-1 shadow-xs"
                  >
                    {isSyncingQueue ? (
                      <RefreshCw className="w-3 h-3 animate-spin" />
                    ) : (
                      <CloudOff className="w-3.5 h-3.5" />
                    )}
                    <span>{queuedItems.length}</span>
                  </button>
                )}
                <Sheet open={isMobileMenuOpen} onOpenChange={setIsMobileMenuOpen}>
                  <SheetTrigger render={<Button variant="ghost" className="neu-btn text-slate-700 h-9 w-9 p-0 flex items-center justify-center rounded-lg" />}>
                    <Menu className="w-5 h-5" />
                  </SheetTrigger>
                  <SheetContent side="top" className="p-0 bg-[#E6ECF5] text-slate-800 border-b border-[#D1D9E6] max-h-[85vh] overflow-y-auto">
                    <div className="p-4 space-y-4">
                      <div className="flex items-center justify-between pb-3 border-b border-[#D1D9E6]/60">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 neu-btn rounded-lg flex items-center justify-center text-blue-600">
                            <Waves className="w-4 h-4" />
                          </div>
                          <span className="font-black text-lg font-heading text-slate-800">AGOS ERP</span>
                        </div>
                        <Badge variant="outline" className="neu-inset text-blue-600 text-xs font-bold rounded-md px-2.5 border-0">
                          {profile?.role || 'Staff'}
                        </Badge>
                      </div>

                      {/* Location Selector Mobile */}
                      <div className="space-y-1">
                        <label className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">Store Location</label>
                        <Select 
                          value={selectedLocationId} 
                          onValueChange={setSelectedLocationId}
                          disabled={!isAdmin && !isManager}
                        >
                          <SelectTrigger className="w-full neu-btn text-xs text-slate-700 rounded-lg border-0">
                            <SelectValue>
                              {selectedLocationId === 'all' ? 'All Locations' : (locations.find(l => l.id === selectedLocationId)?.name || 'Select Location')}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent className="bg-[#E6ECF5] text-slate-800 border-0">
                            {(isAdmin || isManager) && <SelectItem value="all">All Locations</SelectItem>}
                            {locations.map(loc => (
                              <SelectItem key={loc.id} value={loc.id}>{loc.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      {/* Mobile Navigation Links */}
                      <div className="grid grid-cols-2 gap-2 pt-2">
                        {navItems
                          .filter(item => {
                            const currentRole = isAdmin ? 'admin' : (profile?.role || 'staff');
                            return item.roles.includes(currentRole as any) || 
                                   (isManager && item.roles.includes('manager')) ||
                                   (isAdmin && item.roles.includes('admin'));
                          })
                          .map((item) => {
                            const isActive = location.pathname === item.path;
                            const displayName = (item.path === '/settings' && !isAdmin) ? 'Profile' : item.name;

                            return (
                              <Link
                                key={item.path}
                                to={item.path}
                                onClick={() => setIsMobileMenuOpen(false)}
                                className={cn(
                                  "flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold transition-all",
                                  isActive 
                                    ? "neu-primary-btn text-white font-black" 
                                    : "neu-btn text-slate-700 hover:text-blue-600"
                                )}
                              >
                                <item.icon className={cn("w-4 h-4", isActive ? "text-white" : "text-slate-500")} />
                                <span>{displayName}</span>
                              </Link>
                            );
                          })}
                      </div>

                      {/* Logout Button Mobile */}
                      <div className="pt-3 border-t border-[#D1D9E6]/60 flex items-center justify-between">
                        <span className="text-xs text-slate-600 font-bold">{profile?.name || user?.email}</span>
                        <Button 
                          variant="ghost" 
                          size="sm"
                          className="neu-btn text-rose-600 hover:text-rose-700 text-xs gap-1.5 rounded-full border-0"
                          onClick={handleLogout}
                        >
                          <LogOut className="w-3.5 h-3.5" /> Logout
                        </Button>
                      </div>
                    </div>
                  </SheetContent>
                </Sheet>
              </div>

            </div>
          </div>
        </header>
      )}

      {/* Main Page Content */}
      <main className={cn("flex-1 relative", isHomePage ? "h-screen max-h-screen overflow-hidden flex flex-col" : "")}>
        <AnimatePresence mode="wait">
          <motion.div
            key={location.pathname}
            initial={{ opacity: 0, y: 10, filter: 'blur(4px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -10, filter: 'blur(4px)' }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
            className={cn(
              "w-full",
              isHomePage ? "flex-1 h-full max-h-screen flex flex-col overflow-hidden" : "p-2.5 sm:p-3.5 md:p-4 lg:p-6 2xl:px-8 max-w-[1720px] mx-auto"
            )}
          >
            {children}
          </motion.div>
        </AnimatePresence>
      </main>

      <SyncQueueSheet
        open={isSyncSheetOpen}
        onOpenChange={setIsSyncSheetOpen}
        items={queuedItems}
        syncing={isSyncingQueue}
        isOnline={isOnline}
        dbStatus={dbStatus}
        isAdmin={isAdmin}
        remoteDevices={otherDevices}
      />
    </div>
  );
};
