import { useEffect, useRef, type KeyboardEvent, type Ref } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Send, Square, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { MAX_MESSAGE, NEAR_LIMIT, type Turn } from '@/lib/chat';

export const NO_MODEL = 'No AI model is set up. Add a key and choose a model in Settings.';

export interface ChatPanelTurn extends Turn {
  /** Undo is offered under it: it is the newest step of the draft. */
  canUndo: boolean;
  /** Its change is the one tinted now. */
  canShow: boolean;
}

export interface ChatPanelProps {
  rootRef?: Ref<HTMLElement>;
  boxRef?: Ref<HTMLTextAreaElement>;
  turns: ChatPanelTurn[];
  /** The message of the request that runs: shown as the last one. */
  pending: string | null;
  box: string;
  onBox: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
  canSend: boolean;
  /** Why a message cannot be sent now, as a sentence; '' when it can. */
  whyNot: string;
  error: string;
  /** Three lines that go into the box when pressed. */
  examples: string[];
  /** What a thing the model made up is checked against: "in your profile". */
  checkWords: string;
  models: {
    state: 'loading' | 'none' | 'ready';
    options: { provider: string; label: string }[];
    provider: string;
    choose: (provider: string) => void;
  };
  onShow: () => void;
  onUndo: () => void;
  /** Something in the panel took the focus. */
  onFocusIn?: () => void;
}

const SettingsLink = () => (
  <Link to="/app/settings" className="underline">
    Settings
  </Link>
);

/**
 * The conversation beside a page that can be edited: what was asked, what was answered, and a box.
 * It knows nothing of what the page is; the page gives its examples and its words.
 */
export function ChatPanel(p: ChatPanelProps) {
  const log = useRef<HTMLDivElement>(null);
  // The list goes to its end when something is added.
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [p.turns.length, p.pending]);

  const running = p.pending !== null;
  const noModel = p.models.state === 'none';
  const needsChoice = p.models.state === 'ready' && !p.models.provider;
  const reason = p.whyNot || (needsChoice ? 'Choose a model first.' : p.models.state === 'loading' ? 'Looking for your AI model.' : '');
  const count = p.box.length;

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    // The Enter that ends a word an input method is in the middle of is not a send.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (!running && p.canSend) p.onSend();
  };

  return (
    <section
      ref={p.rootRef}
      aria-labelledby="chat-title"
      onFocusCapture={p.onFocusIn}
      className="flex min-h-0 flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground xl:max-h-[calc(100vh-2rem)]"
      data-testid="chat-panel"
    >
      <h3 id="chat-title" className="text-base font-semibold">
        Ask for a change
      </h3>

      {noModel ? (
        <p className="text-sm text-muted-foreground">
          No AI model is set up. Add a key and choose a model in <SettingsLink />.
        </p>
      ) : (
        <>
          <div
            ref={log}
            role="log"
            aria-live="polite"
            aria-label="The conversation"
            className="min-h-[4rem] max-h-80 space-y-3 overflow-y-auto pr-1 xl:max-h-none xl:flex-1"
          >
            {p.turns.length === 0 && !running && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">Say what should be different. Nothing is stored until you save.</p>
                <div className="flex flex-col items-start gap-1.5">
                  {p.examples.map((text) => (
                    <Button key={text} type="button" variant="outline" size="sm" className="h-auto whitespace-normal py-1.5 text-left" onClick={() => p.onBox(text)}>
                      {text}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {p.turns.map((t) => (
              <div key={t.id} className="space-y-1.5" data-testid="chat-turn">
                <Said who="You" text={t.you} />
                <Said who="Answer" text={t.answer || (t.changed ? 'Done.' : 'Nothing was changed.')} />
                {t.undone && <p className="text-xs font-medium text-muted-foreground">Undone</p>}
                {t.removed.length > 0 && <p className="break-words text-sm">Removed: {t.removed.join('; ')}</p>}
                {t.check.length > 0 && (
                  <p className="break-words text-sm font-medium text-amber-700 dark:text-amber-400">
                    Check this, it is neither in {p.checkWords} nor in what you wrote: {t.check.join('; ')}
                  </p>
                )}
                {t.changed && !t.undone && (t.canShow || t.canUndo) && (
                  <div className="flex flex-wrap gap-2">
                    {t.canShow && (
                      <Button type="button" variant="outline" size="sm" onClick={p.onShow}>
                        Show it
                      </Button>
                    )}
                    {t.canUndo && (
                      <Button type="button" variant="outline" size="sm" onClick={p.onUndo}>
                        <Undo2 className="mr-1 h-3.5 w-3.5" />
                        Undo
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
            {running && (
              <div className="space-y-1.5" data-testid="chat-pending">
                <Said who="You" text={p.pending ?? ''} />
                <p role="status" className="flex items-center gap-2 text-sm font-medium">
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                  Working…
                </p>
              </div>
            )}
          </div>

          {p.models.state === 'ready' && p.models.options.length > 1 && (
            <div className="space-y-1">
              <Label htmlFor="chat-model" className="text-xs">
                Model
              </Label>
              <select
                id="chat-model"
                value={p.models.provider}
                onChange={(e) => p.models.choose(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              >
                {!p.models.provider && <option value="">Choose a model</option>}
                {p.models.options.map((o) => (
                  <option key={o.provider} value={o.provider}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {p.error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {p.error}
              {p.error === NO_MODEL && (
                <>
                  {' '}
                  <SettingsLink />
                </>
              )}
            </p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="chat-box">Your message</Label>
            <Textarea
              id="chat-box"
              ref={p.boxRef}
              rows={3}
              value={p.box}
              onChange={(e) => p.onBox(e.target.value)}
              onKeyDown={onKeyDown}
              aria-describedby={`chat-hint${reason ? ' chat-why' : ''}${count >= NEAR_LIMIT ? ' chat-count' : ''}`}
              className="min-h-[4.5rem] resize-y"
            />
            <p id="chat-hint" className="text-xs text-muted-foreground">
              Enter sends. Shift and Enter make a new line.
            </p>
            {count >= NEAR_LIMIT && (
              <p id="chat-count" className="text-xs text-muted-foreground">
                {count.toLocaleString('en-US')} of {MAX_MESSAGE.toLocaleString('en-US')} characters
              </p>
            )}
            {reason && p.box.trim() !== '' && (
              <p id="chat-why" className="text-sm text-muted-foreground">
                {reason}
              </p>
            )}
          </div>

          {running ? (
            <Button type="button" variant="outline" onClick={p.onStop}>
              <Square className="mr-2 h-4 w-4" />
              Stop
            </Button>
          ) : (
            // Not `disabled`: a button that is off keeps the focus, and Enter in the box still works.
            <Button
              type="button"
              aria-disabled={!p.canSend || undefined}
              className={p.canSend ? undefined : 'opacity-50'}
              onClick={() => p.canSend && p.onSend()}
            >
              <Send className="mr-2 h-4 w-4" />
              Send
            </Button>
          )}
        </>
      )}
    </section>
  );
}

function Said({ who, text }: { who: 'You' | 'Answer'; text: string }) {
  return (
    <div className={who === 'You' ? 'rounded-md bg-muted px-3 py-2' : 'px-3 py-1'}>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{who}</p>
      <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">{text}</p>
    </div>
  );
}
