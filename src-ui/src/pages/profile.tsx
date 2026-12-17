import { useState } from 'react';
import { useProfile } from '@/hooks/use-profile';
import { PhotoUpload } from '@/components/PhotoUpload';
import { useApiKeyStatuses } from '@/hooks/use-settings';
import { useSynthesis } from '@/contexts/synthesis-context';
import { useRefine } from '@/contexts/refine-context';
import { useProfileForms } from '@/contexts/profile-forms-context';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Sparkles, FileText, Loader2 } from 'lucide-react';
import { ProfileSection } from '@/components/profile/profile-section';
import { SECTIONS } from '@/components/profile/section-defs';
import { RefineCard } from '@/components/profile/refine-card';
import { EarlierVersions } from '@/components/profile/earlier-versions';

export default function ProfilePage() {
  const { data: profile, isLoading, error } = useProfile();
  const { hasOpen } = useProfileForms();
  const { data: apiKeyStatuses } = useApiKeyStatuses();
  const { synthesizing, status: synthStatus, error: synthError, start } = useSynthesis();
  const { running: asking, accepting } = useRefine();
  // The provider whose chosen model (Settings) to synthesize with.
  const [chosenProvider, setSelectedProvider] = useState('');

  const configuredProviders = apiKeyStatuses?.filter((s) => s.is_set && s.selected_model) || [];
  // With one model set up there is nothing to choose: it is the one.
  const selectedProvider = chosenProvider || (configuredProviders.length === 1 ? configuredProviders[0].provider : '');
  const refining = asking || accepting;

  const [confirming, setConfirming] = useState(false);
  const handleSynthesize = () => {
    if (selectedProvider) start(selectedProvider);
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <h2 className="text-2xl font-bold tracking-tight">Profile</h2>
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (!profile && error && (error as { response?: { status: number } })?.response?.status === 404) {
    return (
      <div className="space-y-6">
        <h2 className="text-2xl font-bold tracking-tight">Profile</h2>
        <Card>
          <CardContent className="flex flex-col items-center py-12 text-center">
            <FileText className="mb-3 h-10 w-10 text-muted-foreground" />
            <h3 className="mb-1 text-lg font-medium">No profile yet</h3>
            <p className="mb-4 text-sm text-muted-foreground">
              Upload documents first, then synthesize your profile using AI.
            </p>

            {configuredProviders.length > 0 && (
              <div className="flex items-center gap-2">
                <Select
                  value={selectedProvider}
                  onValueChange={setSelectedProvider}
                  disabled={synthesizing}
                >
                  <SelectTrigger className="w-64" aria-label="Model">
                    <SelectValue placeholder="Select a model" />
                  </SelectTrigger>
                  <SelectContent>
                    {configuredProviders.map((p) => (
                      <SelectItem key={p.provider} value={p.provider}>
                        {p.selected_model} ({p.provider})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button onClick={handleSynthesize} disabled={!selectedProvider || synthesizing}>
                  <Sparkles className="mr-2 h-4 w-4" />
                  {synthesizing ? 'Synthesizing...' : 'Synthesize Profile'}
                </Button>
              </div>
            )}

            {synthesizing && (
              <div role="status" className="mt-4 flex items-center gap-2 text-sm font-medium">
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
                <span>{synthStatus}</span>
              </div>
            )}
            {synthError && <p className="mt-3 text-sm text-destructive">{synthError}</p>}

            {configuredProviders.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Configure an API key in Settings first.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  if (error && !profile) {
    return (
      <div className="space-y-6">
        <h2 className="text-2xl font-bold tracking-tight">Profile</h2>
        <Alert variant="destructive">
          <AlertDescription>Failed to load profile.</AlertDescription>
        </Alert>
      </div>
    );
  }

  const data = profile?.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-2xl font-bold tracking-tight">Profile</h2>
        <div className="flex flex-wrap items-center gap-2">
          {synthesizing && (
            <Badge variant="secondary">
              <Loader2 className="mr-1 h-3 w-3 animate-spin" />
              {synthStatus}
            </Badge>
          )}
          <Select
            value={selectedProvider}
            onValueChange={setSelectedProvider}
            disabled={synthesizing}
          >
            <SelectTrigger className="w-52" aria-label="Model">
              <SelectValue placeholder="Select model" />
            </SelectTrigger>
            <SelectContent>
              {configuredProviders.map((p) => (
                <SelectItem key={p.provider} value={p.provider}>
                  {p.selected_model} ({p.provider})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            onClick={() => setConfirming(true)}
            disabled={!selectedProvider || synthesizing || hasOpen || refining}
            aria-describedby={hasOpen ? 'resynth-why' : refining ? 'resynth-refine-why' : undefined}
          >
            <Sparkles className="mr-2 h-4 w-4" />
            Re-synthesize
          </Button>
        </div>
      </div>

      {hasOpen && (
        <p id="resynth-why" className="text-sm text-muted-foreground">
          Re-synthesize is off while a form is open. Save or cancel it first: it replaces the whole profile.
        </p>
      )}

      {refining && !hasOpen && (
        <p id="resynth-refine-why" className="text-sm text-muted-foreground">
          {accepting
            ? 'Re-synthesize is off while a proposal is being saved.'
            : 'Re-synthesize is off while a proposal is being made.'}
        </p>
      )}

      {synthesizing && (
        <p role="status" className="text-sm text-muted-foreground">
          A new profile is being made. Editing is off until it is done.
        </p>
      )}

      {synthError && (
        <Alert variant="destructive">
          <AlertDescription>{synthError}</AlertDescription>
        </Alert>
      )}

      <RefineCard provider={selectedProvider} models={configuredProviders.length} />

      <PhotoUpload photoPath={profile?.photo_path ?? null} />

      {SECTIONS.map((def) => (
        <ProfileSection
          key={def.key}
          section={def.key}
          data={(data as Record<string, unknown> | undefined)?.[def.key]}
          groups={def.key === 'experience' ? profile?.experience_groups : undefined}
        />
      ))}

      {data && <EarlierVersions current={data} />}

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Re-synthesize your profile?</DialogTitle>
            <DialogDescription>
              This replaces your whole profile, including what you changed by hand.
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            The profile you have now is kept under &quot;Earlier versions&quot; at the foot of this page.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setConfirming(false);
                handleSynthesize();
              }}
            >
              Replace my profile
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
