/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, lazy, useCallback, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LaunchSplashScreen } from './components/LaunchSplashScreen';
import { AppProvider, useApp } from './context/AppContext';

const AdminPortal = lazy(() =>
  import('./components/admin/AdminPortal').then((m) => ({ default: m.AdminPortal }))
);
const PublicWebsite = lazy(() =>
  import('./components/public/PublicWebsite').then((m) => ({ default: m.PublicWebsite }))
);

const AppRouter: React.FC = () => {
  const { isAdminView, authReady, stationsLoaded } = useApp();
  const [showSplash, setShowSplash] = useState(true);
  const handleSplashDone = useCallback(() => setShowSplash(false), []);

  const appReady = isAdminView ? authReady : stationsLoaded || authReady;

  return (
    <>
      <Suspense fallback={null}>
        {isAdminView ? <AdminPortal /> : <PublicWebsite />}
      </Suspense>
      {showSplash && <LaunchSplashScreen ready={appReady} onDone={handleSplashDone} />}
    </>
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
