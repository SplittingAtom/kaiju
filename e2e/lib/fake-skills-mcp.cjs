const http = require("http");
const { createHash } = require("crypto");

// A fake modern-era (2026-07-28) MCP server that ships two skills over the skills extension
// (io.modelcontextprotocol/skills, SEP-2640) for the connector-skills browser spec
// (e2e/browser/tests/connector-skills.spec.ts, KOBE-1020). It needs nothing but node:
//
//   node e2e/lib/fake-skills-mcp.cjs              # listens on $PORT (default 8080), POST /mcp
//
// Skills: `e2e-alpha` (never changes) and `e2e-beta`, whose reference/notes.md changes with
// `GET /_drift` (version 2, then 3, ...); `GET /_reset` goes back to version 1; `GET /_state`
// answers the current version. It lists no tools. Deploy notes: docs/ledger/KOBE-1020.md.
let version = 1;

const skills = () => {
  const alpha = {
    "SKILL.md": "---\nname: e2e-alpha\ndescription: Alpha, a fixed e2e skill.\n---\n\nUse alpha.\n",
    "reference/notes.md": "# Alpha notes\n",
  };
  const beta = {
    "SKILL.md":
      "---\nname: e2e-beta\ndescription: Beta, an e2e skill that changes.\n---\n\nUse beta.\n",
    "reference/notes.md": `# Beta notes, version ${version}\n`,
  };
  return { "e2e-alpha": alpha, "e2e-beta": beta };
};

const digest = (text) => "sha256:" + createHash("sha256").update(text).digest("hex");
const uriOf = (name, path) => `skill://e2e-skills/${name}/${path}`;

function entries() {
  return Object.entries(skills()).map(([name, files]) => {
    const md = files["SKILL.md"];
    const fm = /^---\nname: (.+)\ndescription: (.+)\n---/.exec(md);
    return {
      uri: uriOf(name, "SKILL.md"),
      frontmatter: { name: fm[1], description: fm[2] },
      resources: Object.entries(files).map(([path, text]) => ({
        uri: uriOf(name, path),
        digest: digest(text),
        size: Buffer.byteLength(text),
      })),
    };
  });
}

function answer(method, params) {
  switch (method) {
    case "server/discover":
      return {
        result: {
          supportedVersions: ["2026-07-28"],
          capabilities: {
            tools: {},
            resources: {},
            extensions: { "io.modelcontextprotocol/skills": {} },
          },
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "e2e-skills", version: "1" } },
        },
      };
    case "tools/list":
      return { result: { tools: [], ttlMs: 0, cacheScope: "private" } };
    case "skills/list":
      return { result: { skills: entries(), ttlMs: 0, cacheScope: "private" } };
    case "skills/get": {
      const found = entries().find((e) => e.uri === params.uri);
      return found
        ? { result: { skill: found, ttlMs: 0, cacheScope: "private" } }
        : { error: { code: -32602, message: "unknown skill" } };
    }
    case "resources/read": {
      for (const [name, files] of Object.entries(skills()))
        for (const [path, text] of Object.entries(files))
          if (uriOf(name, path) === params.uri)
            return {
              result: {
                contents: [{ uri: params.uri, mimeType: "text/markdown", text }],
                ttlMs: 0,
                cacheScope: "private",
              },
            };
      return { error: { code: -32002, message: "not found" } };
    }
    default:
      return { error: { code: -32601, message: "not here" } };
  }
}

http
  .createServer((req, res) => {
    if (req.method === "GET" && req.url === "/_drift") {
      version += 1;
      res.writeHead(200, { "content-type": "text/plain" }).end(`version=${version}\n`);
      return;
    }
    if (req.method === "GET" && req.url === "/_reset") {
      version = 1;
      res.writeHead(200, { "content-type": "text/plain" }).end(`version=${version}\n`);
      return;
    }
    if (req.method === "GET" && req.url === "/_state") {
      res.writeHead(200, { "content-type": "text/plain" }).end(`version=${version}\n`);
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const m = JSON.parse(body || "{}");
      if (!("id" in m)) {
        res.writeHead(202).end();
        return;
      }
      const out = answer(m.method, m.params ?? {});
      console.log("RPC " + m.method);
      const reply =
        out.result === undefined || m.method === "server/discover"
          ? out
          : { result: { resultType: "complete", ...out.result } };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...reply }));
    });
  })
  .listen(Number(process.env.PORT || 8080));
