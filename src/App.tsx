import React, { useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { DashboardPage } from './pages/DashboardPage';
import { DiagnosticsPage } from './pages/DiagnosticsPage';
import { GaragePage } from './pages/GaragePage';
import { HistoryPage } from './pages/HistoryPage';
import { SessionDetailsPage } from './pages/SessionDetailsPage';
import { SettingsPage } from './pages/SettingsPage';
import { VehicleDetailsPage } from './pages/VehicleDetailsPage';
import { useAppStore } from './store/useAppStore';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60,
      retry: false,
      networkMode: 'always',
    },
  },
});

export default function App() {
  const initializeApp = useAppStore((s) => s.initializeApp);

  useEffect(() => {
    void initializeApp();
  }, [initializeApp]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/garage" element={<GaragePage />} />
            <Route path="/garage/:id" element={<VehicleDetailsPage />} />
            <Route path="/diagnostics" element={<DiagnosticsPage />} />
            <Route path="/sessions/:id" element={<SessionDetailsPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
