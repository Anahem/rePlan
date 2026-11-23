import { ulid } from 'ulid';

/** New ULID (SPEC §3: all IDs are ULIDs). Sortable by creation time. */
export function newId(): string {
  return ulid();
}
