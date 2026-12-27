import { SCAN_VERDICTS } from "@kaiju/protocol";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";

export // --- Review queue and switches (`routes/team-skill-review.ts`) ---

const storedFinding = obj({
  category: str,
  rule: str,
  file: str,
  line: int,
  excerpt: str,
  "severity?": str,
});

export const review = obj({
  skillId: uuid,
  slug: str,
  version: int,
  semver: str,
  contentHash: str,
  scope: oneOfStrings("team", "personal"),
  unscanned: bool,
  status: oneOfStrings("pending", "approved", "rejected"),
  flagged: bool,
  verdict: oneOfStrings(...SCAN_VERDICTS),
  findingsDigest: str,
  findings: arr(storedFinding),
  scripts: arr(str),
  skipped: arr(str),
  scannedAt: dateTime,
  blocked: bool,
  suspended: bool,
  reviewedBy: nullable(uuid),
  reviewedAt: nullable(dateTime),
  reviewNote: nullable(str),
});
