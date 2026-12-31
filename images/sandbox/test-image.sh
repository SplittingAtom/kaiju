#!/usr/bin/env bash
# Acceptance checks for the Kaiju sandbox image (KOBE-21). Usage: test-image.sh <image>
# Runs the image like a sandbox pod: uid 1000, read-only root filesystem, all capabilities dropped,
# no-new-privileges, with writable /tmp, $HOME and (where a check needs it) /workspace.
set -euo pipefail
IMAGE="${1:?usage: $0 <image>}"
failed=0
HARDENED=(--rm --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000
  --tmpfs /tmp --tmpfs /home/kaiju:uid=1000,gid=1000)

run() { docker run "${HARDENED[@]}" --entrypoint "$1" "$IMAGE" "${@:2}"; }
run_ws() { docker run "${HARDENED[@]}" --tmpfs /workspace:uid=1000,gid=1000 --entrypoint "$1" "$IMAGE" "${@:2}"; }

check() { # name, expected-regex, runner, command...
  local name="$1" expect="$2" runner="$3" out
  shift 3
  if out="$("$runner" "$@" 2>&1)" && grep -Eq "$expect" <<<"$out"; then
    echo "ok   ${name}"
  else
    echo "FAIL ${name}: ${out}"
    failed=1
  fi
}

check "runs as non-root uid 1000" '^1000$' run id -u
host() { "$@"; }
check "image default user is 1000:1000" '^1000:1000$' host docker image inspect --format '{{.Config.User}}' "$IMAGE"
check "pi is 1.12.x" '(^|[^0-9])1\.12\.[0-9]+' run pi --version
check "pi's undici is >= 8.12.2 (npm audit high, KOBE-519)" '^8\.(1[2-9]\.([2-9]|[1-9][0-9])|1[3-9]\.[0-9]+|[2-9][0-9]\.[0-9]+)$' run node -p \
  'require("/opt/pi/node_modules/undici/package.json").version'
# KOBE-855: GHSA-g3hv-75wg-m249 (minimatch < 11.0.1). The installed package (what npm audit and
# Trivy read, and Pi's unbundled entry imports), then the copy Pi's bundle inlines and runs:
# `slashOrSurrogate` is minimatch 11 code (absent from Pi 1.4.0's bundle, present in 1.6's).
check "pi's installed minimatch is >= 11.0.1 (GHSA-g3hv-75wg-m249, KOBE-855)" '^(11\.0\.([1-9]|[1-9][0-9])|11\.([1-9]|[1-9][0-9])\.[0-9]+|1[2-9]\.[0-9]+\.[0-9]+)$' run node -p \
  'require("/opt/pi/node_modules/minimatch/package.json").version'
check "pi's bundle runs minimatch 11 (KOBE-855)" '^[1-9][0-9]*$' run sh -c \
  'grep -l slashOrSurrogate /opt/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/*.js | wc -l'
# KOBE-885: CVE-2026-137199 / CVE-2026-137198 (cross-spawn < 7.1.0), pinned by the overrides.
check "pi's cross-spawn is >= 7.1.0 (CVE-2026-137199, KOBE-885)" '^(7\.([1-9]|[1-9][0-9])\.[0-9]+|([89]|[1-9][0-9])\.[0-9]+\.[0-9]+)$' run node -p \
  'require("/opt/pi/node_modules/cross-spawn/package.json").version'
check "node is 24.x (KOBE-1062)" '^v24\.[0-9]+\.[0-9]+$' run node --version
check "python is 3.12" '^Python 3\.12\.' run python3 --version
check "python data stack imports" '^ok$' run python3 -c \
  'import pandas, numpy, duckdb, pyarrow, matplotlib, openpyxl, docx, reportlab, pypdf; matplotlib.use("Agg"); import matplotlib.pyplot as plt; plt.figure(); print("ok")'
# KOBE-903 licence gate: reportlab's Monotype/Adobe font files are deleted, and PDFs with every
# standard font still build (they are referenced by name, not embedded).
check "reportlab: rights-reserved fonts removed, standard fonts still work" '^ok 0$' run python3 -c '
import glob, io, os, reportlab
from reportlab.pdfgen import canvas
from reportlab.pdfbase.pdfmetrics import stringWidth
d = os.path.join(os.path.dirname(reportlab.__file__), "fonts")
left = [f for p in ("_a*", "_e*", "co*", "sy*", "zd*", "zx*", "zy*") for f in glob.glob(os.path.join(d, p))]
c = canvas.Canvas(io.BytesIO())
for f in ("Helvetica", "Helvetica-Bold", "Times-Roman", "Times-BoldItalic", "Courier", "Courier-BoldOblique", "Symbol", "ZapfDingbats"):
    c.setFont(f, 12); c.drawString(72, 720, "abc"); assert stringWidth("abc", f, 12) > 0
c.save()
print("ok", len(left))'
# KOBE-857: the pypdf paths agents' code uses (read text, split, merge, metadata, write) on pypdf 7,
# with DeprecationWarnings as errors so a future major that drops one of them fails here first.
check "pypdf 7: read, split, merge, metadata, write" '^ok 7\.' run python3 -c '
import io, warnings
from reportlab.pdfgen import canvas
buf = io.BytesIO(); c = canvas.Canvas(buf)
for t in ("first page", "second page"): c.drawString(72, 720, t); c.showPage()
c.save()
warnings.simplefilter("error", DeprecationWarning)
import pypdf
from pypdf import PdfReader, PdfWriter
r = PdfReader(io.BytesIO(buf.getvalue()))
assert not r.is_encrypted and len(r.pages) == 2 and "second page" in r.pages[1].extract_text()
split = PdfWriter(); split.add_page(r.pages[1])
merged = PdfWriter(); merged.append(r); merged.append(r, pages=(0, 1)); merged.add_metadata({"/Title": "t"})
out = io.BytesIO(); merged.write(out)
m = PdfReader(io.BytesIO(out.getvalue()))
assert len(split.pages) == 1 and len(m.pages) == 3 and m.metadata.title == "t" and "first page" in m.pages[2].extract_text()
print("ok", pypdf.__version__)'
check "duckdb queries" '^42$' run python3 -c 'import duckdb; print(duckdb.sql("select 42").fetchall()[0][0])'
# duckdb 2 (KOBE-856): the paths agents and the data-analysis skill use. A registered DataFrame read
# back through execute().df(), Arrow through the relational API (2.0 removed fetch_arrow_table on
# execute results), and a Parquet write/read round trip.
check "duckdb 2: DataFrame, Arrow and Parquet paths" '^ok 2\.' run python3 -c '
import duckdb, pandas as pd
con = duckdb.connect(":memory:")
con.register("s", pd.DataFrame({"region": ["n", "s", "s"], "amount": [1.5, 2.0, 3.0]}))
df = con.execute("select region, sum(amount) a from s group by 1 order by 1").df()
assert df["a"].tolist() == [1.5, 5.0], df
t = con.sql("select * from s").to_arrow_table()
assert t.num_rows == 3, t
con.execute("copy (select * from s) to " + repr("/tmp/s.parquet") + " (format parquet)")
assert con.sql("select count(*) from read_parquet(?)", params=["/tmp/s.parquet"]).fetchall() == [(3,)]
print("ok", duckdb.__version__)'
# The Parquet paths agents and the built-in skills use (KOBE-858): pandas to_parquet/read_parquet
# (data-analysis, charts), pyarrow.parquet directly, and DuckDB reading the file pyarrow wrote.
check "parquet round trip (pandas, pyarrow, duckdb)" '^ok$' run python3 -c '
import pandas as pd, pyarrow as pa, pyarrow.parquet as pq, duckdb
df = pd.DataFrame({"name": ["a", "b", None], "n": [1, 2, 3], "x": [0.5, None, 2.5]})
df.to_parquet("/tmp/t.parquet", index=False)
assert pd.read_parquet("/tmp/t.parquet").equals(df), "pandas round trip"
t = pq.read_table("/tmp/t.parquet")
assert t.num_rows == 3 and t.column("n").to_pylist() == [1, 2, 3], "pyarrow read"
pq.write_table(pa.table({"k": pa.array(["x", "y"]), "v": pa.array([10, 20])}), "/tmp/u.parquet")
assert duckdb.execute("select sum(v) from read_parquet(?)", ["/tmp/u.parquet"]).fetchone()[0] == 30, "duckdb read"
print("ok")'
# pyarrow 26 moved S3 and the AWS SDK into libarrow_s3.so (GH-50194): it must load and link.
# Anonymous, fixed region, no request: works offline.
check "pyarrow S3FileSystem loads offline" '^ok$' run python3 -c \
  'import pyarrow.fs as f; f.S3FileSystem(anonymous=True, region="us-east-1"); print("ok")'
# KOBE-1071: decks, interactive charts, formatted Excel, PDF tables and the analysis bundle.
check "KOBE-1071 packages import" '^ok$' run python3 -c \
  'import pptx, plotly, xlsxwriter, pdfplumber, scipy, sklearn, statsmodels, seaborn; print("ok")'
check "python-pptx: a 1-slide deck round trip" '^ok 1$' run python3 -c '
from pptx import Presentation
from pptx.util import Inches
p = Presentation(); s = p.slides.add_slide(p.slide_layouts[1])
s.shapes.title.text = "Quarterly"; s.placeholders[1].text = "Revenue up"
s.shapes.add_textbox(Inches(1), Inches(5), Inches(4), Inches(1)).text_frame.text = "note"
p.save("/tmp/d.pptx")
r = Presentation("/tmp/d.pptx"); assert r.slides[0].shapes.title.text == "Quarterly"
print("ok", len(r.slides))'
check "xlsxwriter: formatted cells and a native chart, read back by openpyxl" '^ok$' run python3 -c '
import xlsxwriter, openpyxl
wb = xlsxwriter.Workbook("/tmp/f.xlsx"); ws = wb.add_worksheet("s")
money = wb.add_format({"num_format": "$#,##0.00", "bold": True})
ws.write_row(0, 0, ["q", "rev"]); ws.write_column(1, 0, ["q1", "q2"]); ws.write_column(1, 1, [1200.5, 1500], money)
ch = wb.add_chart({"type": "column"}); ch.add_series({"categories": "=s!$A$2:$A$3", "values": "=s!$B$2:$B$3"}); ws.insert_chart("D2", ch)
wb.close()
c = openpyxl.load_workbook("/tmp/f.xlsx")["s"]["B2"]
assert c.value == 1200.5 and c.number_format == "$#,##0.00" and c.font.b, (c.number_format, c.font.b)
print("ok")'
check "plotly: self-contained interactive HTML (JS inlined, no network)" '^ok$' run python3 -c '
import re, plotly.express as px
fig = px.bar(x=["a", "b"], y=[1, 3], title="t")
fig.write_html("/tmp/c.html", include_plotlyjs=True)
h = open("/tmp/c.html").read()
assert "Plotly.newPlot" in h and len(h) > 1_000_000, len(h)
assert not re.search(r"<script[^>]*\ssrc=", h), "external script"
print("ok")'
check "pdfplumber: a table read back from a generated PDF" '^ok$' run python3 -c '
from reportlab.lib.pagesizes import letter
from reportlab.platypus import SimpleDocTemplate, Table, TableStyle
import pdfplumber
rows = [["region", "amount"], ["north", "10"], ["south", "25"]]
t = Table(rows); t.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 1, "black")]))
SimpleDocTemplate("/tmp/t.pdf", pagesize=letter).build([t])
with pdfplumber.open("/tmp/t.pdf") as pdf:
    got = pdf.pages[0].extract_table()
assert got == rows, got
print("ok")'
check "scipy, scikit-learn, statsmodels, seaborn: one call each" '^ok$' run python3 -c '
import numpy as np, pandas as pd, matplotlib
matplotlib.use("Agg")
from scipy import stats, optimize
from sklearn.linear_model import LinearRegression
from sklearn.cluster import KMeans
import statsmodels.formula.api as smf
import seaborn as sns
rng = np.random.default_rng(0); x = rng.normal(size=200); y = 2 * x + 1 + rng.normal(scale=0.1, size=200)
assert stats.pearsonr(x, y).statistic > 0.99
assert abs(optimize.minimize_scalar(lambda v: (v - 3) ** 2).x - 3) < 1e-6
m = LinearRegression().fit(x.reshape(-1, 1), y); assert abs(m.coef_[0] - 2) < 0.05
assert len(set(KMeans(n_clusters=2, n_init=1, random_state=0).fit_predict(np.r_[x, x + 50].reshape(-1, 1)))) == 2
df = pd.DataFrame({"x": x, "y": y})
r = smf.ols("y ~ x", data=df).fit(); assert abs(r.params["x"] - 2) < 0.05 and "OLS Regression Results" in str(r.summary())
sns.regplot(data=df, x="x", y="y").figure.savefig("/tmp/s.png")
print("ok")'
check "git and CLIs present" '^ok$' run sh -c 'for b in git curl jq rg unzip zip file; do command -v $b >/dev/null || { echo "missing $b"; exit 1; }; done; echo ok'
# The agent must start and refuse to run without its server URL (exits non-zero by design).
check "kaiju-sandbox-agent installed" 'KAIJU_SERVER_URL must be a ws' run sh -c 'node /opt/kaiju/sandbox-agent/dist/index.js 2>&1; true'
check "agent ships only dist, deps and manifest" '^ok$' run sh -c \
  'cd /opt/kaiju/sandbox-agent && [ "$(ls -A | sort | tr "\n" " ")" = "dist node_modules package.json " ] && echo ok || ls -A'
check "entrypoint is tini, then the hardened launcher" '^\[/usr/bin/tini -- /opt/kaiju/entrypoint.sh\]$' host \
  docker image inspect --format '{{.Config.Entrypoint}}' "$IMAGE"
check "tini is PID 1 under the entrypoint" '^tini$' run /usr/bin/tini -- sh -c 'cat /proc/1/comm'
check "launcher: no core dumps, NODE_OPTIONS dropped, --disable-sigusr1" '^ok$' run sh -c \
  'f=/opt/kaiju/entrypoint.sh; grep -q "^ulimit -c 0$" $f && grep -q "^unset NODE_OPTIONS$" $f && grep -q "exec node --disable-sigusr1 " $f && [ "$(stat -c %u:%a $f)" = "0:555" ] && echo ok'
check "node honours --disable-sigusr1" '^undefined$' run node --disable-sigusr1 -e \
  'process.kill(process.pid,"SIGUSR1");setTimeout(()=>console.log(String(require("inspector").url())),300)'
# Through the real entrypoint: tini → launcher → agent, which fails fast without configuration.
check "agent starts through the entrypoint" 'KAIJU_SERVER_URL must be a ws' host sh -c \
  "docker run ${HARDENED[*]} -e NODE_OPTIONS=--inspect=0.0.0.0:9229 \"$IMAGE\" 2>&1; true"
check "no baked-in Pi config dir (each Pi gets a private one under /tmp, KOBE-41)" '^absent$' run sh -c \
  '[ -e /opt/kaiju/pi-agent ] && echo present || echo absent'
check "kaiju-models extension: root-owned, read-only, .js only" '^0:0 555 ok$' run sh -c \
  'd=/opt/kaiju/pi-extensions/kaiju-models; echo "$(stat -c "%u:%g %a" $d) $(for f in $d/*; do case "$f" in *.js) [ "$(stat -c "%u:%g %a" "$f")" = "0:0 444" ] || echo "bad $f";; *) echo "extra $f";; esac; done; [ -f $d/index.js ] && echo ok)"'
check "agent accepts the baked kaiju-models file" '^ok$' run node --input-type=module -e \
  'import { checkExtensionFile as c } from "/opt/kaiju/sandbox-agent/dist/policy/extension-file.js"; await c("/opt/kaiju/pi-extensions/kaiju-models/index.js", "kaiju-models"); console.log("ok")'
check "kaiju-policy extension: root-owned, read-only, .js only" '^0:0 555 0:0 555 ok$' run sh -c \
  'd=/opt/kaiju/pi-extensions/kaiju-policy; echo "$(stat -c "%u:%g %a" ${d%/*}) $(stat -c "%u:%g %a" $d) $(for f in $d/*; do case "$f" in *.js) [ "$(stat -c "%u:%g %a" "$f")" = "0:0 444" ] || echo "bad $f";; *) echo "extra $f";; esac; done; [ -f $d/index.js ] && echo ok)"'
check "agent accepts the baked kaiju-policy file" '^ok$' run node --input-type=module -e \
  'import { checkPolicyExtensionFile as c } from "/opt/kaiju/sandbox-agent/dist/policy/extension-file.js"; await c("/opt/kaiju/pi-extensions/kaiju-policy/index.js"); console.log("ok")'
check "kaiju-tools extension: root-owned, read-only, .js only" '^0:0 555 0:0 555 ok$' run sh -c \
  'd=/opt/kaiju/pi-extensions/kaiju-tools; echo "$(stat -c "%u:%g %a" ${d%/*}) $(stat -c "%u:%g %a" $d) $(for f in $d/*; do case "$f" in *.js) [ "$(stat -c "%u:%g %a" "$f")" = "0:0 444" ] || echo "bad $f";; *) echo "extra $f";; esac; done; [ -f $d/index.js ] && echo ok)"'
check "agent accepts the baked kaiju-tools file" '^ok$' run node --input-type=module -e \
  'import { checkExtensionFile as c } from "/opt/kaiju/sandbox-agent/dist/policy/extension-file.js"; await c("/opt/kaiju/pi-extensions/kaiju-tools/index.js", "kaiju-tools"); console.log("ok")'
check "the image turns kaiju-tools on (KAIJU_TOOLS_EXTENSION names the baked file)" '^/opt/kaiju/pi-extensions/kaiju-tools/index.js$' run sh -c 'echo $KAIJU_TOOLS_EXTENSION'
check "kaiju-exec extension (KOBE-167): root-owned, read-only, .js only" '^0:0 555 0:0 555 ok$' run sh -c \
  'd=/opt/kaiju/pi-extensions/kaiju-exec; echo "$(stat -c "%u:%g %a" ${d%/*}) $(stat -c "%u:%g %a" $d) $(for f in $d/*; do case "$f" in *.js) [ "$(stat -c "%u:%g %a" "$f")" = "0:0 444" ] || echo "bad $f";; *) echo "extra $f";; esac; done; [ -f $d/index.js ] && echo ok)"'
check "agent accepts the baked kaiju-exec file" '^ok$' run node --input-type=module -e \
  'import { checkExtensionFile as c } from "/opt/kaiju/sandbox-agent/dist/policy/extension-file.js"; await c("/opt/kaiju/pi-extensions/kaiju-exec/index.js", "kaiju-exec"); console.log("ok")'
check "the image turns kaiju-exec on (KAIJU_EXEC_EXTENSION names the baked file)" '^/opt/kaiju/pi-extensions/kaiju-exec/index.js$' run sh -c 'echo $KAIJU_EXEC_EXTENSION'
check "kaiju-codemode extension (KOBE-1076): root-owned, read-only, .js only" '^0:0 555 0:0 555 ok$' run sh -c \
  'd=/opt/kaiju/pi-extensions/kaiju-codemode; echo "$(stat -c "%u:%g %a" ${d%/*}) $(stat -c "%u:%g %a" $d) $(for f in $d/*; do case "$f" in *.js) [ "$(stat -c "%u:%g %a" "$f")" = "0:0 444" ] || echo "bad $f";; *) echo "extra $f";; esac; done; [ -f $d/index.js ] && echo ok)"'
check "agent accepts the baked kaiju-codemode file" '^ok$' run node --input-type=module -e \
  'import { checkExtensionFile as c } from "/opt/kaiju/sandbox-agent/dist/policy/extension-file.js"; await c("/opt/kaiju/pi-extensions/kaiju-codemode/index.js", "kaiju-codemode"); console.log("ok")'
check "the image turns kaiju-codemode on (KAIJU_CODEMODE_EXTENSION names the baked file)" '^/opt/kaiju/pi-extensions/kaiju-codemode/index.js$' run sh -c 'echo $KAIJU_CODEMODE_EXTENSION'
# kaiju-tools (KOBE-128) as the agent starts it: fd 3 the policy socket, fd 4 the kaiju-tools socket.
# A scripted model (pi-ai faux provider, in /tmp) calls create_artifact; this script plays kaiju-policy
# (allows) and the agent's end of fd 4 (answers artifact.put), and the tool result must carry the
# artifact id and version. Without fd 4 (KAIJU_TOOLS_FD unset) the tool must not exist.
KAIJU_TOOLS_PROBE='
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const mode = process.argv[1];
const withFd4 = mode !== "nofd4";
const leak = mode === "leak";
fs.mkdirSync("/tmp/pi-agent", { recursive: true });
fs.writeFileSync("/tmp/faux.mjs", `import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
export default function (pi) {
  const f = fauxProvider({ provider: "kaiju-faux", models: [{ id: "scripted" }] });
  f.setResponses([
    fauxAssistantMessage(${leak ? `fauxToolCall("bash", { command: "ls -l /proc/$$/fd/" }, { id: "ca1" })` : `fauxToolCall("create_artifact", { kind: "markdown", title: "T", content: "# hi" }, { id: "ca1" })`}, { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);
  pi.registerProvider(f.provider);
  const select = async (_e, ctx) => { if (ctx.model?.provider !== "kaiju-faux") await pi.setModel(f.getModel()); };
  pi.on("session_start", select);
  pi.on("input", select);
}`);
const env = { PATH: process.env.PATH, HOME: "/home/kaiju", PI_CODING_AGENT_DIR: "/tmp/pi-agent",
  PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", KAIJU_POLICY_FD: "3" };
if (withFd4) env.KAIJU_TOOLS_FD = "4";
const p = spawn("pi", ["--mode", "rpc", "--no-session", "--no-extensions", "--no-approve", "--no-context-files",
  "--extension", "/tmp/faux.mjs", "--extension", "/opt/kaiju/pi-extensions/kaiju-tools/index.js",
  "--extension", "/opt/kaiju/pi-extensions/kaiju-policy/index.js"], { cwd: "/workspace", env,
  stdio: ["pipe", "pipe", "inherit", "pipe", "pipe"] });
const done = (msg, code) => { console.log(msg); p.kill("SIGKILL"); process.exit(code); };
setTimeout(() => done("timeout", 1), 60000);
const sock = (n) => withFd4 ? fs.readlinkSync("/proc/" + p.pid + "/fd/" + n) : "";
const lines = (stream, onLine) => { let b = ""; stream.on("data", (d) => { b += d; let i; while ((i = b.indexOf("\n")) >= 0) { onLine(JSON.parse(b.slice(0, i))); b = b.slice(i + 1); } }); };
lines(p.stdio[3], (m) => {
  if (m.type === "channel.ready") p.stdin.write(JSON.stringify({ type: "prompt", id: "p", message: "go" }) + "\n");
  if (m.type === "policy.check") p.stdio[3].write(JSON.stringify({ type: "policy.result", request_id: m.request_id, tool_call_id: m.tool_call_id, decision: "allow", reasons: [] }) + "\n");
});
p.stdio[3].write(JSON.stringify({ type: "channel.hello", nonce: "image-test" }) + "\n");
lines(p.stdio[4], (m) => {
  if (m.op === "artifact.put" && m.tool === "create_artifact" && m.tool_call_id === "ca1")
    p.stdio[4].write(JSON.stringify({ id: m.id, ok: true, artifact_id: "7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a", version: 1 }) + "\n");
});
lines(p.stdout, (m) => {
  if (m.type !== "tool_execution_end" || m.toolCallId !== "ca1") return;
  const text = m.result.content.map((c) => c.text).join("");
  if (leak) {
    // The tool lists its own fds: neither of Pi'"'"'s sockets (fd 3 policy, fd 4 kaiju-tools) may show.
    const leaked = !text.includes("->") || text.includes(sock(3)) || text.includes(sock(4));
    done(leaked ? "LEAKED " + text : "ok no pi sockets", leaked ? 1 : 0);
  }
  done((m.isError ? "error " : "ok ") + text, m.isError === !withFd4 ? 0 : 1);
});'
check "kaiju-tools: create_artifact goes through kaiju-policy, then fd 4; the result carries artifact_id and version" \
  '^ok \{"artifact_id":"7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a","version":1\}$' run_ws node -e "$KAIJU_TOOLS_PROBE" fd4
# Fail closed: a Pi without the channel (an agent that does not offer artifacts) has no such tool.
check "kaiju-tools: without fd 4 no artifact tool is registered" '^error Tool create_artifact not found$' run_ws node -e "$KAIJU_TOOLS_PROBE" nofd4
check "tools Pi runs do not inherit the kaiju-tools socket (fd 4) or the policy socket" '^ok no pi sockets$' run_ws node -e "$KAIJU_TOOLS_PROBE" leak
# Pi as the agent starts it (lockdown flags, read-only config dir), fd 3 a socket pair: kaiju-policy
# must load, read channel.hello and answer channel.ready with the nonce.
check "kaiju-policy loads into Pi and reports ready over fd 3" '"type":"channel.ready","nonce":"image-test","extension":"kaiju-policy"' run_ws node -e '
const { spawn } = require("node:child_process");
const p = spawn("pi", ["--mode", "rpc", "--no-session", "--no-extensions", "--no-approve", "--no-context-files",
  "--no-skills", "--extension", "/opt/kaiju/pi-extensions/kaiju-policy/index.js"], { cwd: "/workspace",
  env: { PATH: process.env.PATH, HOME: "/home/kaiju", PI_CODING_AGENT_DIR: "/tmp/pi-agent",
    PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", KAIJU_POLICY_FD: "3" },
  stdio: ["pipe", "ignore", "inherit", "pipe"] });
p.stdio[3].write(JSON.stringify({ type: "channel.hello", nonce: "image-test" }) + "\n");
p.stdio[3].on("data", (d) => { process.stdout.write(d); p.kill("SIGKILL"); process.exit(0); });
setTimeout(() => { console.log("no answer from kaiju-policy"); p.kill("SIGKILL"); process.exit(1); }, 30000);'
# A tool Pi runs must not hold Pi's policy socket (fd 3). A scripted model (pi-ai faux provider, in
# /tmp) makes Pi run `ls -l /proc/$$/fd/` through bash; kaiju-policy asks, this script allows, and
# the listing must not show the socket Pi has on fd 3. (Pi needs a writable config dir to use any
# provider, hence /tmp/pi-agent here.)
check "tools Pi runs do not inherit the policy socket (fd 3)" '^ok socket:\[[0-9]+\]$' run_ws node -e '
const fs = require("node:fs");
const { spawn } = require("node:child_process");
fs.mkdirSync("/tmp/pi-agent", { recursive: true });
fs.writeFileSync("/tmp/faux.mjs", `import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
export default function (pi) {
  const f = fauxProvider({ provider: "kaiju-faux", models: [{ id: "scripted" }] });
  f.setResponses([
    fauxAssistantMessage(fauxToolCall("bash", { command: "ls -l /proc/$$/fd/" }, { id: "fd1" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);
  pi.registerProvider(f.provider);
  const select = async (_e, ctx) => { if (ctx.model?.provider !== "kaiju-faux") await pi.setModel(f.getModel()); };
  pi.on("session_start", select);
  pi.on("input", select);
}`);
const p = spawn("pi", ["--mode", "rpc", "--no-session", "--no-extensions", "--no-approve", "--no-context-files",
  "--extension", "/tmp/faux.mjs", "--extension", "/opt/kaiju/pi-extensions/kaiju-policy/index.js"], { cwd: "/workspace",
  env: { PATH: process.env.PATH, HOME: "/home/kaiju", PI_CODING_AGENT_DIR: "/tmp/pi-agent",
    PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", KAIJU_POLICY_FD: "3" },
  stdio: ["pipe", "pipe", "inherit", "pipe"] });
const done = (msg, code) => { console.log(msg); p.kill("SIGKILL"); process.exit(code); };
setTimeout(() => done("timeout", 1), 60000);
const sock = fs.readlinkSync("/proc/" + p.pid + "/fd/3");
const lines = (stream, onLine) => { let b = ""; stream.on("data", (d) => { b += d; let i; while ((i = b.indexOf("\n")) >= 0) { onLine(JSON.parse(b.slice(0, i))); b = b.slice(i + 1); } }); };
lines(p.stdio[3], (m) => {
  if (m.type === "channel.ready") p.stdin.write(JSON.stringify({ type: "prompt", id: "p", message: "go" }) + "\n");
  if (m.type === "policy.check") p.stdio[3].write(JSON.stringify({ type: "policy.result", request_id: m.request_id, tool_call_id: m.tool_call_id, decision: "allow", reasons: [] }) + "\n");
});
p.stdio[3].write(JSON.stringify({ type: "channel.hello", nonce: "image-test" }) + "\n");
lines(p.stdout, (m) => {
  if (m.type !== "tool_execution_end" || m.toolCallId !== "fd1") return;
  const text = m.result.content.map((c) => c.text).join("");
  if (m.isError || !text.includes("->")) done("tool failed: " + text, 1);
  done((text.includes(sock) ? "LEAKED " : "ok ") + sock, text.includes(sock) ? 1 : 0);
});'
# kaiju-models (KOBE-41) as the agent starts it: a private writable config dir, the model file with
# a token and run id, a local fake OpenAI-compatible upstream standing in for the model gateway.
# Pi must stream the upstream's answer, sending the token as the API key and the run id header, and the run
# token (KOBE-118) the extension fetched from the "agent" over RPC as x-kaiju-run-token.
check "kaiju-models loads into Pi and streams a model answer through the gateway client" '^ok Bearer image-token-0123456789abcdef run=11111111-1111-4111-8111-111111111111 tok=krt1.image-run-token text=hello from upstream$' run_ws node -e '
const fs = require("node:fs");
const http = require("node:http");
const { spawn } = require("node:child_process");
const srv = http.createServer((req, res) => {
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
    const seen = "Bearer " + (req.headers.authorization || "").replace(/^Bearer /, "") + " run=" + (req.headers["x-kaiju-run-id"] || "-") + " tok=" + (req.headers["x-kaiju-run-token"] || "-");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish) => "data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n";
    res.write(chunk({ role: "assistant", content: "" }, null)); res.write(chunk({ content: "hello from upstream" }, null)); res.write(chunk({}, "stop")); res.end("data: [DONE]\n\n");
    srv.seen = seen;
  });
});
srv.listen(0, "127.0.0.1", () => {
  const dir = fs.mkdtempSync("/tmp/pi-");
  fs.mkdirSync(dir + "/agent", { mode: 0o700 });
  fs.writeFileSync(dir + "/model.json", JSON.stringify({ v: 1, gateway_url: "http://127.0.0.1:" + srv.address().port,
    model: { gateway_model: "openai/gpt-fake", api: "openai-completions" }, token: "image-token-0123456789abcdef",
    run_id: "11111111-1111-4111-8111-111111111111" }), { mode: 0o600 });
  const p = spawn("pi", ["--mode", "rpc", "--no-session", "--no-extensions", "--no-approve", "--no-context-files",
    "--extension", "/opt/kaiju/pi-extensions/kaiju-models/index.js", "--extension", "/opt/kaiju/pi-extensions/kaiju-policy/index.js"], { cwd: "/workspace",
    env: { PATH: process.env.PATH, HOME: "/home/kaiju", PI_CODING_AGENT_DIR: dir + "/agent", KAIJU_MODEL_FILE: dir + "/model.json",
      PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", KAIJU_POLICY_FD: "3" },
    stdio: ["pipe", "pipe", "inherit", "pipe"] });
  const done = (msg, code) => { console.log(msg); p.kill("SIGKILL"); process.exit(code); };
  setTimeout(() => done("timeout", 1), 60000);
  const lines = (stream, onLine) => { let b = ""; stream.on("data", (d) => { b += d; let i; while ((i = b.indexOf("\n")) >= 0) { onLine(JSON.parse(b.slice(0, i))); b = b.slice(i + 1); } }); };
  lines(p.stdio[3], (m) => { if (m.type === "channel.ready") p.stdin.write(JSON.stringify({ type: "prompt", id: "p", message: "hi" }) + "\n"); });
  p.stdio[3].write(JSON.stringify({ type: "channel.hello", nonce: "image-test" }) + "\n");
  let text = "";
  lines(p.stdout, (m) => {
    // KOBE-118: the extension asks the agent for the run token over RPC (memory only, no file); answer as the agent does.
    if (m.type === "extension_ui_request" && m.method === "input" && m.title === "kaiju.run_token") p.stdin.write(JSON.stringify({ type: "extension_ui_response", id: m.id, value: "krt1.image-run-token" }) + "\n");
    if (m.type === "message_update" && m.assistantMessageEvent.type === "text_delta") text += m.assistantMessageEvent.delta;
    if (m.type === "message_end" && m.message.role === "assistant" && m.message.stopReason === "error") done("model error: " + m.message.errorMessage, 1);
    if (m.type === "agent_settled") done("ok " + srv.seen + " text=" + text, 0);
  });
});'
check "egress BASH_ENV script: root-owned, read-only (KOBE-39)" '^0:0 444$' run stat -c '%u:%g %a' /opt/kaiju/egress-env.sh
check "agent accepts the baked egress script" '^ok$' run node --input-type=module -e \
  'import { checkExtensionFile as c } from "/opt/kaiju/sandbox-agent/dist/policy/extension-file.js"; await c("/opt/kaiju/egress-env.sh", "egress-env"); console.log("ok")'
check "a tool shell gets HTTPS_PROXY from the token file through BASH_ENV (KOBE-39)" \
  '^http://9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d:image.token-1@egress-proxy.kaiju.internal:80$' run sh -c \
  'printf "image.token-1\n" > /tmp/egress-token && env -i PATH=/usr/bin:/bin BASH_ENV=/opt/kaiju/egress-env.sh KAIJU_EGRESS_TOKEN_FILE=/tmp/egress-token KAIJU_EGRESS_PROXY=http://egress-proxy.kaiju.internal:80 KAIJU_THREAD_ID=9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d bash -c '"'"'printf "%s\n" "$HTTPS_PROXY"'"'"' < /dev/null'
# Notebooks (KOBE-464, docs/specs/notebooks.md NB10): the per-thread kernel and its bridge.
check "notebook stack imports; no debugger in the image (debugpy absent)" '^ok$' run python3 -c \
  'import ipykernel, jupyter_client, nbformat, zmq, importlib.util as u; print("ok" if u.find_spec("debugpy") is None else "debugpy present")'
check "kernel bridge: root-owned, read-only (KOBE-464)" '^0:0 444 0:0 555$' run sh -c \
  'echo $(stat -c "%u:%g %a" /opt/kaiju/kernel/kaiju-kernel-bridge.py /opt/kaiju/kernel)'
check "the image turns kernels on (KAIJU_KERNEL_BRIDGE names the baked bridge)" '^/opt/kaiju/kernel/kaiju-kernel-bridge.py$' run sh -c 'echo $KAIJU_KERNEL_BRIDGE'
check "agent accepts the baked kernel bridge" '^ok$' run node --input-type=module -e \
  'import { checkExtensionFile as c } from "/opt/kaiju/sandbox-agent/dist/policy/extension-file.js"; await c(process.env.KAIJU_KERNEL_BRIDGE, "kernel-bridge"); console.log("ok")'
# Drives the bridge like the agent does (stdio JSON lines): 1+1, state kept, a matplotlib PNG, and
# no TCP listener in the container while the kernel runs. Args: the command that starts the bridge.
KERNEL_PROBE=$(cat <<'PY'
import json, subprocess, sys
p = subprocess.Popen(sys.argv[1:], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd="/workspace")
def read():
    line = p.stdout.readline()
    return json.loads(line) if line else {"ev": "eof"}
first = read()
if first["ev"] != "ready":
    sys.exit("bridge: %s" % first)
def run(code, i):
    p.stdin.write(json.dumps({"op": "execute", "id": i, "code": code}) + "\n")
    p.stdin.flush()
    outs = []
    while True:
        m = read()
        if m["ev"] == "output":
            outs.append(m["output"])
        elif m["ev"] in ("done", "died", "fatal", "eof"):
            return m, outs
_, o1 = run("x = 1\n1+1", "a")
_, o2 = run("x + 2", "b")
listeners = sum(1 for f in ("/proc/net/tcp", "/proc/net/tcp6") for l in open(f).read().splitlines()[1:] if l.split()[3] == "0A")
_, o3 = run("import matplotlib.pyplot as plt\nplt.plot([1, 2])\nplt.show()", "c")
png = sum(1 for o in o3 if "image/png" in o.get("data", {}))
p.stdin.write('{"op": "shutdown"}\n')
p.stdin.flush()
p.wait(timeout=30)
print("ok", o1[-1]["data"]["text/plain"], o2[-1]["data"]["text/plain"], "listeners=%d" % listeners, "png=%d" % png)
PY
)
check "a kernel runs 1+1 over the bridge, keeps state, draws PNG, opens no TCP port (KOBE-464)" '^ok 2 3 listeners=0 png=1$' \
  run_ws python3 -c "$KERNEL_PROBE" /usr/local/bin/python3 /opt/kaiju/kernel/kaiju-kernel-bridge.py
# KOBE-803: a variables snapshot runs silently (no execution count, nothing in `_` or `Out`), and a
# repr that raises or loops costs only that variable's repr; numpy/pandas get summaries.
KERNEL_INSPECT_PROBE=$(cat <<'PY'
import json, subprocess, sys
p = subprocess.Popen(sys.argv[1:], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd="/workspace")
read = lambda: json.loads(p.stdout.readline() or '{"ev": "eof"}')
assert read()["ev"] == "ready"
def send(m):
    p.stdin.write(json.dumps(m) + "\n")
    p.stdin.flush()
def run(code, i):
    send({"op": "execute", "id": i, "code": code})
    outs = []
    while True:
        m = read()
        if m["ev"] == "output":
            outs.append(m["output"])
        elif m["ev"] in ("done", "died", "fatal", "eof"):
            return m, outs
setup = ("import numpy as np, pandas as pd\n"
         "class Bad:\n    def __repr__(self): raise RuntimeError('x')\n"
         "class Slow:\n    def __repr__(self):\n        while True: pass\n"
         "b, s, a = Bad(), Slow(), np.zeros((3, 4))\n"
         "df = pd.DataFrame({'a': [1, 2], 'b': ['x', 'y']})\nn = 5\nn")
d1, _ = run(setup, "a")
send({"op": "inspect", "id": "i", "limits": {"per_var_ms": 200, "budget_ms": 2000}})
snap = read()
d2, o2 = run("(_, len(Out))", "b")
send({"op": "shutdown"})
p.wait(timeout=30)
v = {x["name"]: x for x in snap["snapshot"]["variables"]}
other = ",".join("%s:%s" % (x["name"], x["kind"]) for x in snap["snapshot"]["other"])
print("ok", d2["execution_count"] - d1["execution_count"], snap["snapshot"]["execution_count"] == d1["execution_count"],
      o2[-1]["data"]["text/plain"].replace(" ", ""), v["b"].get("repr_error"), v["s"].get("repr_error"),
      v["a"]["shape"], v["a"]["dtype"], v["df"]["shape"], ",".join(c["name"] + ":" + c["dtype"] for c in v["df"]["columns"]),
      v["n"]["repr"], other)
PY
)
check "a variables snapshot is silent and never reads a member's object (KOBE-803, KOBE-816)" \
  '^ok 1 True \(5,1\) not_read not_read \[3, 4\] float64 \[2, 2\] a:int64,b:(object|str) 5 Bad:class,Slow:class,np:module,pd:module$' \
  run_ws python3 -c "$KERNEL_INSPECT_PROBE" /usr/local/bin/python3 /opt/kaiju/kernel/kaiju-kernel-bridge.py
# KOBE-808: completion and documentation run none of the member's code (no property getter,
# cached_property, descriptor, `__getattr__`, `__dir__`, key hook, key hash/eq, `__class__`
# property, metaclass hook, registered completer or repr, also in an open call: the bridge's static
# resolver, never IPython's completer), stay bounded on a 10-million-entry dict (a run right after
# is immediate), start nothing while a member's timer is pending, and leave no trace (no execution
# count, nothing in Out). DataFrame columns are offered from object-dtype labels.
KERNEL_COMPLETE_PROBE=$(cat <<'PY'
import json, subprocess, sys
p = subprocess.Popen(sys.argv[1:], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd="/workspace")
read = lambda: json.loads(p.stdout.readline() or '{"ev": "eof"}')
assert read()["ev"] == "ready"
def send(m):
    p.stdin.write(json.dumps(m) + "\n")
    p.stdin.flush()
def run(code, i):
    send({"op": "execute", "id": i, "code": code})
    outs = []
    while True:
        m = read()
        if m["ev"] == "output":
            outs.append(m["output"])
        elif m["ev"] in ("done", "died", "fatal", "eof"):
            return m, outs
setup = ("import pandas as pd, functools, threading, time\nhits = []\nL = threading.Lock()\n"
         "class C:\n    @property\n    def p(self): hits.append('p'); return self\n"
         "    @functools.cached_property\n"
         "    def cp(self): hits.append('cp'); L.acquire(); time.sleep(2); L.release(); return self\n"
         "    def m(self, x, y=2):\n        '''Doc of m.'''\n"
         "    def __getattr__(self, n): hits.append('g'); raise AttributeError(n)\n"
         "    def __repr__(self): hits.append('r'); return 'C'\n"
         "class Desc:\n    def __get__(self, o, t=None): hits.append('desc'); return self\n"
         "class HD:\n    d = Desc()\n"
         "class Key:\n    def __hash__(self): hits.append('hash'); return 1\n"
         "    def __eq__(self, o): hits.append('eq'); return False\n"
         "class K:\n    def __dir__(self): hits.append('dir'); return ['zz']\n"
         "    def _ipython_key_completions_(self): hits.append('keys'); return ['zz']\n"
         "    def __getattr__(self, n): hits.append('k:' + n); raise AttributeError(n)\n"
         "class LZ:\n    @property\n    def __class__(self): hits.append('cls'); return C\n"
         "    def m(self, a): pass\n"
         "class M(type):\n    def __getattr__(cls, n): hits.append('meta:' + n); raise AttributeError(n)\n"
         "    def __getattribute__(cls, n): hits.append('metaga:' + n); return type.__getattribute__(cls, n)\n"
         "class WM(metaclass=M):\n    x = 1\n    def __init__(self, a): pass\n"
         "from IPython.utils.generics import complete_object\nclass Reg: pass\n"
         "@complete_object.register(Reg)\ndef _reg(o, prev): hits.append('registered'); return prev\n"
         "k, lz, hd, reg = K(), LZ(), HD(), Reg()\ndd = {Key(): 1, 1: C()}\n"
         "class PX:\n    def __getattr__(self, n): hits.append('px:' + n); return self\n"
         "    @property\n    def __class__(self): hits.append('pxcls'); return C\n"
         "px = PX()\nbig = dict.fromkeys(range(10_000_000))\n"
         "c = C()\ndf = pd.DataFrame({'alpha': [1], 'beta': [2]})\n"
         "df.columns = pd.Index(['alpha', 'beta'], dtype=object)\nmy_value = 3\nhits.clear()")
d1, _ = run(setup, "a")
def complete(code):
    send({"op": "complete", "id": code, "code": code, "cursor": len(code), "timeout_ms": 2000})
    m = read()
    return ",".join(x["text"] for x in m["result"]["matches"]) if "result" in m else "!" + m["error"]
got = [complete("my_v"), complete("df['"), complete("df.alp"), complete("c.p."), complete("c.p.m")]
for hostile in ("k.", "k[", "(k).", "lz.", "lz[", "WM.", "WM.x.", "c.cp.", "hd.d.", "dd[1].", "reg.",
                "c.p.m(", "c.cp.m(", "lz(", "px.m(", "WM(", "hd.d.bit_length("):
    complete(hostile)
import time
started = time.monotonic()
complete("big[")
big_done = time.monotonic() - started
started = time.monotonic()
run("after_big = 1", "after-big")
big = "big=ok" if big_done < 1 and time.monotonic() - started < 1 else "big=slow"
send({"op": "doc", "id": "d", "name": "c.m", "timeout_ms": 2000})
doc = read()["result"]
for i, name in enumerate(("c.p", "c.cp", "hd.d", "lz", "lz.m", "k", "k.x", "WM", "WM.x")):
    send({"op": "doc", "id": "e%d" % i, "name": name, "timeout_ms": 2000})
    read()
# A timer of the member's is pending: completion does not start (its handler would run inside).
run("import signal\nsignal.signal(signal.SIGALRM, lambda *a: hits.append('alarm'))\n"
    "previous_timer = signal.setitimer(signal.ITIMER_REAL, 30)", "t")
timer = "timer=refused" if complete("my_v") == "!timer" else "timer=ran"
d2, o2 = run("signal.setitimer(signal.ITIMER_REAL, 0)\n"
             "(','.join(hits) or '-', L.locked(), 'cp' in c.__dict__, len(Out))", "b")
send({"op": "shutdown"})
p.wait(timeout=30)
print("ok", "|".join(got), timer, big, doc["signature"], doc["doc"], d2["execution_count"] - d1["execution_count"],
      o2[-1]["data"]["text/plain"].replace(" ", ""))
PY
)
check "kernel completion and docs run no member code and leave no trace (KOBE-808)" \
  "^ok my_value\|alpha,beta\|alpha\|\| timer=refused big=ok m\(x, y=2\) Doc of m\. 3 \('-',False,False,0\)$" \
  run_ws python3 -c "$KERNEL_COMPLETE_PROBE" /usr/local/bin/python3 /opt/kaiju/kernel/kaiju-kernel-bridge.py
# KOBE-808 review round 4, KOBE-816: completion, docs and the variables snapshot travel as
# complete_request / inspect_request answered by the bridge's static code, so none of the member's
# execution hooks, input transformers, `str` formatter, warnings hook, autoreload or `__repr__` run,
# and the execution count, history and Out stay put.
check "kernel completion, docs and variables fire none of the execution machinery (KOBE-808, KOBE-816)" \
  '^ok 0 1 0 0 cell_hooks_fire my_value\|method\|alpha=,beta=\|alpha= method\(alpha, beta=1\) vars=3,not_read,\[0\.0, 1\.0, 2\.0\],name,secret_absent,shown='"'"'sk-live-123'"'"'$' \
  run_ws python3 -c "$(cat "$(dirname "$0")/kernel-transport-probe.py")" \
  /usr/local/bin/python3 /opt/kaiju/kernel/kaiju-kernel-bridge.py
run_ws_line() { run_ws "$@" | tr '\n' ' ' | sed 's/ $//'; }
# NB17: a kernel reaches the internet like the shell tool: before each cell the bridge turns the
# token file (never the token) into proxy variables, so a rotated token is used by the next cell.
KERNEL_EGRESS_PROBE=$(cat <<'PY'
import json, os, subprocess, sys
open("/tmp/egress-token", "w").write("image.token-1\n")
env = dict(os.environ, KAIJU_EGRESS_TOKEN_FILE="/tmp/egress-token", KAIJU_EGRESS_PROXY="http://egress-proxy.kaiju.internal:80",
           KAIJU_THREAD_ID="9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d")
p = subprocess.Popen(sys.argv[1:], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd="/workspace", env=env)
read = lambda: json.loads(p.stdout.readline())
assert read()["ev"] == "ready"
def run(i):
    p.stdin.write(json.dumps({"op": "execute", "id": i, "code": "import os; print(os.environ.get('HTTPS_PROXY'))"}) + "\n")
    p.stdin.flush()
    out = ""
    while True:
        m = read()
        if m["ev"] == "output":
            out += m["output"].get("text", "")
        elif m["ev"] == "done":
            return out.strip()
first = run("a")
open("/tmp/egress-token", "w").write("image.token-2\n")
second = run("b")
p.stdin.write('{"op": "shutdown"}\n')
p.stdin.flush()
p.wait(timeout=30)
print(first)
print(second)
PY
)
check "a kernel gets HTTPS_PROXY from the rotating token file before each cell (NB17)" \
  '^http://9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d:image.token-1@egress-proxy.kaiju.internal:80 http://9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d:image.token-2@egress-proxy.kaiju.internal:80$' \
  run_ws_line python3 -c "$KERNEL_EGRESS_PROBE" /usr/local/bin/python3 /opt/kaiju/kernel/kaiju-kernel-bridge.py
# KOBE-317: the former built-in skills are catalog skills the server ships; the image bakes none.
check "no skills baked into the image (they arrive as bundles)" '^none$' run sh -c \
  '[ -e /opt/kaiju/skills ] && echo baked || echo none'
# Their sample scripts still run on the image's stack with no network and a read-only copy: the
# package set (services/server/builtin-skills) is streamed in as a tar, as a run's bundle would be.
SKILLS_SRC="$(cd "$(dirname "$0")/../../services/server/builtin-skills" && pwd)"
offline_skills() { tar -C "$SKILLS_SRC" -cf - . | docker run -i "${HARDENED[@]}" --network none --workdir /tmp --entrypoint "$1" "$IMAGE" "${@:2}"; }
check "Kaiju skills: the seven packages with a matching SKILL.md name" '^ok$' offline_skills sh -c \
  'mkdir /tmp/sk && tar -xf - -C /tmp/sk && for n in data-analysis charts docx pdf xlsx code-review skill-creator; do grep -q "^name: $n\$" /tmp/sk/$n/SKILL.md || { echo "bad $n"; exit 1; }; done; echo ok'
check "Kaiju skills: no skill script needs the network or a writable skill dir (--network none)" '^ok$' offline_skills sh -c '
set -e; mkdir /tmp/sk; tar -xf - -C /tmp/sk; chmod -R a-w /tmp/sk; S=/tmp/sk; mkdir /tmp/w; cd /tmp/w; export PYTHONDONTWRITEBYTECODE=1
python $S/data-analysis/scripts/describe.py $S/data-analysis/scripts/sample.csv | grep -q "rows: 6"
python $S/data-analysis/scripts/sql.py "select region, sum(amount) a from s group by 1 order by 1" --table s=$S/data-analysis/scripts/sample.csv --out r.csv | grep -q "310.35"
python $S/charts/scripts/chart.py $S/charts/scripts/sample.csv --kind bar --x region --y amount --agg sum --title t --out c.png >/dev/null
[ "$(head -c 8 c.png | od -An -tx1 | tr -d " \n")" = 89504e470d0a1a0a ] && [ "$(wc -c < c.png)" -gt 5000 ]
python $S/docx/scripts/md_to_docx.py $S/docx/scripts/sample.md s.docx --title T >/dev/null
python $S/docx/scripts/docx_text.py s.docx | grep -q "^| south | 310.35 |"
python $S/pdf/scripts/md_to_pdf.py $S/pdf/scripts/sample.md s.pdf --title T >/dev/null
python $S/pdf/scripts/pdf_text.py s.pdf | grep -q "Sample report"
python $S/pdf/scripts/pdf_pages.py m.pdf s.pdf s.pdf:1 | grep -q "2 pages"
python $S/skill-creator/scripts/init_skill.py demo --dir /tmp/w/sk --scripts | grep -q "created /tmp/w/sk/demo/SKILL.md"
python $S/skill-creator/scripts/validate.py /tmp/w/sk/demo | grep -q "0 errors"
python $S/skill-creator/scripts/package.py /tmp/w/sk/demo --out d.zip | grep -q "Name:         demo"
python -c "import zipfile; assert zipfile.ZipFile(\"d.zip\").namelist() == [\"SKILL.md\"]"
python $S/xlsx/scripts/csv_to_xlsx.py $S/xlsx/scripts/sample.csv s.xlsx --total-row >/dev/null
python $S/xlsx/scripts/xlsx_dump.py s.xlsx --formulas | grep -q "=SUM(D2:D7)"
python $S/code-review/scripts/scan.py $S/code-review/scripts/sample.py | grep -q "4 finding"
echo ok'
check "/workspace in the image is owned by uid 1000" '^1000:1000$' run stat -c '%u:%g' /workspace
check "workspace (volume) is writable" '^ok$' run_ws sh -c 'touch /workspace/x && echo ok'
check "no setuid/setgid binaries" '^none$' run sh -c 'f=$(find / -xdev -perm /6000 -type f 2>/dev/null); [ -z "$f" ] && echo none || echo "$f"'
check "nothing outside /workspace, /tmp, \$HOME is writable by uid 1000" '^none$' run sh -c \
  'f=$(find /bin /sbin /lib /usr /opt /etc /root /var /srv -xdev -writable 2>/dev/null | grep -v "^/var/tmp" | head -5); [ -z "$f" ] && echo none || echo "$f"'
check "no private keys or credential files baked in" '^none$' run sh -c \
  'f=$( (grep -rlI "PRIVATE KEY" /opt/kaiju /home/kaiju /etc --exclude-dir=ssl 2>/dev/null; find /opt/kaiju /home /etc -xdev \( -name ".env*" -o -name ".npmrc" -o -name "*.pem" -o -name "id_rsa*" \) -not -path "/etc/ssl/*" 2>/dev/null) | head -5); [ -z "$f" ] && echo none || echo "$f"'
check "no secrets in the environment" '^ok$' run sh -c 'env | grep -Eiq "(api_?key|token|secret|password)=" && echo leaked || echo ok'

# KOBE-71: Pi identities. The pod adds SETUID/SETGID and allows privilege escalation, and gives the
# agent (uid 1000) the groups kaiju-agent (1001) and the Pi identities' groups (2000+).
PRIVSEP=(--rm --read-only --cap-drop ALL --cap-add SETUID --cap-add SETGID --user 1000:1000
  --group-add 1001 --group-add 2000 --group-add 2001 --tmpfs /tmp --tmpfs /home/kaiju:uid=1000,gid=1000)
run_ps() { docker run "${PRIVSEP[@]}" --entrypoint "$1" "$IMAGE" "${@:2}"; }
R=/opt/kaiju/bin/kaiju-runas
check "kaiju-runas: the only file with capabilities, setuid+setgid, root:kaiju-agent 0750" \
  "^$R cap_setgid,cap_setuid=ep root:kaiju-agent 750\$" run sh -c \
  "getcap -r /bin /sbin /lib /usr /opt /etc 2>/dev/null | tr '\n' ' '; stat -c '%U:%G %a' $R"
check "kaiju-runas starts a Pi identity: own uid/gid, workspace group, no capabilities, no_new_privs, umask 002" \
  '^uid=2000 gid=2000 groups=1000,2000 caps=0000000000000000/0000000000000000 nnp=1 umask=0002$' run_ps \
  $R 2000 sh -c 'echo "uid=$(id -u) gid=$(id -g) groups=$(id -G | tr " " "\n" | sort -n | paste -sd,) caps=$(awk "/^CapPrm/{p=\$2} /^CapEff/{e=\$2} END{print p \"/\" e}" /proc/self/status) nnp=$(awk "/^NoNewPrivs/{print \$2}" /proc/self/status) umask=$(umask)"'
check "kaiju-runas hands Pi fd 3 (policy), fd 4 (kaiju-tools) and fd 5 (executor relay) and closes everything above" '^open3 open4 open5 closed6 closed7$' run_ps sh -c \
  "exec 3<>/dev/null 4<>/dev/null 5<>/dev/null 6<>/dev/null 7<>/dev/null; $R 2000 sh -c 'for n in 3 4 5 6 7; do if [ -e /proc/self/fd/\$n ]; then printf \"open%s \" \$n; else printf \"closed%s \" \$n; fi; done' | sed 's/ \$//'"
check "kaiju-reclaim: root-owned, read-only" '^root:root 555$' run stat -c '%U:%G %a' /opt/kaiju/bin/kaiju-reclaim
check "as an identity, a process cannot ptrace or read the memory of its parent (--probe-ptrace)" '^probe=0$' run_ps \
  sh -c "$R 2000 --probe-ptrace; echo probe=\$?"
check "a Pi identity's processes are capped (RLIMIT_NPROC 1024)" 'Max processes +1024 +1024' run_ps $R 2000 grep 'Max processes' /proc/self/limits
check "kaiju-reclaim gives an identity's private files to the workspace group" '^1000 660$' run_ps sh -c \
  "$R 2000 sh -c 'umask 077; echo s > /tmp/f'; $R 2000 /opt/kaiju/bin/kaiju-reclaim 1000 /tmp; stat -c '%g %a' /tmp/f"
check "kaiju-reclaim reaches files inside owner-only (000) directories" '^1000 660 1000 770$' run_ps sh -c \
  "$R 2000 sh -c 'umask 077; mkdir -p /tmp/d/e; echo s > /tmp/d/e/f; echo s > /tmp/d/g; chmod 000 /tmp/d/e /tmp/d';
   $R 2000 /opt/kaiju/bin/kaiju-reclaim 1000 /tmp; echo \$(stat -c '%g %a' /tmp/d/e/f) \$(stat -c '%g %a' /tmp/d/e)"
check "kaiju-reclaim deletes what the identity left in the runtime root (a purge dir)" '^left=0 other=kept rc=0$' run_ps sh -c \
  "mkdir -m 3777 /tmp/rt; echo keep > /tmp/rt/agent-file;
   $R 2000 sh -c 'umask 077; echo s > /tmp/rt/x; mkdir /tmp/rt/dd; echo s > /tmp/rt/dd/f; chmod 000 /tmp/rt/dd';
   $R 2000 /opt/kaiju/bin/kaiju-reclaim 1000 /tmp -- /tmp/rt; rc=\$?;
   echo left=\$(ls /tmp/rt | grep -vc '^agent-file\$') other=\$(cat /tmp/rt/agent-file >/dev/null && echo kept) rc=\$rc"
check "kaiju-reclaim exits 70 when something the identity owns cannot be reclaimed" '^rc=70$' run_ps sh -c \
  "mkdir -m 1777 /tmp/p; $R 2000 sh -c 'echo s > /tmp/p/x'; chmod 755 /tmp/p;
   $R 2000 /opt/kaiju/bin/kaiju-reclaim 1000 -- /tmp/p 2>/dev/null; echo rc=\$?"
check "a Pi identity cannot run kaiju-runas" 'Permission denied' run_ps sh -c "$R 2000 $R 2001 id 2>&1; true"
check "kaiju-runas refuses anyone but the agent" 'only the sandbox agent' host sh -c \
  "docker run --rm --cap-drop ALL --cap-add SETUID --cap-add SETGID --user 2000:1001 --entrypoint $R \"$IMAGE\" 2001 id 2>&1; true"
check "kaiju-runas refuses uids outside the Pi and partner ranges" '^64 64 64 64 64 64$' run_ps sh -c \
  "for u in 0 1000 1999 2064 2999 3064; do $R \$u id >/dev/null 2>&1; printf '%s ' \$?; done | sed 's/ \$//'"
check "--kill-all ends every process of the identity, nothing else" '^left=0 agent=alive$' run_ps sh -c \
  "sleep 60 & a=\$!; $R 2001 sleep 60 & $R 2001 sh -c 'sleep 60 & sleep 60 & wait' & sleep 1; $R 2001 --kill-all; sleep 0.3;
   echo \"left=\$(ps -eo uid=,stat= | awk '\$1==2001 && \$2 !~ /^Z/' | wc -l) agent=\$(kill -0 \$a && echo alive)\""
check "a Pi identity cannot read the agent's files or signal it" '^denied denied$' run_ps sh -c \
  "umask 077; mkdir -p /tmp/agent && echo secret > /tmp/agent/token; sleep 60 & a=\$!;
   r=\$($R 2000 cat /tmp/agent/token 2>&1 | grep -q 'Permission denied' && echo denied);
   k=\$($R 2000 sh -c \"kill -0 \$a\" 2>&1 | grep -q 'not permitted' && echo denied); echo \"\$r \$k\""
# KOBE-166: partner (tool) uids 3000-3063, one per Pi identity (uid + 1000).
PAIRED=("${PRIVSEP[@]}" --group-add 3000 --group-add 3001)
run_pair() { docker run "${PAIRED[@]}" --entrypoint "$1" "$IMAGE" "${@:2}"; }
check "passwd and group have the 64 Pi identities and their 64 partners, paired by number" '^64 64 ok$' run sh -c \
  'p=$(getent passwd | grep -c "^kaiju-pi-"); t=$(getent passwd | grep -c "^kaiju-tool-"); ok=ok;
   for n in 0 17 63; do [ "$(id -u kaiju-pi-$n)" = "$((2000+n))" ] && [ "$(id -u kaiju-tool-$n)" = "$((3000+n))" ] \
     && [ "$(id -g kaiju-tool-$n)" = "$((3000+n))" ] && [ "$(id -G kaiju-tool-$n)" = "$((3000+n))" ] || ok=bad; done; echo "$p $t $ok"'
check "kaiju-runas starts a partner uid: own uid/gid, workspace group only, no capabilities, no_new_privs, umask 002" \
  '^uid=3001 gid=3001 groups=1000,3001 caps=0000000000000000/0000000000000000 nnp=1 umask=0002$' run_pair \
  $R 3001 sh -c 'echo "uid=$(id -u) gid=$(id -g) groups=$(id -G | tr " " "\n" | sort -n | paste -sd,) caps=$(awk "/^CapPrm/{p=\$2} /^CapEff/{e=\$2} END{print p \"/\" e}" /proc/self/status) nnp=$(awk "/^NoNewPrivs/{print \$2}" /proc/self/status) umask=$(umask)"'
check "kaiju-runas hands a partner uid stdio only (no fd 3, 4 or 5)" '^closed3 closed4 closed5$' run_pair sh -c \
  "exec 3<>/dev/null 4<>/dev/null 5<>/dev/null; $R 3000 sh -c 'for n in 3 4 5; do if [ -e /proc/self/fd/\$n ]; then printf \"open%s \" \$n; else printf \"closed%s \" \$n; fi; done' | sed 's/ \$//'"
check "the tool executor (KOBE-167) runs as a partner uid, from the agent's dist, and answers on its stdio" \
  '^\{"id":"a","ok":true,"kind":"dir","size":[0-9]+\}$' run_pair sh -c \
  "printf '{\"id\":\"a\",\"op\":\"stat\",\"path\":\"/tmp\"}\n' | $R 3000 node /opt/kaiju/sandbox-agent/dist/exec/executor/main.js"
check "as a partner uid, a process cannot ptrace or read the memory of its parent (--probe-ptrace)" '^probe=0$' run_pair \
  sh -c "$R 3000 --probe-ptrace; echo probe=\$?"
check "a partner uid cannot run kaiju-runas" 'Permission denied' run_pair sh -c "$R 3000 $R 2000 id 2>&1; true"
check "a partner uid cannot signal its Pi, write the Pi's private dir or read its /proc environ" '^denied denied denied$' run_pair sh -c \
  "mkdir -m 2770 /tmp/pidir; chgrp 2000 /tmp/pidir; $R 2000 sleep 60 & sleep 0.5; p=\$(pgrep -u 2000 sleep);
   k=\$($R 3000 kill -9 \$p 2>&1 | grep -q 'not permitted' && echo denied);
   w=\$($R 3000 sh -c 'echo x > /tmp/pidir/f' 2>&1 | grep -q 'Permission denied' && echo denied);
   e=\$($R 3000 cat /proc/\$p/environ 2>&1 | grep -q 'Permission denied' && echo denied); echo \"\$k \$w \$e\""
check "--kill-all ends every process of a partner uid, nothing else" '^left=0 pi=alive$' run_pair sh -c \
  "$R 2000 sleep 60 & $R 3000 sleep 60 & $R 3000 sh -c 'sleep 60 & sleep 60 & wait' & sleep 1; $R 3000 --kill-all; sleep 0.3;
   echo \"left=\$(ps -eo uid=,stat= | awk '\$1==3000 && \$2 !~ /^Z/' | wc -l) pi=\$([ \$(pgrep -cu 2000 sleep) -ge 1 ] && echo alive)\""
check "kaiju-reclaim gives a partner uid's private files to the workspace group" '^1000 660$' run_pair sh -c \
  "$R 3000 sh -c 'umask 077; echo s > /tmp/f'; $R 3000 /opt/kaiju/bin/kaiju-reclaim 1000 /tmp; stat -c '%g %a' /tmp/f"
# KOBE-882: Pi writes the full text of a truncated result (here a large MCP result, through Pi's own
# convertMcpResult; Pi 1.6 moved limitMcpContent into pi-mcp, KOBE-890) owner-only into its private
# TMPDIR, which the tools (the partner uid) cannot open. The baked kaiju-exec hands it over: Pi's
# process reads it and the executor, as the partner uid, creates an owner-only copy in the thread's
# output dir (agent-owned, partner's group, 2770).
# The agent relays Pi <-> executor over FIFOs here, as it does over fd 5 in a pod.
SPILL_PROBE=$(cat <<'SH'
set -eu
R=/opt/kaiju/bin/kaiju-runas EX=/opt/kaiju/sandbox-agent/dist/exec/executor/main.js
denied() { if "$@" >/dev/null 2>&1; then echo readable; else echo denied; fi; }
root=$(node --input-type=module -e 'import { preparePiPrivateDirs as p } from "/opt/kaiju/sandbox-agent/dist/threads/exec-wiring.js"; console.log((await p("/tmp", { uid: 2000, gid: 2000 })).root)')
export TMPDIR="$root/tmp"
spilled=$($R 2000 node --input-type=module -e '
import { convertMcpResult } from "/opt/pi/node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/tools.js";
const big = JSON.stringify({ results: Array.from({ length: 4000 }, (_, i) => ({ i, title: `result ${i}` })) });
const r = await convertMcpResult("exa", "agent_run", { content: [{ type: "text", text: big }] });
console.log(/\[Full output: (\S+) \(read it/.exec(r.content[0].text)[1]);')
case "$spilled" in "$root"/tmp/pi-mcp-*.txt) ;; *) echo "unexpected spill path $spilled"; exit 1 ;; esac
before=$(denied $R 3000 cat "$spilled")
mkdir -m 0777 /tmp/relay && mkfifo -m 0666 /tmp/relay/req /tmp/relay/rep
$R 3000 node "$EX" <>/tmp/relay/req >/tmp/relay/rep &
copy=$($R 2000 node --input-type=module -e '
import { constants as C, openSync } from "node:fs";
import net from "node:net";
import { Duplex } from "node:stream";
import { ExecClient } from "/opt/kaiju/pi-extensions/kaiju-exec/client.js";
import { handOverSpills } from "/opt/kaiju/pi-extensions/kaiju-exec/spill.js";
const [file, outDir] = process.argv.slice(1);
// Non-blocking FIFO ends on the event loop (a blocked thread-pool read would keep node from exiting).
const readable = new net.Socket({ fd: openSync("/tmp/relay/rep", C.O_RDWR | C.O_NONBLOCK), readable: true, writable: false });
let fd;
for (let i = 0; fd === undefined; i += 1) {
  try { fd = openSync("/tmp/relay/req", C.O_WRONLY | C.O_NONBLOCK); }
  catch (e) { if (e.code !== "ENXIO" || i > 100) throw e; await new Promise((r) => setTimeout(r, 50)); }
}
const writable = new net.Socket({ fd, readable: false, writable: true });
// As Pi reports it (KOBE-888: the path comes from the result details, never from tool output).
const r = await handOverSpills({ content: [{ type: "text", text: `[Full output: ${file} (read it with offset/limit)]` }],
  details: { server: "exa", tool: "agent_run", fullOutputPath: file } },
  new ExecClient(Duplex.from({ readable, writable })), { piTmp: process.env.TMPDIR, outDir });
console.log(/\[Full output: (\S+) \(read it/.exec(r.content[0].text)?.[1] ?? JSON.stringify(r));
process.exit(0);' "$spilled" "$root/out")
$R 3000 --kill-all
case "$copy" in "$root"/out/pi-mcp-*.txt) ;; *) echo "unexpected copy $copy"; exit 1 ;; esac
owner=$(stat -c '%u:%a' "$copy")
python=$($R 3000 python3 -c 'import json, sys; print(len(json.load(open(sys.argv[1]))["results"]))' "$copy")
read=$(printf '{"id":"r","op":"read","path":"%s","offset":0,"length":12}\n' "$copy" | $R 3000 node "$EX" | grep -c '"ok":true')
echo "before=$before owner=$owner tool_cat=$(denied $R 3000 cat "$copy" | sed s/readable/ok/) python=$python read=$read" \
  "other_tool=$(denied $R 3001 cat "$copy") other_tool_dir=$(denied $R 3001 ls "$root/out") other_pi=$(denied $R 2001 cat "$copy")" \
  "own_pi=$(denied $R 2000 cat "$copy") pi_copy=$([ -e "$spilled" ] && echo kept || echo gone)" \
  "removed=$(rm -rf "$root" && [ ! -e "$root" ] && echo yes)"
SH
)
check "KOBE-882: a spilled MCP result is handed to this thread's tool uid only (bash, python, read); Pi's private copy goes" \
  '^before=denied owner=3000:600 tool_cat=ok python=4000 read=1 other_tool=denied other_tool_dir=denied other_pi=denied own_pi=denied pi_copy=gone removed=yes$' \
  run_pair sh -c "$SPILL_PROBE"
run_pair_ws() { docker run "${PAIRED[@]}" --tmpfs /workspace:uid=1000,gid=1000 --entrypoint "$1" "$IMAGE" "${@:2}"; }
check "git trusts repositories owned by another uid under /workspace only (system safe.directory, root-owned)" \
  '^trusted untrusted root:root$' run_pair_ws sh -c \
  "mkdir -p /workspace/a/b /tmp/r && git init -q /workspace/a/b && git init -q /tmp/r;
   $R 3000 git -C /workspace/a/b status >/dev/null 2>&1 && printf 'trusted ' || printf 'bad-workspace ';
   $R 3000 git -C /tmp/r status >/dev/null 2>&1 && printf 'bad-tmp ' || printf 'untrusted ';
   stat -c '%U:%G' /etc/gitconfig"
check "a kernel runs as a partner uid through kaiju-runas (KOBE-464)" '^ok 2 3 listeners=0 png=1$' run_pair_ws \
  python3 -c "$KERNEL_PROBE" $R 3000 /usr/local/bin/python3 /opt/kaiju/kernel/kaiju-kernel-bridge.py
# KOBE-830: the users were renamed from `kobe`, `kobe-agent`, `kobe-pi-<n>`, `kobe-tool-<n>` with
# the same numeric ids (volumes own files by number), and `/home/kobe` stays as a root-owned symlink
# to `/home/kaiju` so stored absolute paths (virtualenvs, tool configs, Pi sessions) keep resolving.
check "users renamed with the same numeric ids, all homes /home/kaiju, no old names left (KOBE-830)" \
  '^kaiju=1000:1000:/home/kaiju kaiju-agent=1001 pi=2000,2063 tool=3000,3063 homes=1 old=0$' run sh -c \
  'echo "kaiju=$(getent passwd kaiju | cut -d: -f3,4,6) kaiju-agent=$(getent group kaiju-agent | cut -d: -f3)" \
     "pi=$(id -u kaiju-pi-0),$(id -g kaiju-pi-63) tool=$(id -u kaiju-tool-0),$(id -g kaiju-tool-63)" \
     "homes=$(getent passwd | awk -F: "\$3 == 1000 || (\$3 >= 2000 && \$3 <= 3063) { print \$6 }" | sort -u | grep -c .)" \
     "old=$( (getent passwd; getent group) | grep -c "^kobe")"'
check "/home/kobe is a root-owned symlink to /home/kaiju in a root-owned /home (KOBE-830)" \
  '^root:root symbolic link -> /home/kaiju; /home root:root 755; resolves /home/kaiju$' run sh -c \
  'echo "$(stat -c "%U:%G %F" /home/kobe) -> $(readlink /home/kobe); /home $(stat -c "%U:%G %a" /home); resolves $(cd /home/kobe && pwd -P)"'
# Not just the read-only root: on a writable one too, neither the agent, a Pi identity nor a
# partner (tool) uid can replace, move or remove the link, or add anything to /home.
RW_PAIRED=(--rm --cap-drop ALL --cap-add SETUID --cap-add SETGID --user 1000:1000 --group-add 1001
  --group-add 2000 --group-add 3000 --tmpfs /tmp --tmpfs /home/kaiju:uid=1000,gid=1000)
LINK_TRY='for u in 1000 2000 3000; do
    if [ $u = 1000 ]; then as=; else as="'"$R"' $u"; fi
    $as sh -c "ln -sfn /tmp /home/kobe; rm -f /home/kobe; mv /home/kobe /home/k2; mkdir /home/x" 2>/dev/null
    printf "%s:%s " $u "$(readlink /home/kobe)"
  done; echo "home=$(ls /home | paste -sd,)"'
check "no sandbox uid can repoint or remove /home/kobe, even on a writable root filesystem (KOBE-830)" \
  '^1000:/home/kaiju 2000:/home/kaiju 3000:/home/kaiju home=kaiju,kobe$' host \
  docker run "${RW_PAIRED[@]}" --entrypoint sh "$IMAGE" -c "$LINK_TRY"
# The home volume (an emptyDir in the pod, not on a volume that persists) is mounted at /home/kaiju;
# a venv whose shebangs and pyvenv.cfg name /home/kobe, as one made before the rename does, runs.
VENV_TRY='python3 -m venv /home/kobe/venv >/dev/null 2>&1 || exit 1
  echo "shebang=$(head -1 /home/kaiju/venv/bin/pip)" \
    "cfg=$(sed -n "s/^command = .* -m venv //p" /home/kaiju/venv/pyvenv.cfg)" \
    "old=$(/home/kobe/venv/bin/pip --version | cut -d" " -f1)" \
    "new=$(/home/kaiju/venv/bin/pip --version | cut -d" " -f1)" \
    "prefix=$(/home/kobe/venv/bin/python -c "import sys; print(sys.prefix)")"'
check "a virtualenv made under /home/kobe (before the rename) still runs, by either path (KOBE-830)" \
  '^shebang=#!/home/kobe/venv/bin/python3? cfg=/home/kobe/venv old=pip new=pip prefix=/home/kobe/venv$' host \
  docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 --tmpfs /tmp \
  --tmpfs /home/kaiju:uid=1000,gid=1000,exec --entrypoint sh "$IMAGE" -c "$VENV_TRY"
# Fail closed: an agent asked for Pi identities (KAIJU_PI_RUNAS) that cannot switch uids (here: no
# capabilities, no_new_privs) refuses to start rather than run Pi as itself.
check "the agent refuses to start when it cannot run Pi under its own uid" 'cannot start processes as a Pi identity' host sh -c \
  "docker run ${HARDENED[*]} --group-add 1001 --group-add 2000 --group-add 2001 --group-add 2002 --group-add 2003 \
     --group-add 2004 --group-add 2005 --group-add 2006 --group-add 2007 \
     -e KAIJU_SERVER_URL=ws://127.0.0.1:9 -e KAIJU_SANDBOX_ID=11111111-1111-4111-8111-111111111111 \
     -e KAIJU_PI_RUNAS=$R \"$IMAGE\" 2>&1; true"

exit "$failed"
