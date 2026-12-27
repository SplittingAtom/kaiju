// The address ranges both proxies refuse live in one place (@kaiju/address-policy, KOBE-58 review L6).
export {
  AddressPolicy,
  absoluteResolver,
  DEFAULT_DENIED_CIDRS,
  validateCidrs,
  validateInternalTargets,
  type AddressChecker,
  type AddressPolicyOptions,
  type AddressVerdict,
  type DnsQueries,
} from "@kaiju/address-policy";
