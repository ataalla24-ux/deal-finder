const cityTag = /(^|[^\p{L}\p{M}\p{N}_.@#\/=-])(#(?:wien|vienna))(?=$|[^\p{L}\p{M}\p{N}_.-]|[.-](?![\p{L}\p{M}\p{N}_.-]))/iu;
const cityTags = new RegExp(cityTag.source, 'giu');
const excludedCity = /\b(?:(?:nicht|not)(?:\s+mehr)?\s+(?:in|für|for|at)\s+(?:wien|vienna)|(?:außer|ausser|ausgenommen|excluding)\s+(?:in\s+)?(?:wien|vienna)|(?:wien|vienna)\s+(?:(?:ist|is)\s+)?(?:ausgenommen|excluded|nicht dabei))\b/iu;
const withoutLinks = (value) => value.replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ');

export function originalViennaHashtag(value) {
  if (typeof value !== 'string') return '';
  // A URL fragment or query value is not a hashtag in the post caption.
  return cityTag.exec(withoutLinks(value))?.[2].toLowerCase() || '';
}

export function hasOriginalViennaExclusion(caption) {
  if (typeof caption !== 'string') return false;
  const prose = withoutLinks(caption).replace(cityTags, (_, prefix, tag) => prefix + tag.slice(1));
  return excludedCity.test(prose.replace(/#[\p{L}\p{M}\p{N}_.-]+/gu, ' '));
}
