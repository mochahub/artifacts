import type { ImageChange } from "@artifacts/schema";
import { useSignal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useId, useRef } from "preact/hooks";
import { api, message } from "../api.ts";

export function ImageSetting({
  title,
  endpoint,
  url,
  square,
  preview,
  onChange,
}: {
  title: string;
  endpoint: string;
  url?: string;
  square?: boolean;
  preview: ComponentChildren;
  onChange: (url: string | undefined) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const helpId = useId();
  const busy = useSignal(false);
  const error = useSignal<string | null>(null);

  async function change(file?: File) {
    if (busy.value) return;
    error.value = null;
    busy.value = true;
    try {
      const { url } = await api<ImageChange>(endpoint, {
        method: file ? "PUT" : "DELETE",
        body: file,
      });
      onChange(url ?? undefined);
    } catch (failure) {
      error.value = message(failure);
    } finally {
      busy.value = false;
    }
  }

  return (
    <>
      <h2 class="gh">{title}</h2>
      <div class="group">
        <div class="li identity-setting">
          {preview}
          <div class="grow">
            <div class="row">
              <button
                type="button"
                class="btn soft fit"
                disabled={busy.value}
                aria-describedby={helpId}
                onClick={() => input.current?.click()}
              >
                {busy.value ? "Saving…" : "Upload"}
              </button>
              {url && (
                <button type="button" class="btn fit" disabled={busy.value} onClick={() => change()}>
                  Remove
                </button>
              )}
            </div>
            <input
              ref={input}
              type="file"
              hidden
              aria-label={title}
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => {
                const input = event.currentTarget;
                const file = input.files?.[0];
                input.value = "";
                if (file) void change(file);
              }}
            />
            <p class="ss" id={helpId}>
              PNG, JPEG or WebP. {square ? "Square, at least" : "At least"} 64 × 64 pixels, up to 1 MB.
            </p>
          </div>
        </div>
      </div>
      {error.value && (
        <p class="err" role="alert">
          {error.value}
        </p>
      )}
    </>
  );
}
