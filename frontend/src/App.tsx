import { Demo } from './lab/Demo';
import { Shared } from './lab/Share';
import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ModelStatusProvider } from './contexts/ModelStatusContext';
import { StatusProvider } from './contexts/StatusContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { ViewProvider } from './contexts/ViewContext';
import { AdminUserPage } from './pages/AdminUserPage';
import { Studio } from './pages/Studio';
import { ArenaPage } from './pages/ArenaPage';
import { ChangelogPage } from './pages/ChangelogPage';
import { SkillCenterPage } from './pages/SkillCenterPage';
import { ChatPage } from './pages/ChatPage';
import { DailyReportsPage } from './pages/DailyReportsPage';
import { DashboardPage } from './pages/DashboardPage';
import { DeploymentsPage } from './pages/DeploymentsPage';
import { GuidePage } from './pages/GuidePage';
import { HelpPage } from './pages/HelpPage';
import { HandoffsPage } from './pages/HandoffsPage';
import { ProjectsPage } from './pages/ProjectsPage';
import InstructionsPage from './pages/InstructionsPage';
import { IssuesPage } from './pages/IssuesPage';
import { KnowledgePage } from './pages/KnowledgePage';
import { LoginPage } from './pages/LoginPage';
import { MarketPage } from './pages/MarketPage';
import { ModelProviderPage } from './pages/ModelProviderPage';
import { MyTasksPage } from './pages/MyTasksPage';
import { OpsPage } from './pages/OpsPage';
import { ReportsPage } from './pages/ReportsPage';
import { RequirementsPage } from './pages/RequirementsPage';
import { SddFactoryPage } from './pages/SddFactoryPage';
import { SettingsPage } from './pages/SettingsPage';
import { StatsPage } from './pages/StatsPage';
import { TerminalPage } from './pages/TerminalPage';
import { WorkspacePage } from './pages/WorkspacePage';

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
        <Route path="models" element={<ModelProviderPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
};

export function App() {
  return (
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
  );
}

export default App;
