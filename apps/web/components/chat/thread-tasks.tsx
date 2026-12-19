"use client";

import { Loader2Icon } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  cancelConnectorTask,
  isOpenTask,
  listConnectorTasks,
  taskLine,
  type ConnectorTask,
} from "../../lib/chat/connector-tasks";
import { useChatSession, useKaijuExtras } from "./kaiju-runtime";

/**
 * The thread's parked connector tasks (KOBE-987, MCP-5): read when the thread opens, when a live
 * tool call is parked (`tool.task`) and when a run ends, and every few seconds while one is open.
 * Each tool card finds its task by tool call id (ids that occur once in the thread).
 */
export const TASK_REFRESH_MS = 5_000;

export interface ThreadTasks {
  readonly threadId: string | null;
  readonly teamId: string;
  readonly byTool: ReadonlyMap<string, ConnectorTask>;
  readonly byId: ReadonlyMap<string, ConnectorTask>;
  reload(): void;
}

/** Exported for tests, which provide a fixed list. */
export const ThreadTasksContext = createContext<ThreadTasks | null>(null);

export function useThreadTasks(): ThreadTasks | null {
  return useContext(ThreadTasksContext);
}

/** The live run's parked calls: a new one means the list is stale. */
function useLiveTasks(): string {
  const tools = useKaijuExtras()?.state.live?.tools;
  return useMemo(
    () =>
      tools
        ? Object.values(tools)
            .flatMap((t) => (t.task ? [t.task.task] : []))
            .join(",")
        : "",
    [tools],
  );
}

export function ThreadTasksProvider({ children }: { readonly children: ReactNode }) {
  const extras = useKaijuExtras();
  const { teamId } = useChatSession();
  const threadId = extras?.state.threadId ?? null;
  const ended = extras?.state.live?.terminal ? extras.state.live.runId : null;
  const live = useLiveTasks();
  const [read, setRead] = useState<{
    threadId: string;
    tasks: readonly ConnectorTask[];
  } | null>(null);
  const latest = useRef(0);

  const load = useCallback(() => {
    if (threadId === null) return;
    latest.current += 1;
    const ticket = latest.current;
    void listConnectorTasks(threadId, teamId).then((res) => {
      if (ticket !== latest.current) return;
      // The card's state is a nicety on top of the tool's own answer: a failed read shows none.
      if (res.ok) setRead({ threadId, tasks: res.data.tasks });
    });
  }, [threadId, teamId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (ended !== null || live !== "") load();
  }, [ended, live, load]);

  const tasks = read !== null && read.threadId === threadId ? read.tasks : null;
  const open = tasks?.some((t) => isOpenTask(t.state)) ?? false;
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(load, TASK_REFRESH_MS);
    return () => clearInterval(timer);
  }, [open, load]);

  const value = useMemo<ThreadTasks>(() => {
    const list = tasks ?? [];
    const counts = new Map<string, number>();
    for (const t of list) {
      if (t.toolCallId !== null) counts.set(t.toolCallId, (counts.get(t.toolCallId) ?? 0) + 1);
    }
    return {
      threadId,
      teamId,
      byTool: new Map(
        list.flatMap((t) =>
          t.toolCallId !== null && counts.get(t.toolCallId) === 1
            ? [[t.toolCallId, t] as const]
            : [],
        ),
      ),
      byId: new Map(list.map((t) => [t.id, t] as const)),
      reload: load,
    };
  }, [tasks, threadId, teamId, load]);
  return <ThreadTasksContext value={value}>{children}</ThreadTasksContext>;
}

/**
 * A parked task on its tool card: the state in one line, the connector's own status message, and
 * Stop while it runs (the thread's owner; a reader's Stop is refused by the server).
 */
export function ToolCardTask({
  toolCallId,
  liveTask,
}: {
  readonly toolCallId: string;
  /** Kaiju's task id from the live `tool.task` event, before the list has it. */
  readonly liveTask?: string | undefined;
}) {
  const tasks = useThreadTasks();
  const task =
    tasks?.byTool.get(toolCallId) ??
    (liveTask === undefined ? undefined : tasks?.byId.get(liveTask));
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!tasks || !task) {
    return liveTask === undefined ? null : (
      <TaskLine state="working" text={taskLine({ state: "working", failure: null })} />
    );
  }
  const stop = async () => {
    if (tasks.threadId === null) return;
    setStopping(true);
    setError(null);
    const res = await cancelConnectorTask(tasks.threadId, task.id, tasks.teamId);
    setStopping(false);
    if (!res.ok) setError(res.error.message);
    tasks.reload();
  };
  const running = task.state === "working" || task.state === "input_required";
  return (
    <TaskLine state={task.state} text={taskLine(task)} message={task.statusMessage}>
      {running && (
        <button
          type="button"
          className="hover:bg-muted ms-auto shrink-0 rounded border px-2 py-0.5 text-xs"
          onClick={() => void stop()}
          disabled={stopping}
          data-kaiju-task-stop
        >
          Stop task
        </button>
      )}
      {error !== null && (
        <span role="alert" className="text-destructive text-xs">
          {error}
        </span>
      )}
    </TaskLine>
  );
}

function TaskLine({
  state,
  text,
  message,
  children,
}: {
  readonly state: ConnectorTask["state"];
  readonly text: string;
  readonly message?: string | null;
  readonly children?: ReactNode;
}) {
  return (
    <div
      className="text-muted-foreground flex flex-wrap items-center gap-2 py-1 text-xs"
      role="status"
      aria-live="polite"
      data-kaiju-tool-task={state}
    >
      {isOpenTask(state) && <Loader2Icon aria-hidden className="size-3 animate-spin" />}
      <span className="min-w-0">{text}</span>
      {message !== undefined && message !== null && message !== "" && (
        <span className="min-w-0 truncate" data-kaiju-task-message>
          {message}
        </span>
      )}
      {children}
    </div>
  );
}
