/*************************************************************
getJsonLdNodes(doc)
Functionality: Returns every JSON-LD (schema.org) object on the page
  as one flat list, including the objects inside @graph arrays.
  Broken JSON blocks are skipped, some sites have them.

IN: cheerio obj
OUT: array of plain objects
*************************************************************/
export function getJsonLdNodes (doc) {
  const nodes = []

  for (const element of doc('script[type="application/ld+json"]').toArray()) {
    let json
    try {
      json = JSON.parse(doc(element).text())
    } catch {
      continue
    }

    const items = Array.isArray(json) ? json : [json]
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      nodes.push(item)

      if (Array.isArray(item['@graph'])) {
        nodes.push(...item['@graph'].filter(node => node && typeof node === 'object'))
      }
    }
  }

  return nodes
}

// @type can be a string or an array of strings, this checks either
export function hasType (node, types) {
  const nodeTypes = Array.isArray(node['@type']) ? node['@type'] : [node['@type']]
  return types.some(type => nodeTypes.includes(type))
}
