import { useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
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
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
// A click with the pointer must not take the focus out of the page.
const keep = (e: { preventDefault: () => void }) => e.preventDefault();

interface BtnProps {
  label: string;
  tip?: string;
  icon?: ReactNode;
  text?: string;
  disabled: boolean;
  danger?: boolean;
  item: string;
  onClick: () => void;
  onHighlight: ToolbarProps['onHighlight'];
}

function Btn({ label, tip, icon, text, disabled, danger, item, onClick, onHighlight }: BtnProps) {
  const on = () => onHighlight({ path: item, danger });
  const off = () => onHighlight(null);
  return (
    <button
      type="button"
      aria-label={label}
      title={tip ?? label}
      disabled={disabled}
      onPointerDown={keep}
      onMouseDown={keep}
      onClick={onClick}
      onPointerEnter={on}
      onPointerLeave={off}
      onFocus={on}
      onBlur={off}
      className={
        'inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-md border bg-background px-2 text-xs ' +
        'hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-40 ' +
        (danger ? 'text-destructive' : '')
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

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setMenu(null);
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
      role="toolbar"
      aria-label="Edit the page"
      data-testid="page-toolbar"
      onKeyDown={onKeyDown}
      onFocusCapture={() => p.onFocusChange(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) p.onFocusChange(false);
      }}
      className="sticky top-0 z-20 -mx-1 flex max-h-20 flex-wrap items-center gap-x-3 gap-y-1 overflow-y-auto border-b bg-background/95 px-1 py-1 backdrop-blur md:h-11 md:max-h-none md:flex-nowrap md:overflow-x-auto md:overflow-y-hidden"
    >
      {!known ? (
        <span className="text-sm text-muted-foreground">Click a text to change it.</span>
      ) : (
        <>
          <span className="shrink-0 text-sm font-medium" data-testid="toolbar-where">
            {labelOf(shape, where)}
          </span>

          {lineKind && itemPath && (
            <Group name={lineWord}>
              <Btn label="Add below" tip="Add below (Enter)" icon={<Plus className="h-4 w-4" />} disabled={dis} item={where}
                onClick={() => ops.addBelow(where)} onHighlight={onHighlight} />
              <Btn label="Move up" tip="Move up (Alt+Up)" icon={<ArrowUp className="h-4 w-4" />} disabled={dis || lineKind.line === 0} item={where}
                onClick={() => ops.moveItem(where, -1)} onHighlight={onHighlight} />
              <Btn label="Move down" tip="Move down (Alt+Down)" icon={<ArrowDown className="h-4 w-4" />}
                disabled={dis || lineKind.line >= linesOf(content, entryPath ?? '', lineKind.field) - 1} item={where}
                onClick={() => ops.moveItem(where, 1)} onHighlight={onHighlight} />
              <Btn label="Remove" tip="Remove (Backspace in an empty line; Undo brings it back)" danger icon={<Trash2 className="h-4 w-4" />} disabled={dis} item={where}
                onClick={() => ops.remove(where)} onHighlight={onHighlight} />
            </Group>
          )}

          {entry && entryPath && !grouping && (
            <Group name={entryWord}>
              <Btn label="Add below" icon={<Plus className="h-4 w-4" />} disabled={dis} item={entryPath}
                onClick={() => ops.addBelow(entryPath)} onHighlight={onHighlight} />
              <Btn label="Move up" tip="Move up (Alt+Up)" icon={<ArrowUp className="h-4 w-4" />} disabled={dis || entry.index === 0} item={entryPath}
                onClick={() => ops.moveItem(entryPath, -1)} onHighlight={onHighlight} />
              <Btn label="Move down" tip="Move down (Alt+Down)" icon={<ArrowDown className="h-4 w-4" />}
                disabled={dis || entry.index >= listLength - 1} item={entryPath}
                onClick={() => ops.moveItem(entryPath, 1)} onHighlight={onHighlight} />
              <Btn label="Remove" tip="Remove (Undo brings it back)" danger icon={<Trash2 className="h-4 w-4" />} disabled={dis} item={entryPath}
                onClick={() => ops.remove(entryPath)} onHighlight={onHighlight} />
            </Group>
          )}

          {entry && entryPath && grouping && (
            <>
              <Group name={entryWord} note={several ? grouping.insideNote : undefined}>
                <Btn label={`Add at this ${grouping.word.toLowerCase()}`}
                  tip={`Add at this ${grouping.word.toLowerCase()}${several ? `. ${grouping.insideNote}` : ''}`}
                  icon={<Plus className="h-4 w-4" />} disabled={dis || gi < 0} item={entryPath}
                  onClick={() => ops.addToGroup(entry.section, entryPath)} onHighlight={onHighlight} />
                <Btn label="Remove" tip="Remove (Undo brings it back)" danger icon={<Trash2 className="h-4 w-4" />} disabled={dis} item={entryPath}
                  onClick={() => ops.remove(entryPath)} onHighlight={onHighlight} />
              </Group>
              <Group name={grouping.word}>
                <Btn label={`Add another ${grouping.word.toLowerCase()} below`} tip={`Add another ${grouping.word.toLowerCase()} below`}
                  icon={<Plus className="h-4 w-4" />} disabled={dis || gi < 0} item={entryPath}
                  onClick={() => ops.addGroup(entry.section, entry.index)} onHighlight={onHighlight} />
                <Btn label="Move up" tip="Move up (Alt+Up)" icon={<ArrowUp className="h-4 w-4" />} disabled={dis || gi <= 0} item={entryPath}
                  onClick={() => ops.moveGroup(entry.section, entry.index, -1)} onHighlight={onHighlight} />
                <Btn label="Move down" tip="Move down (Alt+Down)" icon={<ArrowDown className="h-4 w-4" />}
                  disabled={dis || gi < 0 || gi >= p.groups.length - 1} item={entryPath}
                  onClick={() => ops.moveGroup(entry.section, entry.index, 1)} onHighlight={onHighlight} />
              </Group>
            </>
          )}

          {missing.length > 0 && addTarget && (
            <Group name="Add">
              <Btn label="Add a field" tip="Add a field that is not on the page" icon={<Plus className="h-4 w-4" />} text="Add…"
                disabled={dis} item={addTarget} onClick={() => setMenu(menu === addTarget ? null : addTarget)} onHighlight={onHighlight} />
              {menu === addTarget && (
                <span role="menu" aria-label="Fields to add" className="flex items-center gap-1">
                  {missing.map((f) => (
                    <button
                      key={f}
                      type="button"
                      role="menuitem"
                      disabled={dis}
                      onPointerDown={keep}
                      onMouseDown={keep}
                      onClick={() => {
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
              icon={<Trash2 className="h-4 w-4" />} text="Remove section" disabled={dis} item={parts[0]}
              onClick={() => ops.remove(parts[0])} onHighlight={onHighlight} />
          )}
        </>
      )}
    </div>
  );
}
