/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, lazy } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AppProvider, useApp } from './context/AppContext';

const AdminPortal = lazy(() =>
  import('./components/admin/AdminPortal').then((m) => ({ default: m.AdminPortal }))
);
const PublicWebsite = lazy(() =>
  import('./components/public/PublicWebsite').then((m) => ({ default: m.PublicWebsite }))
);

const BootFallback: React.FC = () => (
  <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center gap-3 p-6">
    <div className="w-9 h-9 rounded-xl bg-blue-600 flex items-center justify-center shadow-sm">
      <div className="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
    </div>
    <div className="text-xs font-bold tracking-wide text-slate-700">Anowara Gaming</div>
  </div>
);

const AppRouter: React.FC = () => {
  const { isAdminView } = useApp();
  return (
    <Suspense fallback={<BootFallback />}>
      {isAdminView ? <AdminPortal /> : <PublicWebsite />}
    </Suspense>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <AppRouter />
      </AppProvider>
    </ErrorBoundary>
  );
}
