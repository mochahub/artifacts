import type { ArtifactCard } from "@artifacts/schema";
import { Check, Pencil } from "lucide-preact";
import { useState } from "preact/hooks";
import { agentShort, ago, plural } from "../format.ts";
import { artifactHref, renderUrl } from "../paths.ts";
import { IdentityPhoto } from "./identity-image.tsx";
import { TYPES, TypeIcon } from "./type-icon.tsx";

/** An agent edits in blue pencil. It isn't a person, so it gets no initial, and no sparkle. */
export const AgentMark = () => (
  <span class="av agent">
    <Pencil />
  </span>
);

/** A person's initial, in yellow when it's you. */
export function Avatar({
  name,
  you,
  pictureUrl,
  href,
  label,
}: {
  name: string;
  you?: boolean;
  pictureUrl?: string;
  href?: string;
  label?: string;
}) {
  const className = `av${you ? " you" : ""}`;
  const face = (
    <>
      {name[0]}
      <IdentityPhoto url={pictureUrl} />
    </>
  );
  return href ? (
    <a class={className} href={href} aria-label={label}>
      {face}
    </a>
  ) : (
    <span class={className} aria-hidden="true">
      {face}
    </span>
  );
}

export function Byline({ card }: { card: ArtifactCard }) {
  if (card.latestVersion === 0) return null;
  return (
    <div class="who">
      {agentShort(card.agent ?? card.publishedBy)} published v{card.latestVersion}, {ago(card.publishedAt)}
    </div>
  );
}

export function StatusWord({ card }: { card: ArtifactCard }) {
  if (card.latestVersion === 0) return <span class="word agent">Being made</span>;
  const { status } = card;
  if (status.kind === "waiting") return <span class="word mark">Waiting on you</span>;
  if (status.kind === "with_agent") {
    return <span class="word agent">With {status.agent ? agentShort(status.agent) : "the agent"}</span>;
  }
  if (status.kind === "approved") {
    return (
      <span class="word ok">
        <Check />
        Approved v{status.version}
      </span>
    );
  }
  return <span class="word">Not reviewed yet</span>;
}

/**
 * The first page, whole. The box takes the render's own shape, kept between a portrait and a wide
 * landscape, so a phone mock stands in a square and a desktop page lies in a letterbox; neither is
 * ever sliced through a line of text. A wide card keeps to landscape, or one card would fill the page.
 */
export function Cover({ card, wide }: { card: ArtifactCard; wide?: boolean }) {
  const [failed, setFailed] = useState<string>();
  const [min, max] = wide ? [1.5, 1.8] : [0.85, 1.6];
  const cover = card.cover;
  const ratio = "renderHash" in cover && cover.w && cover.h ? cover.w / cover.h : max;
  const style = { "--cover-ar": String(Math.min(max, Math.max(min, ratio))) };
  if ("renderHash" in cover && cover.renderHash !== failed) {
    return (
      <span class="th cover" style={style}>
        <img
          src={renderUrl(card.id, cover.renderHash)}
          alt=""
          loading="lazy"
          onError={() => setFailed(cover.renderHash)}
        />
      </span>
    );
  }
  const palette = card.type ? TYPES[card.type] : undefined;
  return (
    <span
      class="cover cover-text"
      style={{ ...style, "--cover-base": palette?.square, "--cover-ink": palette?.ink }}
    >
      <span class="cover-title" aria-hidden="true">
        {card.title}
      </span>
      {"summary" in cover && cover.summary && (
        <span class="cover-summary">{cover.summary.split(/\r?\n/, 1)[0]}</span>
      )}
    </span>
  );
}

export function ReviewCard({ card }: { card: ArtifactCard }) {
  return (
    <a class="card pad" href={artifactHref(card)}>
      <Cover card={card} wide />
      <div>
        <div class="t3">{card.title}</div>
        <Byline card={card} />
      </div>
      <div class="words">
        {card.counts.changedFrames > 0 && (
          <span class="word agent">{plural(card.counts.changedFrames, "frame")} changed</span>
        )}
        {card.counts.repliesToYou > 0 && (
          <span class="word agent">{plural(card.counts.repliesToYou, "reply", "replies")} to you</span>
        )}
        {card.counts.open > 0 && <span class="word mark">{card.counts.open} open</span>}
      </div>
    </a>
  );
}

export function ArtifactTile({ card }: { card: ArtifactCard }) {
  return (
    <a class="card tile" href={artifactHref(card)}>
      <Cover card={card} />
      <div class="body">
        <div class="name">{card.title}</div>
        <div class="ss">{plural(card.pageCount, "page")}</div>
        <StatusWord card={card} />
      </div>
    </a>
  );
}

export function ArtifactRow({ card, showStatus = true }: { card: ArtifactCard; showStatus?: boolean }) {
  return (
    <a class="li" href={artifactHref(card)}>
      <TypeIcon type={card.type} />
      <div class="grow">
        <div class="tt">{card.title}</div>
        <div class="ss">{card.project}</div>
      </div>
      {showStatus && <StatusWord card={card} />}
    </a>
  );
}
