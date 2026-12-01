export interface SafetyPolicyOptions {
  /** Added to the fixed default domains: lock, alarm_control_panel, cover. */
  protectedDomains?: string[];
  /** Exact entity ids that are protected. Default empty. */
  protectedEntityList?: string[];
}

export interface SafetyPolicy {
  isProtected(entityId: string): boolean;
  /** Non-empty friendly reason for a protected or unsupported action. */
  reasonFor(entityId: string, kind: "protected" | "unsupported"): string;
}

const DEFAULT_PROTECTED_DOMAINS: readonly string[] = [
  "lock",
  "alarm_control_panel",
  "cover",
];

/** Verb phrase used in the "protected" reason, keyed by domain. */
const DOMAIN_PHRASES: Readonly<Record<string, string>> = {
  lock: "unlock",
  alarm_control_panel: "change the alarm on",
  cover: "move",
};

const GENERIC_PHRASE = "touch";

function domainOf(entityId: string): string {
  const dot = entityId.indexOf(".");
  return dot === -1 ? entityId : entityId.slice(0, dot);
}

function friendlyName(entityId: string): string {
  const dot = entityId.indexOf(".");
  const objectId = dot === -1 ? entityId : entityId.slice(dot + 1);
  return objectId.replace(/_/g, " ");
}

export function createSafetyPolicy(options?: SafetyPolicyOptions): SafetyPolicy {
  const domains = new Set<string>([
    ...DEFAULT_PROTECTED_DOMAINS,
    ...(options?.protectedDomains ?? []),
  ]);
  const entities = new Set<string>(options?.protectedEntityList ?? []);

  return {
    isProtected(entityId: string): boolean {
      return domains.has(domainOf(entityId)) || entities.has(entityId);
    },

    reasonFor(entityId: string, kind: "protected" | "unsupported"): string {
      if (kind === "unsupported") {
        return `${entityId} doesn't exist at one of those two points in time, so I can't move it.`;
      }
      const phrase = Object.prototype.hasOwnProperty.call(DOMAIN_PHRASES, domainOf(entityId))
        ? DOMAIN_PHRASES[domainOf(entityId)]
        : GENERIC_PHRASE;
      return `I won't ${phrase} your ${friendlyName(entityId)} for you.`;
    },
  };
}
