"use client";

import { Button, useEntityPanelControls } from "../../../ui/console";

/**
 * Cancel in a git side panel (KOBE-998): closes it the way Close does, so typed values (a token,
 * a key) ask "Discard your changes?" first; the fields unmount, and drop the secret, on close.
 */
export function CancelButton() {
  const { requestClose } = useEntityPanelControls();
  return <Button onClick={requestClose}>Cancel</Button>;
}
