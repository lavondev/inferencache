/** One-line meanings for the terms the landing page uses, placed right after the cards that use them. */

const TERMS = [
  {
    term: "API-equivalent cost",
    meaning:
      "What the tokens would cost at the provider's list API prices. On a flat plan it isn't your bill, but it tracks what uses up your 5-hour and weekly limits.",
  },
  {
    term: "Prompt cache & TTL",
    meaning:
      "Agents resend the whole conversation every turn; the provider caches it so repeats are cheap. The cache lasts for its TTL (time to live), 5 minutes by default.",
  },
  {
    term: "Cache cliff",
    meaning:
      "Pausing longer than the TTL lets the cache expire, so the next prompt pays full price to rebuild the entire context.",
  },
  {
    term: "Fresh work",
    meaning: "Tokens the model processed new, at full price: your input, its output, and cache writes. Cache reads are the cheap rest.",
  },
  {
    term: "Compaction",
    meaning: "When the context window fills up, the agent summarizes the conversation to make room, and detail is lost.",
  },
  {
    term: "Retry spiral",
    meaning: "The same failing command or tool call repeated several times in a row, each attempt resending the full context.",
  },
] as const;

export function Glossary() {
  return (
    <section aria-labelledby="glossary-heading" className="border-t border-rule py-14 sm:py-16">
      <h2 id="glossary-heading" className="text-[22px] font-semibold tracking-[-0.03em] text-ink">
        Terms used here
      </h2>
      <dl className="mt-6 grid gap-x-10 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        {TERMS.map(({ term, meaning }) => (
          <div key={term}>
            <dt className="text-[14.5px] font-medium tracking-[-0.01em] text-ink">{term}</dt>
            <dd className="mt-1 text-[14px] leading-relaxed text-muted">{meaning}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
