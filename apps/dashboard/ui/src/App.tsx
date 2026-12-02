import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { AuthProvider, useAuth } from './auth';
import { FeedbackProvider } from './components/feedback';
import Layout from './components/Layout';
import { Loading } from './components/ui';
import { OverviewProvider } from './lib/overview';
import Apps from './pages/Apps';
import Login from './pages/Login';
import Notifications from './pages/Notifications';
import Overview from './pages/Overview';
import Setup from './pages/Setup';
import Storage from './pages/Storage';
import Vpn from './pages/Vpn';

function RequireAuth({ children }: { children: ReactNode }) {
  const { authed } = useAuth();
  const loc = useLocation();
  if (authed === null)
    return (
      <div style={{ padding: 24 }}>
        <Loading label="Connecting to the box" />
      </div>
    );
  if (!authed) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.hash }} />;
  return <OverviewProvider>{children}</OverviewProvider>;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <FeedbackProvider>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route
              element={
                <RequireAuth>
                  <Layout />
                </RequireAuth>
              }
            >
              <Route index element={<Overview />} />
              <Route path="apps" element={<Apps />} />
              <Route path="storage" element={<Storage />} />
              <Route path="vpn" element={<Vpn />} />
              <Route path="setup" element={<Setup />} />
              <Route path="notifications" element={<Notifications />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </FeedbackProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
