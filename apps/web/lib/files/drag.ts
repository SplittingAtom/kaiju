/**
 * A workspace row being dragged (KOBE-304 tree, KOBE-374 composer). The drag carries its own
 * types, never `Files`, so the rail's upload zone and the composer's attachments ignore it and
 * files from the computer are never mistaken for it. Browsers hide a drag's data until the drop,
 * so whether it is a folder is a type of its own, readable while hovering.
 */

/** The dragged row's workspace path (relative to `/workspace`). */
export const TREE_DRAG_TYPE = "application/x-kaiju-workspace-path";
/** Present when the dragged row is a folder (folders move, but can't be mentioned). */
export const TREE_DRAG_FOLDER_TYPE = "application/x-kaiju-workspace-folder";

export interface DraggedRow {
  readonly path: string;
  readonly type: "file" | "dir";
}

const typesOf = (dt: DataTransfer | null): readonly string[] => Array.from(dt?.types ?? []);

/** Starts a row's drag: `movable` rows may move in the tree; every file may be mentioned. */
export function startRowDrag(dt: DataTransfer, row: DraggedRow, movable: boolean): void {
  dt.setData(TREE_DRAG_TYPE, row.path);
  if (row.type === "dir") dt.setData(TREE_DRAG_FOLDER_TYPE, "");
  dt.effectAllowed = movable ? "copyMove" : "copy";
}

/** True while the drag is a workspace row (not files from the computer, text or a link). */
export const carriesWorkspaceRow = (dt: DataTransfer | null): boolean =>
  typesOf(dt).includes(TREE_DRAG_TYPE);

/** True while the dragged workspace row is a folder. */
export const carriesWorkspaceFolder = (dt: DataTransfer | null): boolean =>
  typesOf(dt).includes(TREE_DRAG_FOLDER_TYPE);

/** The dropped row's path; only readable in the drop event. Empty when there is none. */
export const droppedRowPath = (dt: DataTransfer): string => dt.getData(TREE_DRAG_TYPE);

/**
 * A file of a project that is not mounted in the member's files (KOBE-590, FP4) is dragged with
 * this type instead of {@link TREE_DRAG_TYPE}: the composer takes the drop only to say why it is
 * refused (the file is not in the sandbox). The data is the refusal's message.
 */
export const UNMOUNTED_DRAG_TYPE = "application/x-kaiju-unmounted-project-file";

export function startUnmountedDrag(dt: DataTransfer, message: string, movable = false): void {
  dt.setData(UNMOUNTED_DRAG_TYPE, message);
  dt.effectAllowed = movable ? "copyMove" : "copy";
}

export const carriesUnmountedFile = (dt: DataTransfer | null): boolean =>
  typesOf(dt).includes(UNMOUNTED_DRAG_TYPE);

/** The refusal carried by the drag; only readable in the drop event. */
export const droppedUnmountedMessage = (dt: DataTransfer): string =>
  dt.getData(UNMOUNTED_DRAG_TYPE);

/**
 * The row being dragged on this page (KOBE-1206). My files, Projects and Shared Folders are trees of
 * their own, and a browser hides what a drag carries until the drop, so the tree under the pointer
 * reads here what it is and which tree it left.
 */
export interface RowDrag extends DraggedRow {
  /** The tree the row is from. */
  readonly tree: string;
  /** Why the folder under the pointer doesn't take it: said when the member lets go there. */
  refusal?: string | undefined;
}

let rowDrag: RowDrag | null = null;

export const setRowDrag = (drag: RowDrag): void => {
  rowDrag = drag;
};

/** The drag is over: why the folder it was let go over refused it, if it did. */
export const endRowDrag = (): string | undefined => {
  const refusal = rowDrag?.refusal;
  rowDrag = null;
  return refusal;
};

/** The pointer left a tree: what its folders would have said no longer matters. */
export const forgetRefusal = (): void => {
  if (rowDrag) rowDrag.refusal = undefined;
};

/** The row that `dt` carries, when its drag started on this page. */
export const rowDragOf = (dt: DataTransfer | null): RowDrag | null =>
  carriesWorkspaceRow(dt) || carriesUnmountedFile(dt) ? rowDrag : null;
