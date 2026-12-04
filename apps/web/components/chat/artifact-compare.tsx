"use client";

/**
 * Compare two versions of an artifact (KOBE-878, html-iteration HI9) in the same tabs as a
 * proposal review (`files/proposal-tabs.tsx`): New version, Diffs and Old version. HTML and SVG
 * render only in the artifact frame route of each version (its own CSP, opaque origin, never
 * `srcdoc`); Markdown renders with the safe renderer; other kinds get Diffs alone. Nothing here
 * changes the artifact.
 */
import { Suspense, useEffect, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import {
  artifactFrameUrl,
  artifactPreview,
  isFrameKind,
  type ArtifactDetailView,
} from "../../lib/chat/artifacts";
import { editorLanguage } from "../../lib/files/editor";
import { ErrorNotice } from "../admin/error-notice";
import { TOOL_BUTTON } from "../files/editor-toolbar";
import { ProposalTabs, VersionView, type VersionSource } from "../files/proposal-tabs";
import { CodeEditor, EditorFallback } from "../files/text-modes";
import { useChatSession } from "./kaiju-runtime";

type Texts =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly newer: string; readonly older: string };

function useTexts(id: string, newer: number, older: number): Texts {
  const session = useChatSession();
  const [texts, setTexts] = useState<Texts>({ status: "loading" });
  useEffect(() => {
    let current = true;
    setTexts({ status: "loading" });
    void Promise.all([
      session.api.artifactContent(id, newer),
      session.api.artifactContent(id, older),
    ]).then(([n, o]) => {
      if (!current) return;
      if (!n.ok) return setTexts({ status: "error", error: n.error });
      if (!o.ok) return setTexts({ status: "error", error: o.error });
      setTexts({ status: "ready", newer: n.data.text, older: o.data.text });
    });
    return () => {
      current = false;
    };
  }, [session, id, newer, older]);
  return texts;
}

/** The two versions in order: the higher number is the newer. */
export function compareOrder(a: number, b: number): { newer: number; older: number } {
  return a > b ? { newer: a, older: b } : { newer: b, older: a };
}

export function ArtifactCompare({
  artifact,
  versions,
  onClose,
}: {
  readonly artifact: ArtifactDetailView;
  /** The two versions to compare, in either order. */
  readonly versions: readonly [number, number];
  onClose(): void;
}) {
  const session = useChatSession();
  const { newer, older } = compareOrder(versions[0], versions[1]);
  const texts = useTexts(artifact.id, newer, older);
  const heading = `Version ${newer} compared with version ${older}`;
  const close = (
    <button type="button" className={TOOL_BUTTON} onClick={onClose}>
      Close Compare
    </button>
  );
  const preview = artifactPreview(artifact.kind, artifact.language);
  const framed = isFrameKind(artifact.kind);
  const tabbed = framed || preview.kind === "markdown";
  // TextView picks its renderer from the path; the artifact's own kind decides it here.
  const path = framed ? "artifact.html" : "artifact.md";
  const source = (version: number, text: string): VersionSource =>
    framed
      ? { kind: "frame", src: artifactFrameUrl(artifact.id, version, session.teamId) }
      : { kind: "text", text };
  let body;
  if (texts.status === "loading") body = <p role="status">Loading the versions…</p>;
  else if (texts.status === "error") body = <ErrorNotice error={texts.error} />;
  else {
    const diff = (
      <Suspense fallback={<EditorFallback />}>
        <CodeEditor
          value={texts.newer}
          original={texts.older}
          readOnly
          language={editorLanguage(preview)}
          label={`Changes from version ${older} to version ${newer} of ${artifact.title}`}
        />
      </Suspense>
    );
    body = tabbed ? (
      <ProposalTabs
        name={artifact.title}
        actions={close}
        newVersion={
          <VersionView
            source={source(newer, texts.newer)}
            path={path}
            title={`${artifact.title} (version ${newer})`}
          />
        }
        diffs={diff}
        oldVersion={
          <VersionView
            source={source(older, texts.older)}
            path={path}
            title={`${artifact.title} (version ${older})`}
          />
        }
      />
    ) : (
      diff
    );
  }
  return (
    <section aria-label={heading} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <p className="m-0 flex items-center gap-2 text-sm font-medium">
        <span className="min-w-0 flex-1">{heading}</span>
        {(!tabbed || texts.status !== "ready") && close}
      </p>
      {body}
    </section>
  );
}
