---
title: Keyboard shortcuts and the command palette
summary: Every keyboard shortcut in Kaiju and how to use the command palette (Ctrl+K or Cmd+K) to search actions, threads, files and memory notes.
section: Reference
order: 1
audience: member
---

Almost everything in Kaiju can be done from the keyboard. The command palette finds any action,
thread, file or memory note by name, and a set of fixed shortcuts covers the most common actions. Shortcuts
cannot be changed.

## The command palette

Press **Ctrl+K** (**Cmd+K** on a Mac), or type `/search` in the message box, to open **Search
actions, threads, files and notes**. Type a few letters of what you want (an action like
"Archive", a thread's title, a file name, a note's path) and press Enter. Actions that cannot run
right now say why.

Under **Notes** the palette lists your own memory notes in this workspace and the notes of this
workspace's projects you can read, matched by their path (not by what they say). Each shows its
file name and where it lives (**My notes** or the project's name, then its folder); choosing one
opens it as a tab in the canvas. Other members' personal notes never appear. While memory
is turned off for the workspace there is no **Notes** group. The file and note searches share
one limit: if you search very fast for a while, the palette pauses searching for a few seconds.

Press **?** (when you are not typing in a text box) or type `/shortcuts` to see the shortcuts
sheet.

## Shortcuts

"Mod" is **Cmd** on a Mac and **Ctrl** elsewhere.

| Keys                               | Action                                                                |
| ---------------------------------- | --------------------------------------------------------------------- |
| Mod+K                              | Search actions, threads, files and notes                              |
| ?                                  | Keyboard shortcuts                                                    |
| Mod+Shift+O                        | New conversation (Mod+N also works when Kaiju is installed as an app) |
| Mod+B                              | Collapse or expand the Workspace Rail                                 |
| Mod+Shift+F                        | Open My Files in the Workspace Rail                                   |
| Mod+Shift+A                        | Show or hide the canvas                                               |
| Mod+Shift+,                        | Collapse or expand the canvas                                         |
| Mod+Shift+.                        | Collapse or expand the conversation                                   |
| Mod+Shift+D                        | Show or hide all details in the answers                               |
| Mod+[ and Mod+]                    | Previous and next conversation                                        |
| Mod+/                              | Go to the message box                                                 |
| Enter                              | Send (queued while the agent works)                                   |
| Shift+Enter                        | New line                                                              |
| Mod+Shift+Enter                    | Steer: pass the message to the running agent                          |
| Mod+.                              | Stop                                                                  |
| Mod+Shift+E, or Up in an empty box | Edit your last message                                                |
| Mod+Shift+L                        | Learn from this chat (new messages since the last pass)               |
| Mod+Alt+A                          | Go to the agent's question card, from the message box                 |
| Mod+Shift+X                        | Open the first app in the Workspace Rail (when you have picker apps)  |
| @                                  | Mention one of your files in the message                              |
| /                                  | Slash commands, at the start of the message box                       |

## Two conversations

With [two conversations in the column](../getting-started/layout.md#two-conversations-at-once),
these act on the one you last worked in (Alt is **Option** on a Mac). With one conversation, all
but Mod+Alt+\\ do nothing. AltGr (Ctrl+Alt on some keyboards) still types its characters.

| Keys       | Action                                                                    |
| ---------- | ------------------------------------------------------------------------- |
| Mod+Alt+1  | Go to the first conversation's message box (opens it if collapsed)        |
| Mod+Alt+2  | Go to the second conversation's message box (opens it if collapsed)       |
| Mod+Alt+\\ | Open a conversation in split: the command palette lists the conversations |
| Mod+Alt+X  | Close the focused pane; the other takes the whole column                  |
| Mod+Alt+.  | Collapse or expand the focused pane                                       |

## In the code editor

When the cursor is in a file's raw text, these work like in most code editors (they also appear in
the `?` sheet):

| Keys             | Action                                                              |
| ---------------- | ------------------------------------------------------------------- |
| Mod+S            | Save the file                                                       |
| Shift+Enter      | Run a `.py` file, or only the selected lines                        |
| Mod+Enter        | Run the whole `.py` file (in a notebook cell: run it)               |
| Mod+F            | Find (the panel has next, previous, Replace)                        |
| Mod+G            | Find next                                                           |
| Shift+Mod+G      | Find previous                                                       |
| Mod+Alt+F        | Replace: opens the panel in the Replace field                       |
| Mod+Alt+G        | Go to line (also `+5`, `-5`, `50%`, `12:4`)                         |
| Ctrl+Space       | Show completions (on a Mac also Alt+I)                              |
| Up, Down         | Move through the completions                                        |
| Tab or Enter     | Accept the selected completion                                      |
| Ctrl+Shift+Space | Python: the signature and docs of the name or call, from the kernel |
| Escape           | Close the find panel, the completions or the docs                   |

Completions also open by themselves while you type a name. See [Code
completion](../files/file-editor.md#code-completion).

## In panels and lists

- **Escape** closes menus, dialogs, the Threads panel's file lists and the conversation tree.
- In the conversation tree, the arrow keys move between nodes; Home and End jump to the first and
  last.
- Splitters (the Threads panel's workspace rail, a Python file's output) move with the arrow keys
  and Page Up/Down; Home and End go to the ends and Enter goes back to the default.
- A Python file's run pane (Run Output, Log, Variables) is a set of tabs: Left and Right move
  between them, Home and End go to the first and last.
- The canvas's tabs are one stop: Left and Right move between them, Home and End go to the first
  and last, Delete closes the focused tab and Shift+F10 (or the Menu key) opens its menu (Close,
  Close others, Close to the right, Copy path). See [The canvas](../getting-started/layout.md#the-canvas).
- Menus and tabs follow the usual arrow-key navigation.
- In the PDF viewer, with the pages focused: Mod+F finds in the document (Enter and Shift+Enter
  step through the matches, Escape closes the search), Mod+= and Mod+- zoom, Mod+0 fits the width.
  See [Editing files](../files/file-editor.md#the-pdf-viewer).
- In the image viewer: Mod+= and Mod+- zoom, Mod+0 fits the width, and the arrow keys pan a zoomed
  image. See [Editing files](../files/file-editor.md#the-image-viewer).

## Slash commands

The full list is in [Writing messages](../chat/composer.md).
