"use client";

import { useState, type FormEvent } from "react";
import { Button, Field, TextInput } from "../../ui/console";

/** Events that record a connector resource's URI as its SHA-256 only (KOBE-1119, CR-9). */
export const RESOURCE_URI_ACTIONS: ReadonlySet<string> = new Set(["mcp.resource_read"]);

/** Hex SHA-256 of the URI's UTF-8, exactly as the server hashes it (`resourceUriFacts`). */
export async function resourceUriHash(uri: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(uri));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A resource read's URI in the audit log (KOBE-1123, CR-9): the log keeps only its SHA-256 and
 * scheme, because a URI can name a customer or a document. An admin who has a URI in mind can
 * check whether this event read it: the URI is hashed in the browser and never sent anywhere.
 */
export function ResourceUriCheck({ uriSha256 }: { readonly uriSha256: string }) {
  const [uri, setUri] = useState("");
  const [verdict, setVerdict] = useState("");

  async function compare(e: FormEvent) {
    e.preventDefault();
    if (uri === "") {
      setVerdict("Enter the URI to compare.");
      return;
    }
    try {
      const hash = await resourceUriHash(uri);
      setVerdict(
        hash === uriSha256
          ? "This event is a read of that URI."
          : "Not this URI. URIs must match exactly, case included.",
      );
    } catch {
      setVerdict("This browser cannot compute the hash here.");
    }
  }

  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => void compare(e)}>
      <p className="m-0 text-console-muted">
        The resource&apos;s URI is not recorded, only its SHA-256 (uriSha256) and scheme: a URI can
        name a customer or a document. To check whether this event read a URI you know, compare it
        here; it is checked in your browser and not sent.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="URI to compare" className="min-w-0 flex-1">
          <TextInput
            name="resource-uri"
            value={uri}
            onChange={(e) => setUri(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        <Button size="sm" type="submit">
          Compare
        </Button>
      </div>
      <p role="status" className="m-0 min-h-5 text-console-muted">
        {verdict}
      </p>
    </form>
  );
}
