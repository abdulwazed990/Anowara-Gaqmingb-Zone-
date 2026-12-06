/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AdminPortal } from './components/admin/AdminPortal';
import { PublicWebsite } from './components/public/PublicWebsite';
import { AppProvider, useApp } from './context/AppContext';

const AppRouter: React.FC = () => {
  const { isAdminView } = useApp();
  return isAdminView ? <AdminPortal /> : <PublicWebsite />;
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
