import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type Ref, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Send, Square, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { MAX_MESSAGE, NEAR_LIMIT, pressGuard, type Turn } from '@/lib/chat';

export const NO_MODEL = 'No AI model is set up. Add a key and choose a model in Settings.';

/**
 * Where the panel stands beside the page: from this width of window on, beside it, under it below that.
 * The class names are written out whole, so that the style sheet has them.
 */
export const PLACES = {
  /** A resume: the page is narrow. */
  xl: {
    query: '(min-width: 1280px)',
    row: 'xl:flex xl:items-start xl:gap-6',
    left: 'xl:flex-1',
    aside: 'mt-4 xl:sticky xl:top-6 xl:mt-0 xl:w-80 xl:shrink-0',
    askButton: 'xl:sr-only xl:focus:not-sr-only xl:focus:h-9 xl:focus:px-4 xl:focus:py-2',
    panel: 'xl:max-h-[calc(100vh-3rem)]',
    log: 'xl:max-h-none xl:flex-1',
  },
  /** A site: its page falls to the phone layout under 768 px. */
  wide: {
    query: '(min-width: 1440px)',
    row: 'min-[1440px]:flex min-[1440px]:items-start min-[1440px]:gap-6',
    left: 'min-[1440px]:flex-1',
    aside: 'mt-4 min-[1440px]:sticky min-[1440px]:top-6 min-[1440px]:mt-0 min-[1440px]:w-80 min-[1440px]:shrink-0',
    askButton: 'min-[1440px]:sr-only min-[1440px]:focus:not-sr-only min-[1440px]:focus:h-9 min-[1440px]:focus:px-4 min-[1440px]:focus:py-2',
    panel: 'min-[1440px]:max-h-[calc(100vh-3rem)]',
    log: 'min-[1440px]:max-h-none min-[1440px]:flex-1',
  },
} as const;
export type Beside = keyof typeof PLACES;

export interface ChatPanelTurn extends Turn {
  /** Undo is offered under it: it is the newest step of the draft. */
  canUndo: boolean;
  /** Its change is the one tinted now. */
  canShow: boolean;
}

export interface ChatPanelProps {
  rootRef?: Ref<HTMLElement>;
  boxRef: RefObject<HTMLTextAreaElement>;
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
  /** The first line, before there is a conversation. */
  intro: string;
  /** Sentences that always stand above the conversation, small and muted. */
  standing?: string[];
  /** Where the panel stands in relation to the page. */
  beside: Beside;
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

  // Send and Stop stand in one place: the second click of a double click must not hit the other one.
  const appeared = useRef(0);
  const was = useRef(running);
  useEffect(() => {
    if (was.current !== running) {
      was.current = running;
      appeared.current = Date.now();
    }
  }, [running]);
  const justNow = () => Date.now() - appeared.current < pressGuard.ms;

  // The element that had the focus is gone (Undo, Stop, a Show it that went): the focus goes to the box, never to nowhere.
  const lastFocus = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const el = lastFocus.current;
    if (el && !el.isConnected) {
      lastFocus.current = null;
      const active = document.activeElement;
      if (!active || active === document.body) p.boxRef.current?.focus();
    }
  });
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
      onBlurCapture={(e) => {
        // Left on purpose (still in the page): the box must not take the focus back later.
        if (lastFocus.current === e.target && (e.target as Element).isConnected) lastFocus.current = null;
      }}
      onFocusCapture={(e) => {
        lastFocus.current = e.target as Element;
        p.onFocusIn?.();
      }}
      className={`flex min-h-0 flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground ${PLACES[p.beside].panel}`}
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
          {p.standing?.map((t) => (
            <p key={t} className="break-words text-xs text-muted-foreground">
              {t}
            </p>
          ))}
          <div
            ref={log}
            role="log"
            aria-live="polite"
            aria-label="The conversation"
            className={`min-h-[5rem] max-h-80 space-y-3 overflow-y-auto pr-1 ${PLACES[p.beside].log}`}
          >
            {p.turns.length === 0 && !running && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">{p.intro}</p>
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
                {(t.answer || t.changed) && <Said who="Answer" text={t.answer || 'Done.'} />}
                {!t.changed && <p className="px-3 text-xs text-muted-foreground">Nothing was changed in the page.</p>}
                {t.undone && <p className="text-xs font-medium text-muted-foreground">Undone</p>}
                {t.replaced && !t.undone && (
                  <p className="text-xs font-medium text-muted-foreground">The text was replaced since. This change may not be in the page any more.</p>
                )}
                {t.removed.length > 0 && <p className="break-words text-sm">Removed: {t.removed.join('; ')}</p>}
                {t.renamed.length > 0 && <p className="break-words text-sm">Renamed: {t.renamed.map((r) => `${r.from} is now ${r.to}`).join('; ')}</p>}
                {t.unmarked.length > 0 && (
                  <p className="break-words text-sm [overflow-wrap:anywhere]">Also changed, without a colour in the page: {t.unmarked.join('; ')}</p>
                )}
                {t.notShown.length > 0 && (
                  <p className="break-words text-sm [overflow-wrap:anywhere]">
                    Left out, because this page does not show it: {t.notShown.join('; ')}.
                  </p>
                )}
                {t.check.length > 0 && (
                  <p className="break-words text-sm font-medium text-amber-700 dark:text-amber-400">
                    Check this, it is neither in {p.checkWords} nor in what you wrote: {t.check.join('; ')}
                  </p>
                )}
                {t.changed && !t.undone && !t.replaced && (t.canShow || t.canUndo) && (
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
            <div className="shrink-0 space-y-1">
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
            <p role="alert" className="max-h-24 shrink-0 overflow-y-auto break-words text-sm text-destructive">
              {p.error}
              {p.error === NO_MODEL && (
                <>
                  {' '}
                  <SettingsLink />
                </>
              )}
            </p>
          )}

          <div className="shrink-0 space-y-1.5">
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
            <Button key="stop" type="button" variant="outline" onClick={() => !justNow() && p.onStop()}>
              <Square className="mr-2 h-4 w-4" />
              Stop
            </Button>
          ) : (
            // Not `disabled`: a button that is off keeps the focus, and Enter in the box still works.
            <Button
              key="send"
              type="button"
              aria-disabled={!p.canSend || undefined}
              className={p.canSend ? undefined : 'opacity-50'}
              onClick={() => p.canSend && !justNow() && p.onSend()}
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
