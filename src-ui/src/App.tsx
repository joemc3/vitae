import { Routes, Route, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/auth-context';
import { SynthesisProvider } from '@/contexts/synthesis-context';
import { ProfileFormsProvider } from '@/contexts/profile-forms-context';
import { RefineProvider } from '@/contexts/refine-context';
import { DraftsProvider } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
import { AppLayout } from '@/layouts/app-layout';
import LoginPage from '@/pages/login';
import RegisterPage from '@/pages/register';
import DocumentsPage from '@/pages/documents';
import ProfilePage from '@/pages/profile';
import JobPostingsPage from '@/pages/job-postings';
import JobPostingNewPage from '@/pages/job-posting-new';
import JobPostingEditPage from '@/pages/job-posting-edit';
import SitesPage from '@/pages/sites';
import ResumesPage from '@/pages/resumes';
import ResumePage from '@/pages/resume';
import SitePage from '@/pages/site';
import SettingsPage from '@/pages/settings';

// Open Profile forms and unsaved drafts of resumes are kept for the person who is signed in; a proposal for a change to the
// profile lives in memory under the same person, and starts empty for the next one.
function WithForms({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  return (
    <ProfileFormsProvider personId={user!.id}>
      <DraftsProvider key={user!.id} personId={user!.id}>
        <ChatsProvider key={user!.id} personId={user!.id}>
          <RefineProvider key={user!.id}>{children}</RefineProvider>
        </ChatsProvider>
      </DraftsProvider>
    </ProfileFormsProvider>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading, unreachable, logout } = useAuth();

  if (isLoading) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        {unreachable && (
          <p role="status" className="text-sm text-muted-foreground">
            The server is not answering. You are still signed in; trying again every few seconds.
          </p>
        )}
        {unreachable && (
          // Signing out needs no server: the token goes and the sign-in page opens.
          <Button variant="outline" size="sm" onClick={logout}>
            Log out
          </Button>
        )}
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route
        path="/app"
        element={
          <ProtectedRoute>
            <SynthesisProvider>
              <WithForms>
                <AppLayout />
              </WithForms>
            </SynthesisProvider>
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="documents" replace />} />
        <Route path="documents" element={<DocumentsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="job-postings" element={<JobPostingsPage />} />
        <Route path="job-postings/new" element={<JobPostingNewPage />} />
        <Route path="job-postings/:id" element={<JobPostingEditPage />} />
        <Route path="sites" element={<SitesPage />} />
        <Route path="resumes" element={<ResumesPage />} />
        <Route path="resumes/:id" element={<ResumePage />} />
        <Route path="sites/:id" element={<SitePage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/app" replace />} />
    </Routes>
  );
}
