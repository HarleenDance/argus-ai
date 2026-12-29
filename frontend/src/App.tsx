import { Demo } from './lab/Demo';
import { Shared } from './lab/Share';
import React, { lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ModelStatusProvider } from './contexts/ModelStatusContext';
import { StatusProvider } from './contexts/StatusContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { ViewProvider } from './contexts/ViewContext';
import { DashboardPage } from './pages/DashboardPage';
import { LoginPage } from './pages/LoginPage';

function lazyNamed<TModule, TKey extends keyof TModule>(
  loader: () => Promise<TModule>,
  exportName: TKey,
) {
  return lazy(async () => {
    const mod = await loader();
    return { default: mod[exportName] as React.ComponentType };
  });
}

// Route-level code splitting: heavy pages (Monaco IDE, xterm SSH, Arena, Ops, etc.) load on demand
const AdminUserPage = lazyNamed(() => import('./pages/AdminUserPage'), 'AdminUserPage');
const Studio = lazyNamed(() => import('./pages/Studio'), 'Studio');
const ArenaPage = lazyNamed(() => import('./pages/ArenaPage'), 'ArenaPage');
const ChangelogPage = lazyNamed(() => import('./pages/ChangelogPage'), 'ChangelogPage');
const SkillCenterPage = lazyNamed(() => import('./pages/SkillCenterPage'), 'SkillCenterPage');
const ChatPage = lazyNamed(() => import('./pages/ChatPage'), 'ChatPage');
const DailyReportsPage = lazyNamed(() => import('./pages/DailyReportsPage'), 'DailyReportsPage');
const DeploymentsPage = lazyNamed(() => import('./pages/DeploymentsPage'), 'DeploymentsPage');
const GuidePage = lazyNamed(() => import('./pages/GuidePage'), 'GuidePage');
const HelpPage = lazyNamed(() => import('./pages/HelpPage'), 'HelpPage');
const HandoffsPage = lazyNamed(() => import('./pages/HandoffsPage'), 'HandoffsPage');
const ProjectsPage = lazyNamed(() => import('./pages/ProjectsPage'), 'ProjectsPage');
const InstructionsPage = lazy(() => import('./pages/InstructionsPage'));
const IssuesPage = lazyNamed(() => import('./pages/IssuesPage'), 'IssuesPage');
const KnowledgePage = lazyNamed(() => import('./pages/KnowledgePage'), 'KnowledgePage');
const MarketPage = lazyNamed(() => import('./pages/MarketPage'), 'MarketPage');
const DesktopPluginsPage = lazyNamed(() => import('./pages/DesktopPluginsPage'), 'DesktopPluginsPage');
const ModelProviderPage = lazyNamed(() => import('./pages/ModelProviderPage'), 'ModelProviderPage');
const MyTasksPage = lazyNamed(() => import('./pages/MyTasksPage'), 'MyTasksPage');
const OpsPage = lazyNamed(() => import('./pages/OpsPage'), 'OpsPage');
const ReportsPage = lazyNamed(() => import('./pages/ReportsPage'), 'ReportsPage');
const RequirementsPage = lazyNamed(() => import('./pages/RequirementsPage'), 'RequirementsPage');
const SddFactoryPage = lazyNamed(() => import('./pages/SddFactoryPage'), 'SddFactoryPage');
const SettingsPage = lazyNamed(() => import('./pages/SettingsPage'), 'SettingsPage');
const StatsPage = lazyNamed(() => import('./pages/StatsPage'), 'StatsPage');
const TerminalPage = lazyNamed(() => import('./pages/TerminalPage'), 'TerminalPage');
const WorkspacePage = lazyNamed(() => import('./pages/WorkspacePage'), 'WorkspacePage');

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500 dark:bg-[#09090b] dark:text-zinc-400">
        正在验证会话...
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
};

const AppRoutes: React.FC = () => {
  return (
      <Routes>
        <Route path="/try" element={<Demo />} />
        <Route path="/shared" element={<Shared />} />
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <AppShell />
            </ProtectedRoute>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="submissions" element={<Navigate to="/reports?mine=1" replace />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="reports/:id" element={<ReportsPage />} />
          <Route path="issues" element={<IssuesPage />} />
          <Route path="knowledge" element={<KnowledgePage />} />
          <Route path="stats" element={<StatsPage />} />
          <Route path="chat" element={<ChatPage />} />
          <Route path="chat/:sessionId" element={<ChatPage />} />
          <Route path="requirements" element={<RequirementsPage />} />
          <Route path="requirements/:id" element={<RequirementsPage />} />
          <Route path="my-tasks" element={<MyTasksPage />} />
          <Route path="handoffs/:id?" element={<HandoffsPage />} />
          <Route path="projects/:id?" element={<ProjectsPage />} />
          <Route path="daily-reports" element={<DailyReportsPage />} />
          <Route path="instructions" element={<InstructionsPage />} />
          <Route path="sdd" element={<SddFactoryPage />} />
          <Route path="studio" element={<Studio />} />
          <Route path="arena" element={<ArenaPage />} />
          <Route path="deployments" element={<DeploymentsPage />} />
          <Route path="deployments/:id" element={<DeploymentsPage />} />
          <Route path="ops" element={<OpsPage />} />
          <Route path="terminal" element={<TerminalPage />} />
          <Route path="workspace" element={<WorkspacePage />} />
          <Route path="changelog" element={<ChangelogPage />} />
          <Route path="guide" element={<GuidePage />} />
          <Route path="help" element={<HelpPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="admin/users" element={<AdminUserPage />} />
          <Route path="skills" element={<SkillCenterPage />} />
          <Route path="market" element={<MarketPage />} />
          <Route path="desktop-plugins" element={<DesktopPluginsPage />} />
          <Route path="models" element={<ModelProviderPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
  );
};

export function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <BrowserRouter>
          <AuthProvider>
            <ViewProvider>
              <StatusProvider>
                <ModelStatusProvider>
                  <AppRoutes />
                </ModelStatusProvider>
              </StatusProvider>
            </ViewProvider>
          </AuthProvider>
        </BrowserRouter>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
