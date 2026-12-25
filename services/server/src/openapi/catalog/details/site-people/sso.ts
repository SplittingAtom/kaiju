import {
  createSchema as createSsoProviderSchema,
  patchSchema as patchSsoProviderSchema,
  target as ssoDiscoveryTargetSchema,
} from "../../../../routes/site-sso.js";
import { createMappingSchema } from "../../../../sso/mappings.js";
import { mfaRuleSchema } from "../../../../sso/schemas.js";
import { jsonSchemaOf, named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { teamRole } from "./shared.js";

// --- SSO ---------------------------------------------------------------------------------

const ssoProvider = obj({
  id: uuid,
  slug: str,
  kind: oneOfStrings("entra", "oidc"),
  displayName: str,
  issuer: str,
  tenantId: nullable(str),
  clientId: str,
  subjectClaim: oneOfStrings("oid", "sub"),
  accessClaim: oneOfStrings("roles", "groups"),
  mfaRule: jsonSchemaOf(mfaRuleSchema, "output"),
  allowedEmailDomains: arr(str),
  jitProvisioning: bool,
  maxSessionHours: nullable(int),
  enabled: bool,
  managedBy: oneOfStrings("console", "helm"),
  clientSecret: {
    ...oneOfStrings("set", "missing"),
    description: "Never the secret: whether one is stored (or the Helm Secret mounted).",
  },
  redirectUri: str,
  linkedIdentities: int,
  createdAt: dateTime,
  updatedAt: dateTime,
});

/** `DiscoveryReport` (`sso/discovery.ts`); the failure codes are type unions there. */
const discovery = obj({
  ok: bool,
  issuer: nullable(str),
  checks: arr(
    obj({
      id: oneOfStrings(
        "tenant_pinned",
        "address_allowed",
        "reachable",
        "issuer_match",
        "code_flow",
        "pkce_s256",
        "endpoints_allowed",
      ),
      ok: bool,
      message: str,
    }),
  ),
  "failure?": { ...str, description: "The first failed check's code." },
  "message?": str,
});

const SsoDiscovery = untyped("SsoDiscoveryResult", obj({ discovery }));

const SsoProvider = untyped("SsoProviderResponse", obj({ provider: ssoProvider }));

const scimToken = obj({
  id: uuid,
  prefix: str,
  createdAt: dateTime,
  lastUsedAt: nullable(dateTime),
  revokedAt: nullable(dateTime),
});

const scimTokenCreated = (replaces: boolean) => ({
  token: { ...str, description: "The token itself: shown in this answer only, never again." },
  credential: scimToken,
  ...(replaces ? { replaces: uuid } : {}),
  baseUrl: str,
});

const ssoMapping = obj({
  id: uuid,
  providerId: uuid,
  claimValue: str,
  teamId: uuid,
  teamSlug: str,
  teamName: str,
  role: teamRole,
  createdAt: dateTime,
});

const appliesAt = oneOfStrings("next_sign_in");

const linkExpectation = obj({
  providerId: uuid,
  providerName: str,
  createdAt: dateTime,
  expiresAt: dateTime,
});

const SSO_OFF = "Every SSO route answers 404 while single sign-on is switched off.";

export const ssoDetails: Readonly<Record<string, CatalogDetail>> = {
  // SSO providers, mappings, SCIM tokens and links
  "get /v1/site/sso/mappings": {
    query: { providerId: { type: "string", format: "uuid", description: "One provider only." } },
    response: untyped(
      "SiteSsoMappingList",
      obj({
        providers: arr(
          obj({
            id: uuid,
            slug: str,
            displayName: str,
            accessClaim: str,
            enabled: bool,
            managedBy: str,
          }),
        ),
        mappings: arr(ssoMapping),
        appliesAt,
      }),
    ),
    responseDescription: SSO_OFF,
    errors: ["404"],
  },

  "get /v1/site/sso/providers": {
    response: untyped("SsoProviderList", obj({ providers: arr(ssoProvider) })),
    responseDescription: SSO_OFF,
    errors: ["404"],
  },

  "post /v1/site/sso/providers": {
    body: named("CreateSsoProviderBody", createSsoProviderSchema),
    status: 201,
    response: untyped("SsoProviderCreated", obj({ provider: ssoProvider, discovery })),
    responseDescription:
      "Saved after discovery passed; a failed discovery answers 422 `discovery_failed` with " +
      "the report.",
    errors: ["404", "409", "422", "429", "503"],
  },

  "delete /v1/site/sso/providers/{id}": { status: 204, errors: ["404", "409"] },

  "get /v1/site/sso/providers/{id}": { response: SsoProvider, errors: ["404"] },

  "patch /v1/site/sso/providers/{id}": {
    body: named("PatchSsoProviderBody", patchSsoProviderSchema),
    response: untyped(
      "SsoProviderUpdated",
      obj({ provider: ssoProvider, "discovery?": discovery }),
    ),
    responseDescription: "`discovery` is present when a new tenant or issuer was discovered.",
    errors: ["404", "409", "422", "429"],
  },

  "get /v1/site/sso/providers/{id}/scim": {
    response: untyped("ScimTokenList", obj({ baseUrl: str, tokens: arr(scimToken) })),
    errors: ["404"],
  },

  "post /v1/site/sso/providers/{id}/scim/tokens": {
    body: null,
    status: 201,
    response: untyped("ScimTokenCreated", obj(scimTokenCreated(false))),
    errors: ["404", "409", "429"],
  },

  "post /v1/site/sso/providers/{id}/scim/tokens/{tokenId}/revoke": {
    body: null,
    response: untyped("ScimTokenRevoked", obj({ credential: scimToken })),
    errors: ["404", "409"],
  },

  "post /v1/site/sso/providers/{id}/scim/tokens/{tokenId}/rotate": {
    body: null,
    status: 201,
    response: untyped("ScimTokenRotated", obj(scimTokenCreated(true))),
    responseDescription: "A new token; the one it `replaces` keeps working until revoked.",
    errors: ["404", "409", "429"],
  },

  "post /v1/site/sso/providers/{id}/test": {
    body: null,
    response: SsoDiscovery,
    errors: ["404", "429"],
  },

  "post /v1/site/sso/providers/{providerId}/mappings": {
    body: named("CreateSsoMappingBody", createMappingSchema),
    status: 201,
    response: untyped("SsoMappingCreated", obj({ mapping: ssoMapping, appliesAt })),
    errors: ["404", "409"],
  },

  "delete /v1/site/sso/providers/{providerId}/mappings/{mappingId}": {
    status: 204,
    errors: ["404"],
  },

  "post /v1/site/sso/providers/test": {
    body: named("SsoDiscoveryTargetBody", ssoDiscoveryTargetSchema),
    response: SsoDiscovery,
    errors: ["404", "429"],
  },

  "delete /v1/site/sso/users/{userId}/link-expectations/{providerId}": {
    response: untyped(
      "SsoLinkExpectationWithdrawn",
      obj({ withdrawn: { type: "boolean", enum: [true] } }),
    ),
    errors: ["404"],
  },

  "put /v1/site/sso/users/{userId}/link-expectations/{providerId}": {
    body: null,
    response: untyped("SsoLinkExpectationResponse", obj({ expectation: linkExpectation })),
    responseDescription: "Expected for 14 days, single use.",
    errors: ["404", "409"],
  },

  "get /v1/site/sso/users/{userId}/links": {
    response: untyped(
      "SsoUserLinks",
      obj({
        links: arr(
          obj({
            providerId: uuid,
            providerName: str,
            linkedVia: str,
            emailAtLink: nullable(str),
            linkedAt: dateTime,
            lastSignInAt: nullable(dateTime),
          }),
        ),
        expectations: arr(linkExpectation),
      }),
    ),
    errors: ["404"],
  },

  "delete /v1/site/sso/users/{userId}/links/{providerId}": {
    response: untyped(
      "SsoUserUnlinked",
      obj({ unlinked: { type: "boolean", enum: [true] }, sessionsEnded: int }),
    ),
    errors: ["404", "409"],
  },
};
