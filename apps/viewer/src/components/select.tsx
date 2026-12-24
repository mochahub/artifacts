import { ChevronDown } from "lucide-preact";
import type { ComponentProps } from "preact";

/** The system's menu in the kit's clothes. Drawn by us, because Safari's own box ignores our height. */
export function Select({ wrap = "", ...select }: ComponentProps<"select"> & { wrap?: string }) {
  return (
    <span class={`select ${wrap}`}>
      <select {...select} />
      <ChevronDown aria-hidden="true" />
    </span>
  );
}
