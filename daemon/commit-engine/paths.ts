const ENTITY_ID_PATTERN = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const MAX_PART_LENGTH = 255;

/**
 * Maps an entityId to its Entity_File path (`house/<domain>/<object_id>.json`).
 * Returns null when the entityId is not valid.
 */
export function entityIdToPath(entityId: string): string | null {
  if (typeof entityId !== "string" || !ENTITY_ID_PATTERN.test(entityId)) {
    return null;
  }
  const dot = entityId.indexOf(".");
  const domain = entityId.slice(0, dot);
  const objectId = entityId.slice(dot + 1);
  if (
    domain.length < 1 ||
    domain.length > MAX_PART_LENGTH ||
    objectId.length < 1 ||
    objectId.length > MAX_PART_LENGTH
  ) {
    return null;
  }
  return `house/${domain}/${objectId}.json`;
}
