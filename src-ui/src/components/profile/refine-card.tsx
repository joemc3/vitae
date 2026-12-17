import { useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ProfileDiffView } from '@/components/profile/proposal-diff';
import { useRefine } from '@/contexts/refine-context';
import { useSynthesis } from '@/contexts/synthesis-context';
import { useProfileForms } from '@/contexts/profile-forms-context';
import { diffProfile } from '@/lib/refine-diff';

export const MAX_INSTRUCTION = 4000;
const NEAR_LIMIT = 3600;

interface Props {
  /** The provider whose model answers; '' when none is chosen. */
  provider: string;
  /** How many models are set up in Settings. */
  models: number;
}

// The box that changes the profile in plain words. Asking saves nothing; what comes back is a
// proposal that is stored only when it is accepted.
export function RefineCard({ provider, models }: Props) {
  const refine = useRefine();
  const { synthesizing } = useSynthesis();
  const { hasOpen } = useProfileForms();
  const { instruction, running, proposal, accepting, acceptProblem, saved } = refine;

  const diff = useMemo(
    () => (proposal ? diffProfile(proposal.base, proposal.sections) : null),
    [proposal]
  );

  // Focus goes to a proposal that arrives and to the confirmation after Accept, but not to
  // one that was already there when the page was opened again.
  const heading = useRef<HTMLHeadingElement>(null);
  const confirmation = useRef<HTMLParagraphElement>(null);
  // Where focus goes when the button that had it is gone: after Discard and Stop to the box,
  // after asking to Stop.
  const box = useRef<HTMLTextAreaElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<'box' | 'stop' | null>(null);
  const seen = useRef({ proposal, saved });
  useEffect(() => {
    if (proposal && !seen.current.proposal) heading.current?.focus();
    if (saved && !seen.current.saved) confirmation.current?.focus();
    seen.current = { proposal, saved };
  }, [proposal, saved]);
  useEffect(() => {
    const want = focusNext.current;
    if (want === 'box' && !proposal && !running) box.current?.focus();
    else if (want === 'stop' && running) stopButton.current?.focus();
    else return;
    focusNext.current = null;
  }, [proposal, running]);
  const ask = () => {
    focusNext.current = 'stop';
    refine.ask(provider);
  };

  const whyNotAsk = synthesizing
    ? 'Asking is off while a new profile is being made.'
    : hasOpen
      ? 'Asking is off while a form is open. Save or cancel it first.'
      : models > 0 && !provider
        ? 'Choose a model at the top of the page first.'
        : '';
  const whyNotAccept = synthesizing
    ? 'Accept is off while a new profile is being made.'
    : hasOpen
      ? 'Accept is off while a form is open. Save or cancel it first.'
      : '';

  const count = instruction.length;
  const title = (
    <CardHeader className="pb-3">
      <CardTitle className="text-base">Change your profile in your own words</CardTitle>
    </CardHeader>
  );

  if (proposal && diff) {
    const none = Object.keys(proposal.sections).length === 0;
    const conflict = acceptProblem === 'conflict';
    return (
      <Card>
        {title}
        <CardContent className="space-y-4">
          <p className="text-sm">
            <span className="font-medium">You asked: </span>
            <span className="whitespace-pre-line break-words">{refine.asked}</span>
          </p>

          <h3 ref={heading} tabIndex={-1} className="font-medium outline-none">
            {none ? 'The AI proposed no change.' : 'Proposed changes'}
          </h3>
          {none ? (
            <p className="text-sm text-muted-foreground">Nothing was changed, and nothing needs saving.</p>
          ) : diff.sections.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              The proposal differs only in blanks and empty lists. Nothing you can see would change.
            </p>
          ) : (
            <ProfileDiffView diff={diff} other="Proposed" otherName="the proposal" />
          )}

          {proposal.note && (
            <p className="text-sm">
              <span className="font-medium">Note from the AI: </span>
              <span className="whitespace-pre-line break-words">{proposal.note}</span>
            </p>
          )}

          {accepting && (
            <p role="status" className="text-sm text-muted-foreground">
              Saving...
            </p>
          )}
          {refine.acceptError && (
            <Alert variant="destructive">
              <AlertDescription>{refine.acceptError}</AlertDescription>
            </Alert>
          )}
          {whyNotAccept && !none && (
            <p id="accept-why" className="text-sm text-muted-foreground">
              {whyNotAccept}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            {!none && !conflict && (
              <Button
                onClick={refine.accept}
                disabled={accepting || !!whyNotAccept}
                aria-describedby={whyNotAccept ? 'accept-why' : undefined}
              >
                Accept
              </Button>
            )}
            {conflict && (
              <Button onClick={ask} disabled={!provider || !!whyNotAsk}>
                Ask again
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                focusNext.current = 'box';
                refine.discard();
              }}
              disabled={accepting}
            >
              Discard
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      {title}
      <CardContent className="space-y-3">
        {saved && (
          <p ref={confirmation} tabIndex={-1} role="status" className="text-sm outline-none">
            {saved === 'doubt'
              ? 'Your profile is now as proposed. Earlier versions are listed at the foot of this page.'
              : 'Your profile was changed as proposed. The one before it is kept under "Earlier versions" at the foot of this page.'}
          </p>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="refine-instruction">What should change?</Label>
          <Textarea
            id="refine-instruction"
            ref={box}
            rows={4}
            maxLength={MAX_INSTRUCTION}
            value={instruction}
            readOnly={running}
            onChange={(e) => refine.setInstruction(e.target.value)}
            aria-describedby={`refine-hint${whyNotAsk ? ' refine-why' : ''}${count >= NEAR_LIMIT ? ' refine-count' : ''}`}
          />
          <p id="refine-hint" className="text-xs text-muted-foreground">
            For example: &quot;Make my summary two sentences shorter&quot; or &quot;Remove the Contoso position&quot;.
          </p>
          {count >= NEAR_LIMIT && (
            <p id="refine-count" className="text-xs text-muted-foreground">
              {count.toLocaleString('en-US')} of {MAX_INSTRUCTION.toLocaleString('en-US')} characters
            </p>
          )}
        </div>

        {models === 0 && (
          <p className="text-sm text-muted-foreground">
            Set up a model in <Link to="/app/settings" className="underline">Settings</Link> to ask for a proposal.
          </p>
        )}
        {whyNotAsk && !running && (
          <p id="refine-why" className="text-sm text-muted-foreground">
            {whyNotAsk}
          </p>
        )}
        {refine.error && (
          <Alert variant="destructive">
            <AlertDescription>{refine.error}</AlertDescription>
          </Alert>
        )}

        {running ? (
          <div className="space-y-2">
            <div role="status" className="flex items-center gap-2 text-sm font-medium">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>{refine.status}</span>
            </div>
            <p className="text-sm text-muted-foreground">Nothing is saved until you accept.</p>
            <Button
              ref={stopButton}
              variant="outline"
              onClick={() => {
                focusNext.current = 'box';
                refine.stop();
              }}
            >
              Stop
            </Button>
          </div>
        ) : (
          <Button
            onClick={ask}
            disabled={!instruction.trim() || !provider || !!whyNotAsk}
            aria-describedby={whyNotAsk ? 'refine-why' : undefined}
          >
            Ask for a proposal
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
