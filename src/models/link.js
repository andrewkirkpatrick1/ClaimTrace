/*************************************************************
Link (an edge in the graph)
One page linking to another, found in the source page's article body.
A link means "links to", nothing more: a page may link to something
in order to dispute it.

  source          - url of the page the link is on
  target          - url the link points to (absolute, cleaned)
  linkText        - the link's text
  contextSentence - the sentence around the link
  isInternal      - true if source and target are on the same site
*************************************************************/
export function createLink (source, target, linkText, contextSentence, isInternal) {
  return {
    source,
    target,
    linkText,
    contextSentence,
    isInternal
  }
}
