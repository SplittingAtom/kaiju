/** Headings the Workbench moves focus to after a preview (Preview: Picked; Run recall: Recall). */
export const PICKED_HEADING = "workbench-picked";
export const RECALL_HEADING = "workbench-recall";

/** A memory's rows (Picked or Not picked first, then Recall): `data-workbench-item`. */
export const rowSelector = (itemId: string) => `[data-workbench-item="${itemId}"]`;
