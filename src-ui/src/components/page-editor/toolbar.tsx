import { useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { HeldEvent } from './frame';
import { isLinePath, itemOf, labelOf, locate, missingFields, type Shape } from './draft';

export interface ToolbarOps {
  addBelow: (item: string) => unknown;
  moveItem: (item: string, dir: -1 | 1) => unknown;
  remove: (item: string) => unknown;
  addField: (path: string, field: string) => unknown;
  moveGroup: (section: string, index: number, dir: -1 | 1) => unknown;
  addGroup: (section: string, index: number) => unknown;
  addToGroup: (section: string, entryPath: string) => unknown;
}

export interface ToolbarProps {
  /** Whether an input method is in the middle of a word in the page. */
  composing?: { current: boolean };
  shape: Shape;
  /** The draft. */
  content: unknown;
  /** The text the cursor is in (or was in, while the strip has the focus), or null. */
  where: string | null;
  /** The page's groups of entries (its companies), as the view marks them. */
  groups: number[][];
  /** Locked, waiting for a new view, or somebody else is writing. */
  disabled: boolean;
  ops: ToolbarOps;
  /** The item a button is about, while it has the pointer or the focus. */
  onHighlight: (h: { path: string; danger?: boolean } | null) => void;
  /** Escape in the strip: back to the text. */
  onEscape: () => void;
  onFocusChange: (inside: boolean) => void;
  rootRef?: Ref<HTMLDivElement>;
  /** Waiting for a new view: keys typed while the strip has the focus go to `onHeld`. */
  holding?: boolean;
  onHeld?: (e: HeldEvent) => void;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

interface BtnProps {
  label: string;
  tip?: string;
  icon?: ReactNode;
  text?: string;
  disabled?: boolean;
  /** Not now (waiting, locked): looks disabled but keeps the focus, and a click does nothing. */
  busy?: boolean;
  danger?: boolean;
  item: string;
  onClick: () => void;
  onHighlight: ToolbarProps['onHighlight'];
}

interface MenuAria {
  'aria-expanded'?: boolean;
  'aria-controls'?: string;
  'aria-haspopup'?: 'menu';
}

function Btn({ label, tip, icon, text, disabled, busy, danger, item, onClick, onHighlight, buttonRef, aria }: BtnProps & { buttonRef?: Ref<HTMLButtonElement>; aria?: MenuAria }) {
  const on = () => onHighlight({ path: item, danger });
  const off = () => onHighlight(null);
  return (
    <button
      type="button"
      ref={buttonRef}
      {...aria}
      aria-label={label}
      title={tip ?? label}
      disabled={disabled}
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onClick();
      }}
      onPointerEnter={on}
      onPointerLeave={off}
      onFocus={on}
      onBlur={off}
      className={
        'inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-md border bg-background px-2 text-xs ' +
        'hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-40 aria-disabled:opacity-40 ' +
        (danger ? 'text-red-600 dark:text-red-400' : '')
      }
    >
      {icon}
      {text}
    </button>
  );
}

function Group({ name, note, children }: { name: string; note?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={name} title={note} className="flex shrink-0 items-center gap-1 border-l pl-2 first:border-l-0 first:pl-0">
      <span className="text-xs font-medium text-muted-foreground">{name}</span>
      {children}
    </div>
  );
}

function linesOf(content: unknown, entry: string, field: string): number {
  const [section, index] = entry.split('.');
  const root = content as Record<string, unknown> | null;
  const list = root?.[section];
  const e = Array.isArray(list) ? (list[Number(index)] as Record<string, unknown> | undefined) : undefined;
  const lines = e?.[field];
  return Array.isArray(lines) ? lines.length : 0;
}

/** The strip above the page: where the cursor is, and what can be done there. */
export function Toolbar(p: ToolbarProps) {
  const [menu, setMenu] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { shape, content, where, ops, onHighlight } = p;
  const parts = where ? where.split('.') : [];
  const section = parts[0] ? shape.sections[parts[0]] : undefined;
  const known = !!where && !!section;

  const line = known && isLinePath(shape, where) ? locate(shape, where) : null;
  const lineKind = line && line.kind === 'line' ? line : null;
  const itemPath = known ? itemOf(shape, where) : null;
  const entryLoc = itemPath ? locate(shape, itemPath.split('.').slice(0, 2).join('.')) : null;
  const entry = entryLoc && entryLoc.kind === 'entry' ? entryLoc : null;
  const entryPath = entry ? `${entry.section}.${entry.index}` : null;
  const header = section?.kind === 'entry';
  const dis = p.disabled;

  const listLength = entry
    ? ((content as Record<string, unknown> | null)?.[entry.section] as unknown[] | undefined)?.length ?? 0
    : 0;
  const grouping = entry ? section?.grouping : undefined;
  const gi = entry && grouping ? p.groups.findIndex((g) => g.includes(entry.index)) : -1;
  const several = gi >= 0 && p.groups[gi].length > 1;

  const missing = known ? missingFields(shape, content, header ? parts[0] : entryPath ?? '') : [];
  const fieldFor = (f: string) => section?.fields?.[f]?.label ?? f;
  const addTarget = header ? parts[0] : entryPath;

  const lineWord = lineKind ? cap(section?.fields?.[lineKind.field]?.item ?? 'line') : '';
  const entryWord = section?.item ?? 'Entry';

  // A press on a button must not take the focus out of the page. In the middle of a word of an input
  // method it does: that ends the word, and it is kept.
  const keep = (e: { preventDefault: () => void; target: EventTarget }) => {
    if (!p.composing?.current && (e.target as Element).closest?.('button')) e.preventDefault();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (p.holding && p.onHeld && !e.ctrlKey && !e.metaKey) {
      // What is typed while the new page is on its way goes into the draft. The button was
      // pressed before the wait began: only a key still held down (a repeat) belongs to the press.
      if (e.repeat && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        p.onHeld({ kind: 'enter' });
        return;
      }
      if (e.key.length === 1) {
        e.preventDefault();
        p.onHeld({ kind: 'insert', text: e.key });
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        p.onHeld(e.key === 'Backspace' ? { kind: 'back', word: e.altKey, repeat: e.repeat } : { kind: 'forward', word: e.altKey });
        return;
      }
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (menu) {
        // The first Escape closes the list and goes back to its button; the next one goes back to the text.
        setMenu(null);
        trigger.current?.focus();
        return;
      }
      p.onEscape();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const all = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      if (at < 0) return;
      e.preventDefault();
      all[(at + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length]?.focus();
    }
  };

  return (
    <div
      ref={p.rootRef}
      onPointerDown={keep}
      onMouseDown={keep}
      role="toolbar"
      aria-label="Edit the page"
      data-testid="page-toolbar"
      onKeyDown={onKeyDown}
      onFocusCapture={() => p.onFocusChange(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) p.onFocusChange(false);
      }}
      className="sticky top-0 z-20 -mx-1 flex h-12 flex-nowrap items-center gap-x-3 overflow-x-auto overflow-y-hidden border-b bg-background/95 px-1 py-1 backdrop-blur md:h-11"
    >
      {!known ? (
        <span className="text-sm text-muted-foreground">Click a text to change it.</span>
      ) : (
        <>
          <span className="shrink-0 text-sm font-medium max-sm:sr-only" data-testid="toolbar-where">
            {labelOf(shape, where)}
          </span>

          {lineKind && itemPath && (
            <Group name={lineWord}>
              <Btn label={`Add ${lineWord.toLowerCase()} below`} tip="Add below (Enter)" icon={<Plus className="h-4 w-4" />} busy={dis} item={where}
                onClick={() => ops.addBelow(where)} onHighlight={onHighlight} />
              <Btn label={`Move ${lineWord.toLowerCase()} up`} tip="Move up (Alt+Up)" icon={<ArrowUp className="h-4 w-4" />} disabled={lineKind.line === 0} busy={dis} item={where}
                onClick={() => ops.moveItem(where, -1)} onHighlight={onHighlight} />
              <Btn label={`Move ${lineWord.toLowerCase()} down`} tip="Move down (Alt+Down)" icon={<ArrowDown className="h-4 w-4" />}
                disabled={lineKind.line >= linesOf(content, entryPath ?? '', lineKind.field) - 1} busy={dis} item={where}
                onClick={() => ops.moveItem(where, 1)} onHighlight={onHighlight} />
              <Btn label={`Remove ${lineWord.toLowerCase()}`} tip="Remove (Backspace in an empty line; Undo brings it back)" danger icon={<Trash2 className="h-4 w-4" />} busy={dis} item={where}
                onClick={() => ops.remove(where)} onHighlight={onHighlight} />
            </Group>
          )}

          {entry && entryPath && !grouping && (
            <Group name={entryWord}>
              <Btn label={`Add ${entryWord.toLowerCase()} below`} icon={<Plus className="h-4 w-4" />} busy={dis} item={entryPath}
                onClick={() => ops.addBelow(entryPath)} onHighlight={onHighlight} />
              <Btn label={`Move ${entryWord.toLowerCase()} up`} tip="Move up (Alt+Up)" icon={<ArrowUp className="h-4 w-4" />} disabled={entry.index === 0} busy={dis} item={entryPath}
                onClick={() => ops.moveItem(entryPath, -1)} onHighlight={onHighlight} />
              <Btn label={`Move ${entryWord.toLowerCase()} down`} tip="Move down (Alt+Down)" icon={<ArrowDown className="h-4 w-4" />}
                disabled={entry.index >= listLength - 1} busy={dis} item={entryPath}
                onClick={() => ops.moveItem(entryPath, 1)} onHighlight={onHighlight} />
              <Btn label={`Remove ${entryWord.toLowerCase()}`} tip="Remove (Undo brings it back)" danger icon={<Trash2 className="h-4 w-4" />} busy={dis} item={entryPath}
                onClick={() => ops.remove(entryPath)} onHighlight={onHighlight} />
            </Group>
          )}

          {entry && entryPath && grouping && (
            <>
              <Group name={entryWord} note={several ? grouping.insideNote : undefined}>
                <Btn label={`Add ${entryWord.toLowerCase()} at this ${grouping.word.toLowerCase()}`}
                  tip={`Add at this ${grouping.word.toLowerCase()}${several ? `. ${grouping.insideNote}` : ''}`}
                  icon={<Plus className="h-4 w-4" />} disabled={gi < 0} busy={dis} item={entryPath}
                  onClick={() => ops.addToGroup(entry.section, entryPath)} onHighlight={onHighlight} />
                <Btn label={`Remove ${entryWord.toLowerCase()}`} tip="Remove (Undo brings it back)" danger icon={<Trash2 className="h-4 w-4" />} busy={dis} item={entryPath}
                  onClick={() => ops.remove(entryPath)} onHighlight={onHighlight} />
              </Group>
              <Group name={grouping.word}>
                <Btn label={`Add another ${grouping.word.toLowerCase()} below`} tip={`Add another ${grouping.word.toLowerCase()} below`}
                  icon={<Plus className="h-4 w-4" />} disabled={gi < 0} busy={dis} item={entryPath}
                  onClick={() => ops.addGroup(entry.section, entry.index)} onHighlight={onHighlight} />
                <Btn label={`Move ${grouping.word.toLowerCase()} up`} tip="Move up (Alt+Up)" icon={<ArrowUp className="h-4 w-4" />} disabled={gi <= 0} busy={dis} item={entryPath}
                  onClick={() => ops.moveGroup(entry.section, entry.index, -1)} onHighlight={onHighlight} />
                <Btn label={`Move ${grouping.word.toLowerCase()} down`} tip="Move down (Alt+Down)" icon={<ArrowDown className="h-4 w-4" />}
                  disabled={gi < 0 || gi >= p.groups.length - 1} busy={dis} item={entryPath}
                  onClick={() => ops.moveGroup(entry.section, entry.index, 1)} onHighlight={onHighlight} />
              </Group>
            </>
          )}

          {missing.length > 0 && addTarget && (
            <Group name="Add">
              <Btn label="Add a field" tip="Add a field that is not on the page" icon={<Plus className="h-4 w-4" />} text="Add…"
                busy={dis} item={addTarget} onClick={() => setMenu(menu === addTarget ? null : addTarget)} onHighlight={onHighlight}
                buttonRef={trigger} aria={{ 'aria-haspopup': 'menu', 'aria-expanded': menu === addTarget, 'aria-controls': 'toolbar-add-menu' }} />
              {menu === addTarget && (
                <span role="menu" id="toolbar-add-menu" aria-label="Fields to add" className="flex items-center gap-1">
                  {missing.map((f) => (
                    <button
                      key={f}
                      type="button"
                      role="menuitem"
                      aria-disabled={dis || undefined}
                      onClick={() => {
                        if (dis) return;
                        setMenu(null);
                        ops.addField(addTarget, f);
                      }}
                      className="inline-flex h-8 shrink-0 items-center rounded-md border bg-background px-2 text-xs hover:bg-accent disabled:opacity-40"
                    >
                      Add {fieldFor(f)}
                    </button>
                  ))}
                </span>
              )}
            </Group>
          )}

          {!header && (
            <Btn label="Remove section" tip={`Remove the section ${section?.label}. Undo brings it back.`} danger
              icon={<Trash2 className="h-4 w-4" />} text="Remove section" busy={dis} item={parts[0]}
              onClick={() => ops.remove(parts[0])} onHighlight={onHighlight} />
          )}
        </>
      )}
    </div>
  );
}
