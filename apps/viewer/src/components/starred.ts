import type { ArtifactCard } from "@artifacts/schema";
import { computed, signal } from "@preact/signals";
import { me } from "../session.ts";
import { readStored, writeStored } from "../storage.ts";

type Star = Pick<ArtifactCard, "id" | "title" | "project" | "slug">;

const revision = signal(0);
const storageKey = () => `artifacts:starred:${me.value?.id ?? ""}`;

export const starred = computed<Star[]>(() => {
  void revision.value;
  if (!me.value) return [];
  try {
    return JSON.parse(readStored(storageKey()) ?? "[]") as Star[];
  } catch {
    return [];
  }
});

export function toggleStar({ id, title, project, slug }: Star) {
  const next = starred.value.some((item) => item.id === id)
    ? starred.value.filter((item) => item.id !== id)
    : [...starred.value, { id, title, project, slug }];
  writeStored(storageKey(), JSON.stringify(next));
  revision.value += 1;
}
