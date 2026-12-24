**Superseded:** this research draft is kept for reference and is not read by the code; the current source is [`server/src/seed/seo-playbook.json`](../server/src/seed/seo-playbook.json), a condensed version of it.

# SEO and GEO playbook (draft)

Draft of 2026-12-21. Research-based, expected to change. Voice and style (tone, sentence rhythm, banned phrases) are out of scope here and belong to the separate style guide learned from the publisher.

## How to use this playbook

- The writer and editor apply these rules with judgment. They are advice from research, not pass/fail gates.
- A rule that does not fit the article, or would make it worse for the reader, is set aside. The writer states which rule and why in the hand-off note to the editor. The editor judges whether the reason holds.
- Each rule carries an evidence level:
  - **documented**: stated by the search engine or AI search provider in its own documentation or official blog.
  - **study**: a peer-reviewed paper or preprint, or an industry study (labelled "industry").
  - **practitioner consensus**: widely held among practitioners, no primary documentation found.
  - **contested**: sources disagree, or the claim could not be verified.
- Every source listed was opened on the access date shown. Where a primary page could not be read, that is said.
- Scope: what a writer and editor control in one article. Site speed, crawling, hosting and backlink building are out of scope.

## What changed in 2026 (context)

- Google published a guide to optimising for generative AI features in Search (blog post of 15 May 2026). It says SEO best practice still applies because AI Overviews and AI Mode are rooted in the core ranking and quality systems, stresses "non-commodity" content, and lists AEO/GEO myths (no llms.txt, no special chunking, no rewriting for AI). Source: https://developers.google.com/search/blog/2026/05/a-new-resource-for-optimizing and https://developers.google.com/search/docs/appearance/ai-features
- Google added a Search Console control to opt out of AI features, plus reporting on appearances in AI features (announced 3 June 2026, worldwide from 31 August 2026). Source: https://blog.google/products-and-platforms/products/search/new-opportunities-control-and-insights-for-website-owners/
- Google stopped showing FAQ rich results on 7 May 2026. Source: https://developers.google.com/search/docs/appearance/structured-data/faqpage
- Bing rewrote its Webmaster Guidelines (reported 27 February 2026) to name GEO, cover grounding for Copilot, rename keyword stuffing to include "artificially engineered language" aimed at AI answers, and add a section on prompt injection. Its stance on machine-generated content now targets scale without editorial review rather than automation itself. Source (news report; the guidelines page did not render for this research): https://www.searchenginejournal.com/bing-adds-geo-to-official-guidelines-expands-ai-abuse-definitions/568442/
- Bing described how grounding differs from ranking: factual fidelity after chunking, attribution, freshness and contradictions matter more (6 May 2026). Source: https://blogs.bing.com/search/May-2026/Evolving-role-of-the-index-From-ranking-pages-to-supporting-answers
- An industry study found that the share of AI Overview citations that also rank in Google's top 10 for the same query fell to about 38% (March 2026), which the authors attribute, as a hypothesis, to query fan-out. Source: https://ahrefs.com/blog/ai-overview-citations-top-10/

---

## Rules

### Search intent and topic

**INT-1. Serve the reader's goal from the brief.**
Work out what the reader is trying to do (learn, decide, compare, fix something) and shape the article so they can finish that task without going back to search.

- Why: Google's people-first guidance asks whether readers "learned enough" to reach their goal, and lists content that sends readers back to search as a warning sign.
- Applies: every article. Set aside: never wholly, but the brief can define a narrower goal.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)

**INT-2. Cover the questions a reader asks next.**
Beyond the main query, answer the closely related questions a reader would reasonably have, inside this article, when they belong to the same topic.

- Why: Google confirms AI Mode and AI Overviews use query fan-out (related sub-queries). An industry study found most AI Overview citations do not rank top 10 for the original query, which its authors read as citations coming from sub-query results.
- Applies: explainers, guides, comparisons. Set aside: when the related question needs its own article, or when covering it would bloat a short, focused answer. Never split variations into separate thin pages (see SPM-2).
- Evidence: documented (fan-out exists); study, industry (effect on citations).
- Sources: https://developers.google.com/search/docs/appearance/ai-features ; https://ahrefs.com/blog/ai-overview-citations-top-10/ (accessed 2026-12-21)

**INT-3. Use the words readers use, and vary them naturally.**
Include the terms both beginners and experts use for the topic where they fit. Do not repeat one phrase to hit a target.

- Why: Google notes different readers search with different terms, and that its language matching handles variation, so every variant need not appear. A 2026 study of ChatGPT citations found pages whose titles and paragraphs closely match the meaning of users' questions were cited more often within a site.
- Applies: every article. Set aside: a term the audience would find wrong or offensive, even if searched.
- Evidence: documented; study (preprint).
- Sources: https://developers.google.com/search/docs/fundamentals/seo-starter-guide ; https://arxiv.org/abs/2610.15033 (accessed 2026-12-21)

**INT-4. Flag briefs the publisher cannot answer well.**
If the topic needs expertise or information the publisher does not have, or promises an answer that does not exist (for example an unconfirmed date), say so to the editor rather than writing around the gap.

- Why: Google lists entering niches without real expertise and promising answers that do not exist as search-first warning signs.
- Applies: brief review before drafting. Set aside: when the brief already supplies the missing expertise or sources.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)

### Title and meta description

**TTL-1. Write a descriptive, specific title.**
The title says what the article delivers, in natural language, without exaggeration, shock value or keyword repetition, and differs from the site's other titles.

- Why: Google's title link guidance asks for descriptive, concise, non-boilerplate titles and warns against keyword stuffing. Its helpful-content questions ask whether the title avoids exaggeration.
- Applies: every article. Set aside: no exception for exaggeration; length is a judgment call (see "Things not to enforce").
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/appearance/title-link ; https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)

**TTL-2. Make title, H1 and meta description agree.**
The title element, the visible main heading and the description should describe the same thing in compatible words, and the main heading should be the most prominent text on the page.

- Why: Google builds title links from the title element, the main visible title, headings and other signals; a mismatch makes it pick other text. Microsoft's Bing team recommends aligning title, H1 and description.
- Applies: every article. Set aside: the H1 may be warmer or longer than the title if both still describe the same content.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/appearance/title-link ; https://about.ads.microsoft.com/en/blog/post/october-2025/optimizing-your-content-for-inclusion-in-ai-search-answers (accessed 2026-12-21)

**TTL-3. Keep title and content in the same language and script.**

- Why: Google may replace a title that does not match the language or writing system of the main content.
- Applies: every article, especially non-English sites. Set aside: brand or product names in another script.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/appearance/title-link (accessed 2026-12-21)

**META-1. Write a unique description that summarises the article.**
Summarise what the reader gets and include concrete details that the snippet might otherwise miss. No keyword lists, no generic text shared with other pages.

- Why: Google uses the description only when it is a better summary than on-page text, and recommends unique, accurate descriptions with useful facts. Microsoft recommends descriptions that state value rather than keywords.
- Applies: every article. Set aside: accept that search engines often rewrite it; do not spend revision rounds on it.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/appearance/snippet ; https://about.ads.microsoft.com/en/blog/post/october-2025/optimizing-your-content-for-inclusion-in-ai-search-answers (accessed 2026-12-21)

### Structure and answer placement

**STR-1. Use headings that tell the reader what each section answers.**
Break longer articles into sections with descriptive headings. Replace vague headings ("Overview", "More tips") with ones that state the section's point or question.

- Why: Google recommends headings to help navigation and lists clear headings in its AI features guidance. Microsoft says AI systems treat H2 and H3 as section boundaries.
- Applies: articles with more than one section. Set aside: short answers or narrative pieces where headings would interrupt the reading.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/fundamentals/seo-starter-guide ; https://developers.google.com/search/docs/appearance/ai-features ; https://about.ads.microsoft.com/en/blog/post/october-2025/optimizing-your-content-for-inclusion-in-ai-search-answers (accessed 2026-12-21)

**STR-2. Put the main answer early.**
If the reader came with a question, answer it near the top in a sentence or two, then give the detail, reasons and exceptions.

- Why: Bing's 2026 guidelines, as reported, say essential information should sit near the top. Microsoft recommends direct one-to-two-sentence answers that can be lifted into AI responses.
- Applies: question-led and how-to articles. Set aside: stories, essays and pieces where the answer only makes sense after context; say so in the hand-off note.
- Evidence: documented (Bing guidance read through a news report; Microsoft blog read directly).
- Sources: https://www.searchenginejournal.com/bing-adds-geo-to-official-guidelines-expands-ai-abuse-definitions/568442/ ; https://about.ads.microsoft.com/en/blog/post/october-2025/optimizing-your-content-for-inclusion-in-ai-search-answers (accessed 2026-12-21)

**STR-3. Keep one main topic per article.**

- Why: Bing's 2026 guidelines, as reported, say single-topic pages are more likely to be selected as grounding sources.
- Applies: every article. Set aside: roundups and hubs whose topic is the collection itself.
- Evidence: documented (read through a news report).
- Source: https://www.searchenginejournal.com/bing-adds-geo-to-official-guidelines-expands-ai-abuse-definitions/568442/ (accessed 2026-12-21)

**STR-4. Use lists and tables where the content is a list or a comparison.**
Steps, options and side-by-side comparisons read better as lists or tables. Do not bullet every line, and avoid long unbroken walls of text.

- Why: Microsoft recommends lists, numbered steps and comparison tables for such content, and warns against both walls of text and bulleting everything.
- Applies: how-tos, comparisons, roundups. Set aside: argument and narrative, where prose carries the reasoning. Note that a 2026 controlled study found formatting-only edits had little effect on AI citation, so format for readers, not for citations.
- Evidence: documented; study (preprint) on the limited citation effect.
- Sources: https://about.ads.microsoft.com/en/blog/post/october-2025/optimizing-your-content-for-inclusion-in-ai-search-answers ; https://arxiv.org/abs/2605.25517 (accessed 2026-12-21)

**STR-5. Keep key information in visible HTML text.**
Do not put the main answer only inside an image, a PDF, or a collapsed tab or accordion.

- Why: Microsoft says AI systems may not render tabbed or expandable content and that HTML gives stronger structure than PDFs or images. Google's spam policy treats accordions and tabs as acceptable, so this is about AI systems, not penalties.
- Applies: the article's core answers. Set aside: supplementary detail can sit in an accordion if the theme requires it.
- Evidence: documented (Microsoft); Google does not state the same concern.
- Sources: https://about.ads.microsoft.com/en/blog/post/october-2025/optimizing-your-content-for-inclusion-in-ai-search-answers ; https://developers.google.com/search/docs/essentials/spam-policies (accessed 2026-12-21)

### Quotable passages (GEO)

**PAS-1. Make key sentences understandable on their own.**
In passages that state a fact, a definition or a recommendation, name the subject instead of relying on "it" or "this" from three paragraphs earlier, and state the fact explicitly rather than implying it. Use the same name for the same entity throughout.

- Why: Microsoft recommends self-contained sentences that make sense out of context. Bing's 2026 guidelines, as reported, ask for explicit facts and clear, consistent entity names. Bing's grounding post notes that chunking content for retrieval can distort meaning.
- Applies: factual and advisory passages. Set aside: narrative and transitional prose. This is not a reason to fragment the article; Google says content does not need to be chunked for AI.
- Evidence: documented.
- Sources: https://about.ads.microsoft.com/en/blog/post/october-2025/optimizing-your-content-for-inclusion-in-ai-search-answers ; https://www.searchenginejournal.com/bing-adds-geo-to-official-guidelines-expands-ai-abuse-definitions/568442/ ; https://blogs.bing.com/search/May-2026/Evolving-role-of-the-index-From-ranking-pages-to-supporting-answers ; https://developers.google.com/search/docs/appearance/ai-features (accessed 2026-12-21)

**PAS-2. Anchor claims in specifics.**
Prefer measurable facts, named examples and figures (with their source and unit) to vague qualifiers. When converting a figure, keep its unit and basis (per hour, per month, per person).

- Why: Microsoft recommends measurable facts over unanchored claims. In the GEO study, adding statistics was among the methods that most increased visibility in generative engine answers, with effects varying by domain.
- Applies: factual, comparative and advisory content. Set aside: where no reliable figure exists; never invent one.
- Evidence: documented; study (peer-reviewed, KDD 2024).
- Sources: https://about.ads.microsoft.com/en/blog/post/october-2025/optimizing-your-content-for-inclusion-in-ai-search-answers ; https://arxiv.org/html/2311.09735v3 (accessed 2026-12-21)

**PAS-3. Use real quotations where they add authority.**
A short, accurately attributed quote from a credible, named person or source can strengthen a passage. Quotes must be real and verifiable.

- Why: In the GEO study, adding quotations was among the best-performing methods, and the best single method in its Perplexity test. The study ran in a lab setting with sources uploaded as files.
- Applies: explanation, history and people-focused topics, where the study found the strongest effect. Set aside: when no real quote is available. Never fabricate or paraphrase as a quote.
- Evidence: study (peer-reviewed).
- Source: https://arxiv.org/html/2311.09735v3 (accessed 2026-12-21)

### Depth and originality

**ORG-1. Add something the existing results do not have.**
Each article should contribute original information, analysis, first-hand perspective or a clearer synthesis, not a restatement of common knowledge.

- Why: Google's helpful-content questions ask for original information and analysis beyond the obvious, and its 2026 AI features guidance stresses unique, non-commodity content and first-hand perspective. Google's original content systems aim to rank original reporting above pages that only cite it.
- Applies: every article. Set aside: never wholly; for a basic explainer, originality may be in clarity and examples.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/fundamentals/creating-helpful-content ; https://developers.google.com/search/docs/appearance/ai-features ; https://developers.google.com/search/docs/appearance/ranking-systems-guide (accessed 2026-12-21)

**ORG-2. Do not let summary of sources stand in for the article.**
Sources support the article's own explanation and judgment; mostly summarising other pages is not enough, even with attribution.

- Why: Google lists mainly summarising others without adding value as a warning sign and states that attribution does not replace original effort.
- Applies: every article.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)

**DEP-1. Let the job set the length.**
Write enough to fully answer the reader's question and stop. Cut padding; expand where the reader still has questions.

- Why: Google states there is no preferred word count and treats writing to a word count as a warning sign.
- Applies: every article. Set aside: a publisher-level range in the brief can guide planning, but is not a gate.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/fundamentals/creating-helpful-content ; https://developers.google.com/search/docs/fundamentals/seo-starter-guide (accessed 2026-12-21)

### Experience, expertise and trust

**EXP-1. Show real experience, and never invent it.**
Use first-hand experience, testing, cases or expert input that the publisher supplies (brief, notes, interviews). An AI writer must not invent personal anecdotes, tests or credentials; if none are supplied, write without them and tell the editor what would strengthen the piece.

- Why: Google's guidance values first-hand expertise and calls fabricated authors and false credentials deceptive. Its reviews guidance asks for evidence of the writer's own experience.
- Applies: every article; strongly for reviews and recommendations.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/fundamentals/creating-helpful-content ; https://developers.google.com/search/docs/specialty/ecommerce/write-high-quality-reviews (accessed 2026-12-21)

**EXP-2. Make authorship accurate.**
The article should carry a real byline where readers expect one, ideally linked to an author or About page. The writer does not invent authors or bios; the editor checks the byline the publisher assigns.

- Why: Google's "Who" question and its trust signals include clear authorship and author background.
- Applies: publisher-configured; the editor flags gaps. Set aside: sites that publish under the brand by policy.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)

**EXP-3. Be open about how the content was made where readers would ask.**
Follow the publisher's disclosure policy for AI assistance, and for AI-generated images add the appropriate image metadata.

- Why: Google suggests disclosing automation or AI use where readers might wonder, and recommends image metadata for AI-generated images.
- Applies: per publisher policy. Set aside: where the publisher decides disclosure would not help readers; Google frames this as a suggestion.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/fundamentals/creating-helpful-content ; https://developers.google.com/search/docs/fundamentals/using-gen-ai-content (accessed 2026-12-21)

**EXP-4. Raise the bar on "your money or your life" topics.**
Health, money, safety and similar topics need stronger sourcing, careful wording and, where possible, review by a qualified person.

- Why: Google says its systems give more weight to trust signals for YMYL topics.
- Applies: YMYL passages, even inside a lighter article. Set aside: not applicable to low-stakes topics.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)

### Sourcing and accuracy

**SRC-1. Cite reliable sources for factual claims, with links.**
Link to the source of figures, research and non-obvious claims, and tell the reader what they will find there.

- Why: Google says linking to sources can build trust and recommends linking to resources that support claims. In the GEO study, citing sources was among the top methods, strongest for factual content and for lower-ranked pages.
- Applies: factual claims. Set aside: common knowledge.
- Evidence: documented; study (peer-reviewed).
- Sources: https://developers.google.com/search/docs/crawling-indexing/links-crawlable ; https://developers.google.com/search/docs/fundamentals/seo-starter-guide ; https://arxiv.org/html/2311.09735v3 (accessed 2026-12-21)

**SRC-2. Fact-check everything, including metadata.**
Verify every claim, figure, name and quote before hand-off, including the title, description, alt text and any structured data.

- Why: Google says generative models can produce inaccuracies and recommends fact-checking all AI-generated content and metadata. Its helpful-content questions include easily verified factual errors.
- Applies: every article. No exception.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/fundamentals/using-gen-ai-content ; https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)

**SRC-3. Handle conflicting sources openly.**
When sources disagree, say so, give the dates and the basis of each position, and state which the article follows and why.

- Why: Bing says contradictions between sources are a grounding problem and that silently picking one risks confident wrong answers. This rule is an inference from that index-side statement, not direct publisher guidance.
- Applies: contested facts and fast-changing topics.
- Evidence: documented (indirect).
- Source: https://blogs.bing.com/search/May-2026/Evolving-role-of-the-index-From-ranking-pages-to-supporting-answers (accessed 2026-12-21)

### Links

**LNK-1. Write anchor text that says where the link goes.**
Descriptive, reasonably short anchor text that fits the sentence. No "click here", no forced keywords, and avoid several links side by side.

- Why: Google's link guidance says this directly.
- Applies: every link.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/crawling-indexing/links-crawlable (accessed 2026-12-21)

**LNK-2. Link to related articles on the site where they help the reader.**
Link in context to related posts, and suggest older posts that should link to the new one so it is not orphaned.

- Why: Google says every page you care about should be linked from at least one other page on the site, and that contextual links help readers understand the page.
- Applies: when relevant related content exists. Set aside: do not add links just to reach a number.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/crawling-indexing/links-crawlable (accessed 2026-12-21)

**LNK-3. Treat commercial links honestly and give readers choice.**
Mark paid or affiliate links as the publisher's policy requires (rel="sponsored" for paid placement). In product recommendations, consider linking more than one seller rather than repeating one retailer.

- Why: Google's link guidance defines rel="sponsored" for paid links, and its reviews guidance suggests links to multiple sellers so readers can choose.
- Applies: product mentions and roundups. Set aside: when only one seller exists or the publisher has an exclusive partnership; disclose it.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/crawling-indexing/links-crawlable ; https://developers.google.com/search/docs/specialty/ecommerce/write-high-quality-reviews (accessed 2026-12-21)

**LNK-4. In "best of" and recommendation pieces, explain each pick.**
Say why each item is recommended, who it suits, how it compares and what its drawbacks are, with first-hand evidence where the publisher has it.

- Why: Google's reviews guidance asks for comparisons, pros and cons, and reasons for any "best" pick.
- Applies: reviews, roundups, gift guides. Set aside: not applicable to non-commercial articles.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/specialty/ecommerce/write-high-quality-reviews (accessed 2026-12-21)

### Images

**IMG-1. Use images that add information, placed near the related text.**
Prefer images that show something the text describes; place them beside that text, with a caption where it helps.

- Why: Google uses nearby text and captions to understand images, and its AI features guidance recommends supporting text with relevant, high-quality images and video.
- Applies: articles where an image helps. Set aside: do not add stock images only to break up text if they carry no information.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/appearance/google-images ; https://developers.google.com/search/docs/appearance/ai-features (accessed 2026-12-21)

**IMG-2. Write alt text that describes the image in context.**
Alt text says what the image shows and why it is there, without keyword stuffing. Use short, descriptive file names.

- Why: Google calls alt text the most important image metadata, warns that stuffing it is spam, and recommends descriptive file names.
- Applies: every informative image.
- Evidence: documented.
- Source: https://developers.google.com/search/docs/appearance/google-images (accessed 2026-12-21)

### Structured data

**SD-1. Suggest Article or BlogPosting markup that matches the page.**
Propose headline, author (name and URL), datePublished, dateModified and representative images, all matching what is visible on the page.

- Why: Google documents these recommended properties and requires markup to reflect visible content. Google also states structured data is not required for AI features and has no special AI schema, so the value is accurate metadata and rich result eligibility.
- Applies: every article, implemented by the publishing step. Set aside: do not add markup for content that is not on the page.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/appearance/structured-data/article ; https://developers.google.com/search/docs/appearance/structured-data/sd-policies ; https://developers.google.com/search/docs/appearance/ai-features (accessed 2026-12-21)

### Freshness and refreshing old posts

**FRS-1. Show honest dates.**
Show the publication date and, when the article has been substantially changed, a clearly labelled "updated" date, consistent with the structured data. Do not change dates without substantial changes.

- Why: Google recommends visible, labelled, consistent dates, and lists changing dates to look fresh as a warning sign.
- Applies: every article.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/appearance/publication-dates ; https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)

**FRS-2. Date time-sensitive facts.**
For prices, statistics, laws, product availability and similar facts, use current sources and say when the fact was true ("as of" a date).

- Why: Google runs freshness systems for queries that expect recent content. Bing says stale facts produce misleading AI answers. A preprint found LLM rerankers consistently promote passages with more recent dates.
- Applies: time-sensitive content. Set aside: evergreen material. The recency finding is not a reason to fake or inflate dates (see FRS-1).
- Evidence: documented; study (preprint).
- Sources: https://developers.google.com/search/docs/appearance/ranking-systems-guide ; https://blogs.bing.com/search/May-2026/Evolving-role-of-the-index-From-ranking-pages-to-supporting-answers ; https://arxiv.org/abs/2509.11353 (accessed 2026-12-21)

**FRS-3. Refresh by improving, not by adding bulk.**
When updating an old post, correct outdated facts, remove what no longer holds, add what readers now need, and update the date only if the change is substantial. If an article is merged or moved, redirect the old URL.

- Why: Google says adding or removing large amounts of content to seem fresh will not help, and recommends redirects or canonical links to consolidate duplicate pages.
- Applies: refresh tasks.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/fundamentals/creating-helpful-content ; https://developers.google.com/search/docs/fundamentals/seo-starter-guide (accessed 2026-12-21)

### Practices that break policy

**SPM-1. No keyword stuffing, including language engineered for AI answers.**
Do not repeat keywords unnaturally or write passages designed to trigger citations rather than inform readers.

- Why: Google's spam policies prohibit keyword stuffing. Bing's 2026 guidelines, as reported, extend this to "artificially engineered language" aimed at AI responses. In the GEO study, keyword stuffing did not improve visibility.
- Applies: every article. No exception.
- Evidence: documented; study.
- Sources: https://developers.google.com/search/docs/essentials/spam-policies ; https://www.searchenginejournal.com/bing-adds-geo-to-official-guidelines-expands-ai-abuse-definitions/568442/ ; https://arxiv.org/html/2311.09735v3 (accessed 2026-12-21)

**SPM-2. Do not produce near-duplicate articles for query variations.**
One strong article on a topic beats several thin ones for slight keyword or fan-out variants. Flag to the editor if a brief overlaps an existing post.

- Why: Google's scaled content abuse policy covers many low-value pages regardless of how they are made, and its AI features guidance says pages made mainly to target fan-out variations can violate it.
- Applies: brief review and topic planning.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/essentials/spam-policies ; https://developers.google.com/search/docs/appearance/ai-features (accessed 2026-12-21)

**SPM-3. No hidden text or instructions aimed at machines.**
Nothing on the page should be visible to crawlers or AI systems but not to readers, and no text should try to instruct an AI system.

- Why: Google's spam policies prohibit hidden text. Bing's 2026 guidelines, as reported, add a section on prompt injection and AI manipulation.
- Applies: every article. No exception.
- Evidence: documented.
- Sources: https://developers.google.com/search/docs/essentials/spam-policies ; https://www.searchenginejournal.com/bing-adds-geo-to-official-guidelines-expands-ai-abuse-definitions/568442/ (accessed 2026-12-21)

---

## Things not to enforce

These are common beliefs that the sources below do not support. The editor should not request changes on these grounds.

- **Keyword density targets.** Google says to vary wording naturally and treats excessive repetition as spam; no density figure exists in its guidance. https://developers.google.com/search/docs/fundamentals/seo-starter-guide (accessed 2026-12-21)
- **Minimum or maximum word counts.** Google: no preferred word count, and writing to one is a warning sign. https://developers.google.com/search/docs/fundamentals/creating-helpful-content ; https://developers.google.com/search/docs/fundamentals/seo-starter-guide (accessed 2026-12-21)
- **Exact heading counts or strict heading order.** Google says heading order does not matter to Search and there is no ideal number of headings. https://developers.google.com/search/docs/fundamentals/seo-starter-guide (accessed 2026-12-21)
- **Fixed numbers of internal or external links.** Google: no ideal number of links per page. https://developers.google.com/search/docs/crawling-indexing/links-crawlable (accessed 2026-12-21)
- **Character limits for titles and meta descriptions.** Google sets no length limit for either; results are truncated to fit the device. Keep them concise, but do not cut to a character count. https://developers.google.com/search/docs/appearance/title-link ; https://developers.google.com/search/docs/appearance/snippet (accessed 2026-12-21)
- **Keywords in the URL slug.** Google says keywords in the domain or URL path have hardly any effect beyond breadcrumbs. Readable slugs help readers; that is enough. https://developers.google.com/search/docs/fundamentals/seo-starter-guide (accessed 2026-12-21)
- **llms.txt or AI-specific markup.** Google says these are not needed and Google Search ignores them. https://developers.google.com/search/docs/appearance/ai-features (accessed 2026-12-21)
- **Chunking or rewriting articles specially for AI.** Google says content does not need to be split into small pieces or rewritten for AI systems. https://developers.google.com/search/docs/appearance/ai-features (accessed 2026-12-21)
- **FAQ schema to get FAQ rich results in Google.** Google stopped showing FAQ rich results on 7 May 2026. Whether other engines use the markup is unverified. https://developers.google.com/search/docs/appearance/structured-data/faqpage (accessed 2026-12-21)
- **Structured data as a ranking or AI-inclusion lever.** Google: not required for AI features, no special schema, and markup does not guarantee a rich result. https://developers.google.com/search/docs/appearance/ai-features ; https://developers.google.com/search/docs/appearance/structured-data/sd-policies (accessed 2026-12-21)
- **An "authoritative" or persuasive tone to win AI citations.** In the GEO study, the authoritative-tone method gave no significant overall improvement. https://arxiv.org/html/2311.09735v3 (accessed 2026-12-21)
- **E-E-A-T as a score to hit.** Google says E-E-A-T is not a ranking factor and content need not demonstrate every element. The rules in EXP-1 to EXP-4 cover what is useful. https://developers.google.com/search/docs/fundamentals/seo-starter-guide ; https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)
- **"Must rank top 10 to be cited in AI Overviews."** An industry study found most AI Overview citations did not rank top 10 for the same query (methodology caveats apply). https://ahrefs.com/blog/ai-overview-citations-top-10/ (accessed 2026-12-21)
- **Faking or bumping dates for freshness.** Some studies show AI rerankers favour recent dates, but Google lists changing dates without substantive change as a warning sign. Do not "enforce freshness" by date edits. https://arxiv.org/abs/2509.11353 ; https://developers.google.com/search/docs/fundamentals/creating-helpful-content (accessed 2026-12-21)

---

## Open questions and thin evidence

- **OpenAI (ChatGPT search):** no content guidance was found. The publishers FAQ URL returned an unrelated help article on both attempts, so even crawler guidance was not verified for this draft.
- **Perplexity:** its documentation covers only crawlers (PerplexityBot, Perplexity-User), not what content it prefers. Claims about its ranking signals come from third-party blogs and were left out. https://docs.perplexity.ai/guides/bots (accessed 2026-12-21)
- **Bing Webmaster Guidelines:** the primary page did not render for this research. Rules citing it (STR-2, STR-3, PAS-1, SPM-1, SPM-3) rely on a Search Engine Journal report and should be checked against the guidelines page.
- **GEO studies are lab settings.** The KDD 2024 GEO study used a simulated engine and a small Perplexity sample; the 2026 preprints (2605.25517, 2610.15033) are unreviewed. Effects vary by domain and engine. Treat PAS-2 and PAS-3 as reasonable bets, not proven levers.
- **Retrieval matters more than page features.** One 2026 preprint found retrieval explained far more of ChatGPT's citation variation than page properties, and that model familiarity with brands affects citations. Much of AI visibility may be outside a single article's control. https://arxiv.org/abs/2610.15033 (accessed 2026-12-21)
- **Earned media bias.** A 2025 preprint found AI search cites third-party sources far more than brand-owned pages. That is off-page work and out of scope here, but it limits what article-level rules can achieve. https://arxiv.org/abs/2509.08919 (accessed 2026-12-21)
- **Non-English content.** Almost all evidence is from English-language queries. The Chen et al. preprint reports differences across languages but no article-level guidance.
- **Google page dates.** Several Google documentation pages showed no last-updated date in the fetched text, so their currency was judged by the 2026 blog posts that link to them.
- **Hidden content.** Microsoft advises against hiding key answers in tabs; Google treats tabs and accordions as acceptable. Real behaviour of each AI system is not documented.
- **AI disclosure.** Google suggests disclosure where readers would expect it; there is no evidence on how disclosure affects ranking or citation. This is a publisher policy decision.
- **Measurement.** Google Search Console and Bing Webmaster Tools now report AI feature appearances and citations. Rules here should be revised as the publisher's own data comes in, which is stronger evidence for that site than any study above.
