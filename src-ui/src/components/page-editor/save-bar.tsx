import { useState } from 'react';
import { Loader2, Redo2, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';

export interface PdfStatus {
  /** A new PDF is being made. */
  updating: boolean;
  /** Why the new PDF could not be made. */
  renderError: string | null;
  pages: number | null;
  pageTarget: number;
  /** Something to say about the PDF: after a save, while it is made, or when it failed. */
  show: boolean;
}

export interface SaveBarProps {
  /** Whether an input method is in the middle of a word in the page. */
  composing?: { current: boolean };
  /** Typed text, or a save nobody answered. */
  unsaved: boolean;
  saving: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** Visitors download the new PDF as soon as it is made. */
  publish: boolean;
  conflict: boolean;
  notice: string;
  problems: { path: string; text: string }[];
  /** The page could not be drawn again. */
  drawFailed: boolean;
  pdf: PdfStatus;
  onUndo: () => void;
  onRedo: () => void;
  onDiscard: () => void;
  onSave: () => void;
  onSaveInstead: () => void;
  onLoadStored: () => void;
  onTryDraw: () => void;
  onMakePdf: () => void;
}

function pdfSentence(pdf: PdfStatus): string {
  if (pdf.updating) return 'Updating the PDF…';
  if (pdf.renderError) return pdf.renderError;
  if (pdf.pages != null && pdf.pages > pdf.pageTarget) {
    return `The PDF has ${pdf.pages} pages; you asked for ${pdf.pageTarget}. Nothing was shortened.`;
  }
  return pdf.pages != null
    ? `The PDF is up to date: ${pdf.pages} ${pdf.pages === 1 ? 'page' : 'pages'}.`
    : 'The PDF is up to date.';
}

// A button that cannot act now keeps the focus (aria-disabled), and a press does not take the cursor out of the page.
// In the middle of a word of an input method the press does take it: that ends the word, and it is kept.
function soft(off: boolean, composing?: { current: boolean }) {
  const keep = (e: { preventDefault: () => void }) => {
    if (!composing?.current) e.preventDefault();
  };
  return {
    'aria-disabled': off || undefined,
    onPointerDown: keep,
    onMouseDown: keep,
    className: off ? 'opacity-50' : undefined,
  } as const;
}

/** The sticky bar at the foot of a page that can be edited. */
export function SaveBar(p: SaveBarProps) {
  const [asking, setAsking] = useState<'discard' | 'load' | null>(null);
  const visible =
    p.unsaved || p.canUndo || p.canRedo || p.saving || p.conflict || !!p.notice || p.problems.length > 0 || p.drawFailed || p.pdf.show;
  if (!visible) return null;

  return (
    <div
      className="sticky bottom-0 z-10 -mx-6 space-y-2 border-t bg-background/95 px-6 py-3 shadow-[0_-2px_8px_rgba(0,0,0,0.06)] backdrop-blur"
      data-testid="save-bar"
    >
      <div className="flex flex-nowrap items-center gap-2">
        {p.unsaved && <span className="mr-auto text-sm font-medium">Not saved yet</span>}
        {!p.unsaved && <span className="mr-auto" />}
        {/* Not `disabled`: a disabled button drops the focus (after Save by keyboard it fell to nowhere),
            and a press with the pointer must not take the cursor out of the page. */}
        <Button variant="outline" size="sm" aria-label="Undo" title="Undo" {...soft(!p.canUndo, p.composing)}
          onClick={() => p.canUndo && p.onUndo()}>
          <Undo2 className="h-4 w-4 sm:mr-1" />
          <span className="hidden sm:inline">Undo</span>
        </Button>
        <Button variant="outline" size="sm" aria-label="Redo" title="Redo" {...soft(!p.canRedo, p.composing)}
          onClick={() => p.canRedo && p.onRedo()}>
          <Redo2 className="h-4 w-4 sm:mr-1" />
          <span className="hidden sm:inline">Redo</span>
        </Button>
        <Button variant="outline" size="sm" {...soft(!p.unsaved || p.saving, p.composing)}
          onClick={() => p.unsaved && !p.saving && setAsking('discard')}>
          Discard
        </Button>
        <Button size="sm" {...soft(!p.unsaved || p.saving || p.conflict, p.composing)}
          onClick={() => p.unsaved && !p.saving && !p.conflict && p.onSave()}>
          {p.saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          {p.publish ? 'Save and publish' : 'Save'}
        </Button>
      </div>

      {p.publish && p.unsaved && (
        <p className="text-xs text-muted-foreground">Visitors to your portfolio download this PDF.</p>
      )}

      {p.conflict && (
        <div className="space-y-2 rounded-md border border-destructive/40 p-3 text-sm">
          <p>This resume was changed somewhere else since you opened it. Your changes are still here, not saved.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setAsking('load')} disabled={p.saving}>
              Load the stored one
            </Button>
            <Button variant="outline" size="sm" onClick={p.onSaveInstead} disabled={p.saving}>
              Save mine instead
            </Button>
          </div>
        </div>
      )}

      {p.problems.length > 0 && (
        <ul role="alert" className="list-disc space-y-1 pl-5 text-sm text-destructive">
          {p.problems.map((x, i) => (
            <li key={i}>{x.text}</li>
          ))}
        </ul>
      )}

      {p.notice && (
        <p role="alert" className="text-sm text-destructive">
          {p.notice}
        </p>
      )}

      {p.drawFailed && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          The page could not be drawn again. Your text is kept.
          <Button variant="outline" size="sm" onClick={p.onTryDraw}>
            Try again
          </Button>
        </p>
      )}

      <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {p.pdf.show && (
          <>
            {p.pdf.updating && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>{pdfSentence(p.pdf)}</span>
            {p.pdf.renderError && !p.pdf.updating && (
              <Button variant="outline" size="sm" onClick={p.onMakePdf}>
                Make the PDF again
              </Button>
            )}
          </>
        )}
      </div>

      <Dialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{asking === 'load' ? 'Load the stored one?' : 'Discard your changes?'}</DialogTitle>
            <DialogDescription>
              {asking === 'load'
                ? 'Your changes here are thrown away, and the stored resume is shown instead.'
                : 'What you typed since the last save is thrown away.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(null)}>
              Keep my changes
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const what = asking;
                setAsking(null);
                if (what === 'load') p.onLoadStored();
                else p.onDiscard();
              }}
            >
              {asking === 'load' ? 'Load the stored one' : 'Discard'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
