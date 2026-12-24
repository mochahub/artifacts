# Writing docs and reports

These rules apply to prose in free-form HTML `docs` pages and wiki articles alike (do not switch a `docs` HTML starter to Markdown `article` just to follow them).

- Lead with the answer. Say what you found before how you found it.
- Use short, plain sentences. Prefer concrete numbers to adjectives.
- Say how sure you are. In a Markdown article, mark a claim `{Verified}` if you ran or read it and `{Unverified}` if you didn't. An HTML page would show the braces, so say it in words there.
- One idea per paragraph, and headings a reader can skim.
- Use a table to compare things, and a list for real sequences. Don't turn every sentence into a bullet.
- Stable `data-anchor` ids and headings keep comments attached, so don't rename or reword them without a reason.
- Link to artifacts on the same server with a path that starts at `/`, such as `/project/slug/page#frame=id`. Leave out the domain, even the one `artifacts publish` printed: a server can have several domains, and a reader signed in on one has to sign in again on another. Don't use `page#frame=id`, because an artifact can open at a shorter address and the link would then go to the wrong place.
