import type { Me, Meta, Person } from "@artifacts/schema";
import { effect, signal } from "@preact/signals";
import { ApiFailure, api } from "./api.ts";

export const meta = signal<Meta | null>(null);
export const me = signal<Person | null>(null);
export const bootFailed = signal(false);
export const ready = signal(false);
export const identityEpoch = signal(0);

export function invalidateIdentity() {
  identityEpoch.value = identityEpoch.peek() + 1;
}

// Profile updates keep the same identity. A role change can invalidate cached permissions.
let identity: string | undefined;
effect(() => {
  const person = me.value;
  const next = person ? `${person.id}:${person.role}` : undefined;
  if (next !== identity) {
    identity = next;
    invalidateIdentity();
  }
});

export async function refreshMe() {
  try {
    const { person } = await api<Me>("/api/me");
    me.value = person;
  } catch (error) {
    // A guest gets 403 here: not signed in as a person, and not a failure.
    if (!(error instanceof ApiFailure) || (error.status !== 401 && error.status !== 403)) throw error;
    me.value = null;
  }
}

function updateIcons(url?: string) {
  const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  const touch = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  if (favicon) {
    favicon.href = url ?? "/icon.svg";
    favicon.type = url ? "image/webp" : "image/svg+xml";
  }
  if (touch) touch.href = url ?? "/icon-180.png";
}

export function setLogo(logoUrl: string | undefined) {
  if (meta.value) meta.value = { ...meta.value, logoUrl };
  updateIcons(logoUrl);
}

export async function refreshMeta() {
  meta.value = await api<Meta>("/api/meta");
  updateIcons(meta.value.logoUrl);
}

export async function boot() {
  try {
    await refreshMeta();
    if (meta.value?.orgName) await refreshMe();
  } catch {
    bootFailed.value = true;
  }
  ready.value = true;
}
