import React, { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Activity,
  Car,
  History,
  LayoutDashboard,
  Menu,
  Moon,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { formatLifecycleLabel } from '../../utils/adapterPresentation';
import { PWAInstallButton } from '../pwa/PWAInstallButton';
import { OfflineIndicator } from '../pwa/OfflineIndicator';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/garage', label: 'My Garage', icon: Car, end: false },
  { to: '/diagnostics', label: 'Diagnostics', icon: Activity, end: false },
  { to: '/history', label: 'History', icon: History, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
];

function getPageTitle(pathname: string): string {
  if (pathname === '/') return 'Dashboard';
  if (pathname === '/garage') return 'My Garage';
  if (pathname.startsWith('/garage/')) return 'Vehicle Compatibility Profile';
  if (pathname.startsWith('/diagnostics')) return 'Diagnostics';
  if (pathname.startsWith('/sessions/')) return 'Diagnostic Session Details';
  if (pathname.startsWith('/history')) return 'History';
  if (pathname.startsWith('/settings')) return 'Settings';
  return 'KurumaDiag';
}

export const AppShell: React.FC = () => {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const location = useLocation();
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const lifecycleState = useAppStore((s) => s.lifecycleState);
  const detailedConnectionStage = useAppStore((s) => s.detailedConnectionStage);
  const adapterInfo = useAppStore((s) => s.adapterInfo);

  const pageTitle = getPageTitle(location.pathname);

  const connectionText = formatLifecycleLabel(
    lifecycleState,
    adapterInfo.adapterKind,
    detailedConnectionStage
  );

  const connectionColor =
    lifecycleState === 'ready'
      ? 'text-emerald-700 dark:text-emerald-400'
      : lifecycleState === 'connecting' ||
        lifecycleState === 'connected' ||
        lifecycleState === 'initializing' ||
        lifecycleState === 'disconnecting'
      ? 'text-blue-700 dark:text-blue-400'
      : lifecycleState === 'error'
      ? 'text-rose-700 dark:text-rose-400'
      : 'text-slate-600 dark:text-slate-400';

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-[#0B0E17] dark:text-slate-100">
      {/* Desktop Left Sidebar */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827] lg:flex">
        <div className="flex h-14 items-center border-b border-slate-200 px-5 dark:border-slate-800">
          <NavLink
            to="/"
            className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap"
          >
            KurumaDiag
          </NavLink>
        </div>

        <nav aria-label="Primary navigation" className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-400'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
          <p className="font-medium text-slate-700 dark:text-slate-300">
            Milestone 2 Simulator
          </p>
          <p className="mt-1 leading-relaxed">
            All ECU reads and trouble codes are simulated locally. No real vehicle writes.
          </p>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 flex w-64 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4 dark:border-slate-800">
              <span className="font-display text-base font-bold text-slate-900 dark:text-slate-100">
                KurumaDiag
              </span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav aria-label="Mobile navigation" className="flex-1 space-y-1 p-3">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    onClick={() => setMobileNavOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                        isActive
                          ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-400'
                          : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/70'
                      }`
                    }
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6 dark:border-slate-800 dark:bg-[#111827]">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate font-display text-sm font-semibold text-slate-900 sm:text-base dark:text-slate-100">
              {pageTitle}
            </h1>
            <span className="hidden text-slate-300 sm:inline dark:text-slate-700" aria-hidden="true">
              /
            </span>
            <span className={`hidden text-xs font-medium sm:inline whitespace-nowrap ${connectionColor}`}>
              {connectionText}
            </span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
              aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {theme === 'light' ? (
                <Moon className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Sun className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
            <PWAInstallButton variant="compact" />
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <Outlet />
        </main>
      </div>

      <OfflineIndicator />
    </div>
  );
};
